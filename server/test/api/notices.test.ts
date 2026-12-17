import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { as, closeDb, slot, World } from "./helpers";
import { resetConfig } from "../domain/helpers";
import { setDomainConfig } from "../../src/domain/config";

afterAll(closeDb);

const worlds: World[] = [];
afterAll(async () => {
  for (const x of worlds) await x.cleanup();
});

async function scenario() {
  const w = new World();
  worlds.push(w);
  const s1 = await w.structure();
  const s2 = await w.structure();
  const f1 = await w.field(s1.id);
  const f1b = await w.field(s1.id);
  const f2 = await w.field(s2.id);
  const p = await w.player({ order: [f1.id, f2.id], auto: false });
  return { s1, s2, f1, f1b, f2, p };
}

describe("avvisi con periodo (Trello #145)", () => {
  it("gestore: crea con periodo, lo rilegge; intervallo non valido o passato è 422; scaduto non compare", async () => {
    resetConfig();
    const { s1, p } = await scenario();
    const url = "/api/gestore/notices";
    const h = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
    const post = (b: object) => as(s1.gestoreId).post(url).send({ text: "Docce guaste", fieldId: null, ...b });
    const only = await post({ startsAt: h(1) });
    expect(only.status).toBe(422);
    expect(only.body.error).toBe("invalid_interval");
    expect((await post({ startsAt: h(3), endsAt: h(2) })).body.error).toBe("invalid_interval");
    const past = await post({ startsAt: h(-3), endsAt: h(-2) });
    expect(past.status).toBe(422);
    expect(past.body.error).toBe("interval_past");
    expect((await post({ startsAt: "ieri", endsAt: h(2) })).status).toBe(400);
    const ok = await post({ startsAt: h(1), endsAt: h(2) });
    expect(ok.status).toBe(200);
    const plain = await post({ text: "Parcheggio chiuso" });
    expect(plain.status).toBe(200);
    const list = await as(s1.gestoreId).get(url);
    const withPeriod = list.body.notices.find((n: { text: string }) => n.text === "Docce guaste");
    expect(withPeriod).toMatchObject({ startsAt: expect.any(String), endsAt: expect.any(String) });
    expect(list.body.notices.find((n: { text: string }) => n.text === "Parcheggio chiuso")).toMatchObject({ startsAt: null, endsAt: null });
    const seen = await as(p.id).get(`/api/notices?structureIds=${s1.id}`);
    expect(seen.body.notices[s1.id]).toHaveLength(2);
  });
});

