/**
 * Unico punto di verifica della firma Ed25519 dei webhook Telnyx (docs/04 §4.6).
 * Usato da WhatsApp, voce e assistente. Finestra anti-replay: 300 secondi.
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import type { Request } from "express";
import { env } from "../config/env";

export const TELNYX_SIGNATURE_WINDOW_SECONDS = 300;
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const keyCache = new Map<string, KeyObject | null>();

/** Chiave pubblica Telnyx (base64 di 32 byte) -> KeyObject; null se assente o malformata. */
export function loadTelnyxPublicKey(publicKeyBase64: string | undefined): KeyObject | null {
  const encoded = publicKeyBase64?.trim();
  if (!encoded) return null;
  if (keyCache.has(encoded)) return keyCache.get(encoded) ?? null;
  let key: KeyObject | null = null;
  try {
    const raw = Buffer.from(encoded, "base64");
    if (raw.length === 32) {
      key = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
    }
  } catch {
    key = null;
  }
  keyCache.set(encoded, key);
  return key;
}

export interface TelnyxSignatureInput {
  rawBody: Buffer;
  timestamp: string | undefined;
  signature: string | undefined;
  publicKeyBase64: string | undefined;
  /** Secondi epoch; solo per i test. */
  nowSeconds?: number;
}

export function verifyTelnyxSignature(input: TelnyxSignatureInput): boolean {
  const key = loadTelnyxPublicKey(input.publicKeyBase64);
  if (!key || !Buffer.isBuffer(input.rawBody)) return false;
  const { timestamp, signature } = input;
  if (!timestamp || !/^\d+$/.test(timestamp) || !signature) return false;
  const now = input.nowSeconds ?? Date.now() / 1000;
  if (Math.abs(now - Number(timestamp)) > TELNYX_SIGNATURE_WINDOW_SECONDS) return false;
  const sig = Buffer.from(signature, "base64");
  if (sig.length !== 64) return false;
  try {
    return verify(null, Buffer.concat([Buffer.from(`${timestamp}|`, "utf8"), input.rawBody]), key, sig);
  } catch {
    return false;
  }
}

/** Verifica una richiesta Express con body grezzo (express.raw) usando TELNYX_PUBLIC_KEY. */
export function verifyTelnyxRequest(req: Request): boolean {
  return verifyTelnyxSignature({
    rawBody: req.body as Buffer,
    timestamp: req.get("telnyx-timestamp"),
    signature: req.get("telnyx-signature-ed25519"),
    publicKeyBase64: env.TELNYX_PUBLIC_KEY,
  });
}
