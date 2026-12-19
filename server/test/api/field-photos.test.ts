import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import request from "supertest";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChatWidgetSchema } from "@cecampo/shared";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { searchWidgets } from "../../src/agent/widgets";
import type { TurnCtx } from "../../src/agent/turn";
import { copy } from "../../src/agent/copy";
import { getSearch } from "../../src/domain";
import { groupPhotoUrl } from "../../src/domain/field-photo";
import { totp } from "../../src/http/totp";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { readMultipart } from "../../src/http/multipart";
import { MAX_PHOTO_BYTES } from "../../src/storage/field-photos";
import { app, as, closeDb, db, slot, World } from "./helpers";

const { fields } = schema;
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "cecampo-uploads-"));
  process.env.UPLOADS_DIR = dir;
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.UPLOADS_DIR;
  await closeDb();
});

const worlds: World[] = [];
const newWorld = () => {
  const w = new World();
  worlds.push(w);
  return w;
};
afterAll(async () => {
  for (const w of worlds) await w.cleanup();
});

const jpeg = (width = 800, height = 400) => sharp({ create: { width, height, channels: 3, background: { r: 40, g: 160, b: 60 } } }).jpeg().toBuffer();
const png = (width = 50, height = 50) => sharp({ create: { width, height, channels: 3, background: { r: 200, g: 20, b: 20 } } }).png().toBuffer();
const files = () => readdirSync(dir).sort();
const keyOf = async (fieldId: string) => (await db.select({ k: fields.photoKey }).from(fields).where(eq(fields.id, fieldId)))[0]!.k;
const upload = (userId: string, fieldId: string, buf: Buffer, contentType = "image/jpeg", filename = "foto.jpg") =>
  as(userId).put(`/api/gestore/fields/${fieldId}/photo`).attach("photo", buf, { filename, contentType });

/** GET binario (supertest non accumula i corpi image/*). */
const getBinary = (url: string) =>
  request(app)
    .get(url)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });

async function adminAgent() {
  await resetAdminLockouts(); // ogni codice TOTP vale una volta sola
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  const m = await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
  expect(m.status).toBe(200);
  return agent;
}

