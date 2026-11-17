/** PUT/DELETE della foto di un campo: logica comune alle route gestore e admin (che differiscono solo nel formato d'errore). */
import type { Request } from "express";
import { swapPhotoKey as swap } from "../domain/field-write";
import { InvalidPhotoError, MAX_PHOTO_BYTES, removePhotos, savePhoto } from "../storage/field-photos";
import { readMultipart } from "./multipart";
import type { schema } from "../db/client";

type FieldRow = typeof schema.fields.$inferSelect;
export type PhotoFail = (status: number, code: string) => Error;

/** multipart con un campo `photo`: 415 non multipart, 413 oltre 5 MB, 400 file mancante o non immagine jpeg/png/webp. */
export async function putFieldPhoto(req: Request, fieldId: string, fail: PhotoFail): Promise<FieldRow> {
  const mp = await readMultipart(req, MAX_PHOTO_BYTES);
  if (!mp.ok) throw fail(mp.status, mp.error === "too_large" ? "photo_too_large" : mp.error);
  const file = mp.form.get("photo");
  if (!(file instanceof File) || file.size === 0) throw fail(400, "photo_required");
  if (file.size > MAX_PHOTO_BYTES) throw fail(413, "photo_too_large");
  let key: string;
  try {
    key = await savePhoto(Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    if (e instanceof InvalidPhotoError) throw fail(400, "invalid_photo");
    throw e;
  }
  let r;
  try {
    r = await swap(fieldId, key);
  } catch (e) {
    await removePhotos([key]);
    throw e;
  }
  if (!r) {
    await removePhotos([key]);
    throw fail(404, "not_found");
  }
  await removePhotos([r.previous]); // dopo il commit
  return r.field;
}

export async function deleteFieldPhoto(fieldId: string, fail: PhotoFail): Promise<FieldRow> {
  const r = await swap(fieldId, null);
  if (!r) throw fail(404, "not_found");
  await removePhotos([r.previous]);
  return r.field;
}
