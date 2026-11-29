/**
 * Firma dei webhook post-chiamata di ElevenLabs (Trello #98, docs/elevenlabs-agent.md): header
 * `ElevenLabs-Signature: t=<unix>,v0=<hex>` con `v0 = hex(HMAC-SHA256(secret, "<t>.<corpo grezzo>"))`.
 * Come `telnyx-signature.ts`: unico punto di verifica, corpo grezzo, finestra anti-replay (qui 30 minuti, come da ElevenLabs).
 */
import type { Request } from "express";
import { env } from "../config/env";
import { hmacHex, safeEqual } from "./secrets";

export const ELEVENLABS_SIGNATURE_WINDOW_SECONDS = 30 * 60;

export interface ElevenLabsSignatureInput {
  rawBody: Buffer;
  /** Valore dell'header `ElevenLabs-Signature`. */
  header: string | undefined;
  secret: string | undefined;
  /** Secondi epoch; solo per i test. */
  nowSeconds?: number;
}

export function verifyElevenLabsSignature(input: ElevenLabsSignatureInput): boolean {
  const { rawBody, header, secret } = input;
  if (!secret || !header || !Buffer.isBuffer(rawBody)) return false;
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === "t") timestamp = value;
    else if (key === "v0") signatures.push(value);
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  const now = input.nowSeconds ?? Date.now() / 1000;
  if (Math.abs(now - Number(timestamp)) > ELEVENLABS_SIGNATURE_WINDOW_SECONDS) return false;
  const expected = hmacHex(secret, `${timestamp}.${rawBody.toString("utf8")}`);
  return signatures.some((s) => safeEqual(s, expected));
}

/** Verifica una richiesta Express con body grezzo (express.raw) usando ELEVENLABS_WEBHOOK_SECRET. */
export function verifyElevenLabsRequest(req: Request): boolean {
  return verifyElevenLabsSignature({ rawBody: req.body as Buffer, header: req.get("elevenlabs-signature"), secret: env.ELEVENLABS_WEBHOOK_SECRET });
}
