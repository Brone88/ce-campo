/** Lettura di un corpo multipart/form-data con tetto di dimensione (chat: audio, campi: foto). */
import type { Request } from "express";

/** Margine per header e boundary multipart oltre al file. */
export const MULTIPART_OVERHEAD = 64 * 1024;

export async function readBody(req: Request, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > max) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export type MultipartResult =
  | { ok: true; form: FormData }
  | { ok: false; status: 400 | 413 | 415; error: "multipart_required" | "too_large" | "invalid_multipart" };

/**
 * Legge il form multipart di `req`: 415 se il tipo non e' multipart, 413 se il corpo (dichiarato o reale) supera
 * `maxFileBytes` + overhead. Lo stato e il significato del campo file restano a chi chiama.
 */
export async function readMultipart(req: Request, maxFileBytes: number): Promise<MultipartResult> {
  const type = req.headers["content-type"] ?? "";
  if (!/^multipart\/form-data/i.test(type)) return { ok: false, status: 415, error: "multipart_required" };
  const cap = maxFileBytes + MULTIPART_OVERHEAD;
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > cap) return { ok: false, status: 413, error: "too_large" };
  const raw = await readBody(req, cap);
  if (!raw) return { ok: false, status: 413, error: "too_large" };
  try {
    const form = await new Response(new Uint8Array(raw), { headers: { "content-type": type } }).formData();
    return { ok: true, form };
  } catch {
    return { ok: false, status: 400, error: "invalid_multipart" };
  }
}
