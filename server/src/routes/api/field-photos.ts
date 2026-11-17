/** GET /api/fields/:fieldId/photo — pubblico (e' un <img> di un'altra origine, senza sessione): serve la foto corrente del campo. */
import { eq } from "drizzle-orm";
import { Router } from "express";
import { db, schema } from "../../db/client";
import { httpError, uuidParam } from "../../http/util";
import { photoVersion, readPhoto } from "../../storage/field-photos";

const { fields } = schema;

export function fieldPhotosRouter(): Router {
  const r = Router();
  r.get("/fields/:fieldId/photo", async (req, res) => {
    const [f] = await db.select({ photoKey: fields.photoKey }).from(fields).where(eq(fields.id, uuidParam(req, "fieldId")));
    if (!f?.photoKey) throw httpError(404, "not_found");
    let buf: Buffer;
    try {
      buf = await readPhoto(f.photoKey);
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") throw httpError(404, "not_found");
      throw e;
    }
    // `?v=` cambia a ogni sostituzione: immutabile solo se coincide con la versione corrente, altrimenti un link vecchio non resta in cache.
    const current = req.query.v === photoVersion(f.photoKey);
    res.set({ "Content-Type": "image/webp", "Cache-Control": current ? "public, max-age=31536000, immutable" : "no-cache", "Cross-Origin-Resource-Policy": "cross-origin" });
    res.send(buf);
  });
  return r;
}