describe("avvisi di struttura e di campo (Trello #63)", () => {
  it("gestore: 403 per altri, 400 per body non valido, idempotenza, lista con alertDays, rimozione", async () => {
    resetConfig();
    setDomainConfig({ noticeAlertDays: 5 });
    const { s1, s2, f1, f2, p } = await scenario();
    const url = "/api/gestore/notices";
    expect((await as(p.id).post(url).send({ text: "Parcheggio chiuso", fieldId: null })).status).toBe(403);
    expect((await as(s1.gestoreId).post(`${url}?structureId=${s2.id}`).send({ text: "Parcheggio chiuso", fieldId: null })).status).toBe(403);
    for (const body of [{ text: "", fieldId: null }, { text: "ab", fieldId: null }, { text: "x".repeat(301), fieldId: null }, { text: "Parcheggio chiuso" }, { text: "Parcheggio chiuso", fieldId: "nope" }]) {
      expect((await as(s1.gestoreId).post(url).send(body)).status).toBe(400);
    }
    // campo di un'altra struttura: 404 field_not_found
    const bad = await as(s1.gestoreId).post(url).send({ text: "Luci spente", fieldId: f2.id });
    expect(bad.status).toBe(404);
    expect(bad.body.error).toBe("field_not_found");

    const ok = await as(s1.gestoreId).post(url).set("idempotency-key", "ntc-1").send({ text: "  Parcheggio chiuso ", fieldId: null });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "applied", noticeId: expect.any(String) });
    expect((await as(s1.gestoreId).post(url).set("idempotency-key", "ntc-1").send({ text: "Parcheggio chiuso", fieldId: null })).body.status).toBe("duplicate");
    const fieldNote = await as(s1.gestoreId).post(url).send({ text: "Luci spente", fieldId: f1.id });
    expect(fieldNote.status).toBe(200);

    const list = await as(s1.gestoreId).get(url);
    expect(list.status).toBe(200);
    expect(list.body.alertDays).toBe(5);
    expect(list.body.notices).toEqual([
      // newest first, like the other views
      { id: fieldNote.body.noticeId, text: "Luci spente", fieldId: f1.id, fieldName: f1.name, createdAt: expect.any(String), startsAt: null, endsAt: null },
      { id: ok.body.noticeId, text: "Parcheggio chiuso", fieldId: null, fieldName: null, createdAt: expect.any(String), startsAt: null, endsAt: null },
    ]);
    expect((await as(s2.gestoreId).get(url)).body.notices).toEqual([]);
    expect((await as(p.id).get(url)).status).toBe(403);

    expect((await as(s2.gestoreId).delete(`${url}/${ok.body.noticeId}`)).status).toBe(403);
    expect((await as(s1.gestoreId).delete(`${url}/${randomUUID()}`)).status).toBe(404);
    expect((await as(s1.gestoreId).delete(`${url}/${ok.body.noticeId}`)).body.status).toBe("applied");
    expect((await as(s1.gestoreId).delete(`${url}/${ok.body.noticeId}`)).body.status).toBe("duplicate");
    expect((await as(s1.gestoreId).get(url)).body.notices.map((n: { id: string }) => n.id)).toEqual([fieldNote.body.noticeId]);
  });

  it("giocatore: GET /api/notices filtra per struttura, 401 anonimo, 400 id non validi o oltre 20", async () => {
    resetConfig();
    const { s1, s2, f1, p } = await scenario();
    const made = await as(s1.gestoreId).post("/api/gestore/notices").send({ text: "Luci spente", fieldId: f1.id });
    expect(made.status).toBe(200);
    const r = await as(p.id).get(`/api/notices?structureIds=${s1.id},${s2.id}`);
    expect(r.status).toBe(200);
    expect(r.body.notices[s1.id]).toEqual([{ id: made.body.noticeId, text: "Luci spente", fieldId: f1.id, fieldName: f1.name, createdAt: expect.any(String), startsAt: null, endsAt: null }]);
    expect(r.body.notices[s2.id]).toEqual([]);
    expect(Object.keys((await as(p.id).get(`/api/notices?structureIds=${s2.id}`)).body.notices)).toEqual([s2.id]);
    expect((await as(s2.gestoreId).get(`/api/notices?structureIds=${s1.id}`)).body.notices[s1.id]).toHaveLength(1);
    expect((await as(p.id).get("/api/notices?structureIds=abc")).status).toBe(400);
    const many = Array.from({ length: 21 }, () => randomUUID()).join(",");
    expect((await as(p.id).get(`/api/notices?structureIds=${many}`)).status).toBe(400);
    const twenty = Array.from({ length: 20 }, () => randomUUID()).join(",");
    expect((await as(p.id).get(`/api/notices?structureIds=${twenty}`)).status).toBe(200);
    expect((await as(p.id).get("/api/notices")).body).toEqual({ notices: {} });
    const { default: request } = await import("supertest");
    const { app } = await import("./helpers");
    expect((await request(app).get(`/api/notices?structureIds=${s1.id}`)).status).toBe(401);
  });

  it("la ricerca espone fieldIds, i campi delle gambe di ogni struttura", async () => {
    resetConfig();
    const { f1, f1b, f2, p } = await scenario();
    const res = await as(p.id).post("/api/searches").send({ startAt: slot(12).toISOString() });
    expect(res.status).toBe(201);
    const opts = res.body.search.options as Array<{ fieldIds: string[] }>;
    expect(opts).toHaveLength(2);
    expect(opts.map((o) => [...o.fieldIds].sort())).toEqual(expect.arrayContaining([[f1.id, f1b.id].sort(), [f2.id]]));
  });
});