describe("foto del campo: upload, serving, permessi", () => {
  it("upload ok: photoUrl nell'elenco, file webp ridimensionato, GET pubblico con cache e CORP; 404 senza foto", async () => {
    const w = newWorld();
    const s = await w.structure();
    const f = await w.field(s.id);
    expect((await request(app).get(`/api/fields/${f.id}/photo`)).status).toBe(404);

    const r = await upload(s.gestoreId, f.id, await jpeg(2400, 1200));
    expect(r.status).toBe(200);
    const key = (await keyOf(f.id))!;
    expect(key).toMatch(/^[0-9a-f-]{36}\.webp$/);
    expect(r.body.field.photoUrl).toBe(`/api/fields/${f.id}/photo?v=${key.replace(".webp", "")}`);
    expect(files()).toContain(key);

    const list = await as(s.gestoreId).get("/api/gestore/fields");
    expect(list.body.fields.find((x: { id: string }) => x.id === f.id)).toMatchObject({ photoUrl: r.body.field.photoUrl, preferred: false });

    // pubblico: nessuna sessione
    const g = await getBinary(r.body.field.photoUrl);
    expect(g.status).toBe(200);
    expect(g.headers["content-type"]).toBe("image/webp");
    expect(g.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(g.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    // versione vecchia o assente: niente cache immutabile
    expect((await getBinary(`/api/fields/${f.id}/photo?v=vecchia`)).headers["cache-control"]).toBe("no-cache");
    expect((await getBinary(`/api/fields/${f.id}/photo`)).headers["cache-control"]).toBe("no-cache");
    const meta = await sharp(g.body as Buffer).metadata();
    expect(meta.format).toBe("webp");
    expect([meta.width, meta.height]).toEqual([1600, 800]); // lato lungo a 1600, proporzioni mantenute

    // senza ingrandire
    const small = await upload(s.gestoreId, f.id, await png(300, 100), "image/png", "x.png");
    expect(small.status).toBe(200);
    const sm = await sharp((await getBinary(small.body.field.photoUrl)).body as Buffer).metadata();
    expect([sm.width, sm.height]).toEqual([300, 100]);
  });

  it("403 su un campo di un'altra struttura, 404 su campo inesistente, 401 senza sessione", async () => {
    const w = newWorld();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f2 = await w.field(s2.id);
    const before = files().length;
    expect((await upload(s1.gestoreId, f2.id, await jpeg())).status).toBe(403);
    expect((await as(s1.gestoreId).delete(`/api/gestore/fields/${f2.id}/photo`)).status).toBe(403);
    expect((await upload(s1.gestoreId, randomUUID(), await jpeg())).status).toBe(404);
    expect((await request(app).put(`/api/gestore/fields/${f2.id}/photo`).attach("photo", await jpeg(), { filename: "a.jpg", contentType: "image/jpeg" })).status).toBe(401);
    expect(files().length).toBe(before);
  });

  it("400 per tipo non valido e per un file non immagine dichiarato jpeg; 415 non multipart; 413 oltre 5 MB", async () => {
    const w = newWorld();
    const s = await w.structure();
    const f = await w.field(s.id);
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).gif().toBuffer();
    const before = files().length;
    const a = await upload(s.gestoreId, f.id, gif, "image/gif", "a.gif");
    expect(a.status).toBe(400);
    expect(a.body.error).toBe("invalid_photo");
    expect((await upload(s.gestoreId, f.id, Buffer.from("non sono un'immagine"), "image/jpeg")).status).toBe(400);
    expect((await as(s.gestoreId).put(`/api/gestore/fields/${f.id}/photo`).send({ x: 1 })).status).toBe(415);
    expect((await as(s.gestoreId).put(`/api/gestore/fields/${f.id}/photo`).attach("altro", await jpeg(), { filename: "a.jpg" })).status).toBe(400);

    // file appena sopra 5 MB (dentro il tetto del content-length): 413 dal controllo sul file
    const over = Buffer.alloc(5 * 1024 * 1024 + 10, 1);
    expect((await upload(s.gestoreId, f.id, over)).status).toBe(413);
    // molto sopra: respinto dal content-length dichiarato, senza leggere il corpo
    const declared = await readMultipart({ headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(6 * 1024 * 1024) } } as never, MAX_PHOTO_BYTES);
    expect(declared).toEqual({ ok: false, status: 413, error: "too_large" });
    expect(await keyOf(f.id)).toBeNull();
    expect(files().length).toBe(before);
  });

  it("sostituzione: cambia v e cancella il file vecchio; DELETE azzera e cancella; il link vecchio e' 404", async () => {
    const w = newWorld();
    const s = await w.structure();
    const f = await w.field(s.id);
    const a = await upload(s.gestoreId, f.id, await jpeg());
    const keyA = (await keyOf(f.id))!;
    const b = await upload(s.gestoreId, f.id, await png(), "image/png", "b.png");
    const keyB = (await keyOf(f.id))!;
    expect(keyB).not.toBe(keyA);
    expect(b.body.field.photoUrl).not.toBe(a.body.field.photoUrl);
    expect(existsSync(join(dir, keyA))).toBe(false);
    expect(existsSync(join(dir, keyB))).toBe(true);

    const d = await as(s.gestoreId).delete(`/api/gestore/fields/${f.id}/photo`);
    expect(d.status).toBe(200);
    expect(d.body.field.photoUrl).toBeNull();
    expect(await keyOf(f.id)).toBeNull();
    expect(existsSync(join(dir, keyB))).toBe(false);
    expect((await request(app).get(a.body.field.photoUrl)).status).toBe(404);
    // cancellare senza foto e' innocuo
    expect((await as(s.gestoreId).delete(`/api/gestore/fields/${f.id}/photo`)).status).toBe(200);
  });

  it("admin: carica e toglie la foto di un campo della struttura; campo di un'altra struttura 404; elimina struttura rimuove i file", async () => {
    const agent = await adminAgent();
    const w = newWorld();
    const s = await w.structure();
    const other = await w.structure();
    const f = await w.field(s.id);
    const f2 = await w.field(s.id);
    const fo = await w.field(other.id);
    const url = (sid: string, fid: string) => `/admin/api/structures/${sid}/fields/${fid}/photo`;

    const up = await agent.put(url(s.id, f.id)).attach("photo", await jpeg(), { filename: "a.jpg", contentType: "image/jpeg" });
    expect(up.status).toBe(200);
    expect(up.body.field.photoUrl).toMatch(new RegExp(`^/api/fields/${f.id}/photo\\?v=`));
    expect((await agent.put(url(s.id, fo.id)).attach("photo", await jpeg(), { filename: "a.jpg", contentType: "image/jpeg" })).status).toBe(404);
    const bad = await agent.put(url(s.id, f.id)).attach("photo", Buffer.from("x"), { filename: "a.jpg", contentType: "image/jpeg" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_photo");
    const detail = await agent.get(`/admin/api/structures/${s.id}`);
    expect(detail.body.fields.find((x: { id: string }) => x.id === f.id).photoUrl).toBe(up.body.field.photoUrl);

    await agent.put(url(s.id, f2.id)).attach("photo", await png(), { filename: "b.png", contentType: "image/png" });
    const k1 = (await keyOf(f.id))!;
    const k2 = (await keyOf(f2.id))!;
    expect(files()).toEqual(expect.arrayContaining([k1, k2]));
    const del = await agent.delete(url(s.id, f2.id));
    expect(del.status).toBe(200);
    expect(files()).not.toContain(k2);

    // l'eliminazione della struttura toglie dal disco le foto dei suoi campi
    expect((await agent.delete(`/admin/api/structures/${s.id}`)).status).toBe(204);
    expect(files()).not.toContain(k1);
  });
});

describe("campo preferito", () => {
  it("impostarlo azzera quello dello stesso formato, non degli altri formati; cambio formato; admin", async () => {
    const w = newWorld();
    const s = await w.structure();
    const g = s.gestoreId;
    const mk = async (name: string, footballType: number, preferred?: boolean) =>
      (await as(g).post("/api/gestore/fields").send({ name, footballType, environment: "indoor", price90Cents: 5000, ...(preferred === undefined ? {} : { preferred }) })).body.field;
    const a = await mk("A", 7, true);
    const b = await mk("B", 7);
    const c = await mk("C", 5, true);
    expect([a.preferred, b.preferred, c.preferred]).toEqual([true, false, true]);
    const pref = async () => Object.fromEntries((await as(g).get("/api/gestore/fields")).body.fields.map((x: { name: string; preferred: boolean }) => [x.name, x.preferred]));

    expect((await as(g).put(`/api/gestore/fields/${b.id}`).send({ preferred: true })).body.field.preferred).toBe(true);
    expect(await pref()).toEqual({ A: false, B: true, C: true });

    // un preferito che cambia formato diventa l'unico preferito del nuovo
    expect((await as(g).put(`/api/gestore/fields/${b.id}`).send({ footballType: 5 })).status).toBe(200);
    expect(await pref()).toEqual({ A: false, B: true, C: false });

    // creare un nuovo preferito dello stesso formato toglie il precedente
    await mk("D", 5, true);
    expect(await pref()).toEqual({ A: false, B: false, C: false, D: true });

    // senza `preferred` nel corpo la modifica non lo tocca
    await as(g).put(`/api/gestore/fields/${(await mk("E", 8)).id}`).send({ price90Cents: 1 });
    expect((await pref()).D).toBe(true);

    // admin: stessa regola
    const agent = await adminAgent();
    const nf = await agent.post(`/admin/api/structures/${s.id}/fields`).send({ name: "F", footballType: 5, environment: "indoor", price90Cents: 1, preferred: true });
    expect(nf.status).toBe(201);
    expect(nf.body.field.preferred).toBe(true);
    expect(await pref()).toMatchObject({ D: false, F: true });
    expect((await agent.patch(`/admin/api/fields/${a.id}`).send({ footballType: 5, preferred: true })).body.field.preferred).toBe(true);
    expect(await pref()).toMatchObject({ F: false, A: true });
  });
});

describe("foto lato giocatore: regola stretta", () => {
  const withPhoto = async (fieldId: string) => {
    const key = `${randomUUID()}.webp`;
    await db.update(fields).set({ photoKey: key }).where(eq(fields.id, fieldId));
    return `/api/fields/${fieldId}/photo?v=${key.replace(".webp", "")}`;
  };

  it("preferito con foto, preferito senza foto (null), nessun preferito (primo alfabetico), preferito disattivato ignorato", async () => {
    const w = newWorld();
    const s = await w.structure();
    const fa = await w.field(s.id, { name: "Alfa", type: 7 });
    const fb = await w.field(s.id, { name: "Beta", type: 7 });
    const fc = await w.field(s.id, { name: "Gamma", type: 7 });
    const ua = await withPhoto(fa.id);
    await withPhoto(fb.id);
    const uc = await withPhoto(fc.id);

    // nessun preferito: il primo in ordine alfabetico
    expect(await groupPhotoUrl(s.id, 7)).toBe(ua);
    // preferito con foto
    await db.update(fields).set({ preferred: true }).where(eq(fields.id, fc.id));
    expect(await groupPhotoUrl(s.id, 7)).toBe(uc);
    // preferito disattivato: ignorato, si torna al primo attivo (anche se il preferito resta marcato)
    await db.update(fields).set({ status: "disabled" }).where(eq(fields.id, fc.id));
    expect(await groupPhotoUrl(s.id, 7)).toBe(ua);
    await db.update(fields).set({ status: "active" }).where(eq(fields.id, fc.id));
    // preferito senza foto: null, anche se gli altri ne hanno (regola stretta)
    await db.update(fields).set({ photoKey: null }).where(eq(fields.id, fc.id));
    expect(await groupPhotoUrl(s.id, 7)).toBeNull();
    // un altro formato non c'entra
    expect(await groupPhotoUrl(s.id, 11)).toBeNull();
  });

  it("anteprima: ogni struttura della lista porta la foto del preferito del formato cercato, null senza foto", async () => {
    const w = newWorld();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id, { name: "Alfa" });
    const f2 = await w.field(s1.id, { name: "Beta" });
    await w.field(s2.id, { name: "Unico" });
    await withPhoto(f1.id);
    const u2 = await withPhoto(f2.id);
    await db.update(fields).set({ preferred: true }).where(eq(fields.id, f2.id));
    const p = await w.player({ order: [s1.id, s2.id] });

    const prev = await as(p.id).post("/api/searches/preview").send({ startAt: slot(41).toISOString() });
    expect(prev.status).toBe(200);
    const byId = new Map<string, { photoUrl: string | null }>(prev.body.list.map((x: { structureId: string; photoUrl: string | null }) => [x.structureId, x]));
    expect(byId.get(s1.id)!.photoUrl).toBe(u2);
    expect(byId.get(s2.id)!.photoUrl).toBeNull();
  });

  it("ricerca: l'opzione porta photoUrl (gruppo senza campo assegnato, campo assegnato altrimenti); widget con visual; widget vecchi senza visual si leggono ancora", async () => {
    const w = newWorld();
    const s = await w.structure();
    const f1 = await w.field(s.id, { name: "Alfa" });
    const f2 = await w.field(s.id, { name: "Beta" });
    const u1 = await withPhoto(f1.id);
    const u2 = await withPhoto(f2.id);
    await db.update(fields).set({ preferred: true }).where(eq(fields.id, f2.id));
    const p = await w.player({ order: [s.id] });

    const created = await as(p.id).post("/api/searches").send({ startAt: slot(40).toISOString() });
    expect(created.status).toBe(201);
    expect(created.body.search.options[0]).toMatchObject({ structureId: s.id, fieldId: null, footballType: 5, photoUrl: u2 }); // preferito
    expect((await getSearch(created.body.search.id))!.options[0]!.photoUrl).toBe(u2);

    // campo assegnato: la foto di quel campo, non quella del preferito
    await db.update(schema.searchOptions).set({ state: "available" }).where(eq(schema.searchOptions.fieldId, f1.id));
    const again = (await getSearch(created.body.search.id))!;
    expect(again.options[0]).toMatchObject({ fieldId: f1.id, photoUrl: u1 });
    expect((await as(p.id).get(`/api/searches/${created.body.search.id}`)).body.search.options[0].photoUrl).toBe(u1);

    // widget di ricerca con visual
    const t = { c: copy(), act: () => ({ id: "x", label: "x", variant: "primary", action: { type: "text", text: "x" } }) } as unknown as TurnCtx;
    const card = searchWidgets(t, again).find((x) => x.type === "result_card")!;
    expect(card).toMatchObject({ visual: { footballType: 5, photoUrl: u1 } });
    expect(ChatWidgetSchema.safeParse(card).success).toBe(true);
    // widget salvati prima senza visual: ancora validi
    expect(ChatWidgetSchema.safeParse({ type: "result_card", state: "pending", title: "Vecchio", refs: { structureId: s.id } }).success).toBe(true);
    expect(ChatWidgetSchema.safeParse({ type: "result_card", state: "pending", title: "Nuovo", visual: { footballType: 7 } }).success).toBe(true);
    expect(ChatWidgetSchema.safeParse({ type: "result_card", state: "pending", title: "Nuovo", visual: { footballType: 6 } }).success).toBe(false);
  });
});
