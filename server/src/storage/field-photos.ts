/** Foto dei campi: file WebP su disco (volume Docker), la chiave sta in `fields.photo_key`. */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_SIDE = 1600;
const MAX_INPUT_PIXELS = 50_000_000;
const ALLOWED = new Set(["jpeg", "png", "webp"]);

/** Letta a ogni chiamata: i test la puntano a una cartella temporanea. */
export const uploadsDir = (): string => resolve(process.env.UPLOADS_DIR || "./data/uploads");

/** Chiave valida = `<uuid>.webp`: niente separatori di percorso. */
const KEY_RE = /^[0-9a-f-]{36}\.webp$/i;
export const photoPath = (key: string): string => {
  if (!KEY_RE.test(key)) throw new Error("invalid_photo_key");
  return resolve(uploadsDir(), key);
};

/** Versione per l'URL: la chiave senza estensione (cambia a ogni sostituzione). */
export const photoVersion = (key: string): string => key.replace(/\.webp$/i, "");
/** URL pubblico (relativo all'API) della foto di un campo, null se non ne ha. */
export const photoUrlOf = (f: { id: string; photoKey: string | null }): string | null =>
  f.photoKey ? `/api/fields/${f.id}/photo?v=${photoVersion(f.photoKey)}` : null;

export class InvalidPhotoError extends Error {
  constructor() {
    super("invalid_photo");
  }
}

/** Valida (formato reale jpeg/png/webp, non il MIME dichiarato), orienta, ridimensiona e salva in WebP. Restituisce la chiave. */
export async function savePhoto(input: Buffer): Promise<string> {
  let out: Buffer;
  try {
    const meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (!meta.format || !ALLOWED.has(meta.format)) throw new InvalidPhotoError();
    out = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  } catch (e) {
    if (e instanceof InvalidPhotoError) throw e;
    // sharp/libvips: formato sconosciuto, file corrotto o oltre il limite di pixel = input non valido; il resto e' un guasto nostro
    if (e instanceof Error && /unsupported image format|input buffer|input file|pixel limit|corrupt|truncated|bad seek|premature end|vips\w*:/i.test(e.message)) throw new InvalidPhotoError();
    console.error("[photos] elaborazione non riuscita", e);
    throw e;
  }
  const key = `${randomUUID()}.webp`;
  await mkdir(uploadsDir(), { recursive: true });
  await writeFile(photoPath(key), out);
  return key;
}

export const readPhoto = (key: string): Promise<Buffer> => readFile(photoPath(key));

/** Best effort: un file mancante o non rimovibile non deve far fallire la richiesta (resta solo un orfano). */
export async function removePhotos(keys: Array<string | null | undefined>): Promise<void> {
  for (const key of keys) {
    if (!key) continue;
    try {
      await unlink(photoPath(key));
    } catch (e) {
      if ((e as { code?: string }).code !== "ENOENT") console.error("[photos] rimozione non riuscita", key, e);
    }
  }
}
