import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { domainConfig } from "../../src/domain/config";
import { dispatchOnce, processRow } from "../../src/channels/dispatcher";
import { legacyReportConflict } from "../domain/legacy-conflict";
import { delegate, gestoreActor } from "../domain/helpers";
import { as, app, bookingOfSearch, checkFor, closeDb, db, slot, World } from "./helpers";

afterAll(closeDb);

const worlds: World[] = [];
const newWorld = () => {
  const x = new World();
  worlds.push(x);
  return x;
};
afterAll(async () => {
  for (const x of worlds) await x.cleanup();
});

/** Due strutture con un campo ciascuna e un giocatore verificato che le ordina [f1, f2]. */
async function scenario(opts: { auto?: boolean; verified?: boolean } = {}) {
  const w = newWorld();
  const s1 = await w.structure();
  const s2 = await w.structure();
  const f1 = await w.field(s1.id);
  const f2 = await w.field(s2.id);
  const p = await w.player({ order: [f1.id, f2.id], auto: opts.auto ?? false, verified: opts.verified });
  return { s1, s2, f1, f2, p };
}
const searchBody = (start: Date, extra: object = {}) => ({ startAt: start.toISOString(), ...extra });

describe("player API", () => {
  it("verification gate: 403 verification_required lists what is missing (docs/02 §2.3)", async () => {
    const { p } = await scenario({ verified: false });
    const r = await as(p.id).post("/api/searches").send(searchBody(slot(10)));
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: "verification_required", missing: ["email", "phone", "identity"] });
    // l'anteprima resta possibile e segnala il blocco
    const prev = await as(p.id).post("/api/searches/preview").send(searchBody(slot(10)));
    expect(prev.status).toBe(200);
    expect(prev.body.verification).toEqual({ ok: false, missing: ["email", "phone", "identity"] });
  });

  it("preferences round-trip (UC29) and the catalog", async () => {
    const { p, s1, s2, f1, f2 } = await scenario();
    const cat = await as(p.id).get("/api/catalog");
    expect(cat.status).toBe(200);
    expect(cat.body.fields.map((f: { fieldId: string }) => f.fieldId)).toEqual(expect.arrayContaining([f1.id, f2.id]));

    const prefs = { orderedStructureIds: [s2.id, s1.id], excludedStructureIds: [s1.id], automaticBookingDefault: true, footballType: 5, radiusKm: 20, environment: null, maxPriceCents: 9000, home: { lat: 41.9, lng: 12.5, label: "Roma" } };
    const put = await as(p.id).put("/api/me/prefs").send(prefs);
    expect(put.status).toBe(200);
    expect(put.body).toEqual(prefs);
    expect((await as(p.id).get("/api/me/prefs")).body).toEqual(prefs);
    expect((await as(p.id).put("/api/me/prefs").send({ ...prefs, radiusKm: 49 })).status).toBe(400); // 0-48 km
    expect((await as(p.id).put("/api/me/prefs").send({ ...prefs, excludedStructureIds: ["00000000-0000-4000-8000-000000000000"] })).status).toBe(422);
    // un id di campo non e' una struttura: le preferenze sono per struttura
    expect((await as(p.id).put("/api/me/prefs").send({ ...prefs, orderedStructureIds: [f1.id] })).status).toBe(422);
  });

  it("structure profiles: CRUD, seeding from personal prefs, name uniqueness, ownership, cap (Trello #100)", async () => {
    const { p, s1, s2 } = await scenario();
    const other = (await scenario()).p;
    const prefs = { orderedStructureIds: [s2.id, s1.id], excludedStructureIds: [s1.id], automaticBookingDefault: false, footballType: 5, radiusKm: 20, environment: null, maxPriceCents: null };
    await as(p.id).put("/api/me/prefs").send(prefs);

    const created = await as(p.id).post("/api/me/profiles").send({ name: "  Gruppo calcetto giovedì " });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: expect.any(String), name: "Gruppo calcetto giovedì", orderedStructureIds: [s2.id, s1.id], excludedStructureIds: [s1.id] });
    const id = created.body.id as string;

    expect((await as(p.id).post("/api/me/profiles").send({ name: "GRUPPO CALCETTO GIOVEDÌ" })).body.error).toBe("profile_name_taken");
    expect((await as(p.id).post("/api/me/profiles").send({ name: "GRUPPO CALCETTO GIOVEDÌ" })).status).toBe(409);
    expect((await as(p.id).post("/api/me/profiles").send({ name: "   " })).status).toBe(400);
    expect((await as(p.id).post("/api/me/profiles").send({ name: "X", orderedStructureIds: ["00000000-0000-4000-8000-000000000000"] })).status).toBe(422);

    const upd = await as(p.id).put(`/api/me/profiles/${id}`).send({ name: "Lunedì", orderedStructureIds: [s1.id] });
    expect(upd.status).toBe(200);
    expect(upd.body).toEqual({ id, name: "Lunedì", orderedStructureIds: [s1.id], excludedStructureIds: [s1.id] }); // excluded omitted = unchanged
    expect((await as(p.id).get("/api/me/profiles")).body.profiles).toEqual([upd.body]);
    // personal prefs untouched
    expect((await as(p.id).get("/api/me/prefs")).body.orderedStructureIds).toEqual([s2.id, s1.id]);

    // other player's profile: 404 on update and delete, invisible in the list
    expect((await as(other.id).put(`/api/me/profiles/${id}`).send({ name: "Mio" })).status).toBe(404);
    expect((await as(other.id).delete(`/api/me/profiles/${id}`)).status).toBe(404);
    expect((await as(other.id).get("/api/me/profiles")).body.profiles).toEqual([]);
    // the same name is free for another player
    expect((await as(other.id).post("/api/me/profiles").send({ name: "Lunedì" })).status).toBe(201);

    expect((await as(p.id).delete(`/api/me/profiles/${id}`)).status).toBe(200);
    expect((await as(p.id).delete(`/api/me/profiles/${id}`)).status).toBe(404);

    for (let i = 0; i < 20; i++) expect((await as(p.id).post("/api/me/profiles").send({ name: `P${i}` })).status).toBe(201);
    const over = await as(p.id).post("/api/me/profiles").send({ name: "P20" });
    expect(over.status).toBe(422);
    expect(over.body.error).toBe("too_many_profiles");

    // unknown profile on a search: 404
    expect((await as(p.id).post("/api/searches/preview").send(searchBody(slot(10), { overrides: { profileId: "00000000-0000-4000-8000-000000000000" } }))).status).toBe(404);
  });

  it("POST /searches dal calendario: bozza e riepilogo della chat si azzerano, resta una nota e le schede entrano in chat (Trello #30, #129)", async () => {
    const { p } = await scenario();
    const state = await import("../../src/agent/state");
    const user = { id: p.id, role: "player" as const };
    const conv = await state.loadConversation("pwa", p.id, user);
    conv.scope.draft = { date: "2037-06-03", time: "21:00", footballType: 5 };
    conv.scope.recap = { id: "r1", startAt: slot(10).toISOString(), footballType: 5, environment: null, maxPriceCents: null, radiusKm: 10, mode: "manual", shownAt: new Date().toISOString() };
    await state.saveScope(conv);

    const r = await as(p.id).post("/api/searches").send(searchBody(slot(10)));
    expect(r.status).toBe(201);
    const after = await state.peekScope("pwa", p.id, p.id);
    expect(after?.draft).toBeUndefined();
    expect(after?.recap).toBeUndefined();
    expect(after?.notes.at(-1)).toMatch(/^Il giocatore ha avviato dal calendario una ricerca per il .+ alle \d{2}:\d{2}\.$/);
    // la ricerca viva è anche in chat: un messaggio senza testo con le sole schede della ricerca
    const history = (await as(p.id).get("/api/chat/history")).body.messages as { role: string; text: string | null; widgets: { type: string; refs?: { searchId?: string } }[] }[];
    const last = history.at(-1)!;
    expect(last.role).toBe("assistant");
    expect(last.text).toBeNull();
    expect(last.widgets.length).toBeGreaterThan(0);
    expect(last.widgets.every((w) => w.type === "result_card" && w.refs?.searchId === r.body.search.id)).toBe(true);
  });

  it("POST /searches chiusa subito senza disponibilità: il riepilogo si azzera, la bozza resta e la nota lo dice", async () => {
    const w = newWorld();
    const s = await w.structure();
    const f = await w.field(s.id);
    const first = await w.player({ order: [f.id], auto: true });
    const p = await w.player({ order: [f.id] });
    await delegate(s, f.id, slot(20, 21, 30));
    expect((await as(first.id).post("/api/searches").send(searchBody(slot(20, 21, 30)))).status).toBe(201);

    const state = await import("../../src/agent/state");
    const conv = await state.loadConversation("pwa", p.id, { id: p.id, role: "player" });
    conv.scope.draft = { date: "2037-06-21", time: "21:30", footballType: 5 };
    conv.scope.recap = { id: "r1", startAt: slot(20, 21, 30).toISOString(), footballType: 5, environment: null, maxPriceCents: null, radiusKm: 10, mode: "manual", shownAt: new Date().toISOString() };
    await state.saveScope(conv);

    const r = await as(p.id).post("/api/searches").send(searchBody(slot(20, 21, 30)));
    expect(r.status).toBe(201);
    expect(r.body.search.status).toBe("NO_AVAILABILITY");
    const after = await state.peekScope("pwa", p.id, p.id);
    expect(after?.draft).toBeTruthy();
    expect(after?.recap).toBeUndefined();
    expect(after?.notes.at(-1)).toMatch(/^Il giocatore ha avviato dal calendario una ricerca per il .+ alle \d{2}:\d{2}, chiusa subito senza disponibilità\.$/);
    // chiusa subito: nessuna scheda in chat
    expect((await as(p.id).get("/api/chat/history")).body.messages).toEqual([]);
  });

  it("POST /searches senza conversazione della chat: la ricerca viva la crea con le sue schede, 201 lo stesso", async () => {
    const { p } = await scenario();
    const state = await import("../../src/agent/state");
    expect((await as(p.id).post("/api/searches").send(searchBody(slot(10)))).status).toBe(201);
    expect(await state.findConversation("pwa", p.id, p.id)).not.toBeNull();
    expect((await as(p.id).get("/api/chat/history")).body.messages).toHaveLength(1);
  });

  it("one active search per player: the second create is a typed 409 with the existing id", async () => {
    const { p } = await scenario();
    const first = await as(p.id).post("/api/searches").send(searchBody(slot(11)));
    expect(first.status).toBe(201);
    expect(first.body.search).toMatchObject({ status: "SEARCHING", mode: "manual" });
    expect(first.body.search.options).toHaveLength(2);

    const again = await as(p.id).post("/api/searches").send(searchBody(slot(12)));
    expect(again.status).toBe(409);
    expect(again.body).toEqual({ error: "active_search_exists", searchId: first.body.search.id });

    const active = await as(p.id).get("/api/searches/active");
    expect(active.body.search.id).toBe(first.body.search.id);
    expect((await as(p.id).get(`/api/searches/${first.body.search.id}`)).status).toBe(200);

    expect((await as(p.id).post(`/api/searches/${first.body.search.id}/cancel`)).status).toBe(200);
    expect((await as(p.id).post(`/api/searches/${first.body.search.id}/cancel`)).status).toBe(409);
    expect((await as(p.id).get("/api/searches/active")).body.search).toBeNull();
  });

  it("a search of another player is invisible (404)", async () => {
    const a = await scenario();
    const b = await scenario();
    const s = await as(a.p.id).post("/api/searches").send(searchBody(slot(13)));
    expect((await as(b.p.id).get(`/api/searches/${s.body.search.id}`)).status).toBe(404);
    expect((await as(b.p.id).post(`/api/searches/${s.body.search.id}/cancel`)).status).toBe(404);
  });

  it("overrides (mode, order) are honoured by the preview", async () => {
    const { p, s1, s2 } = await scenario();
    const r = await as(p.id).post("/api/searches/preview").send(searchBody(slot(14), { overrides: { mode: "auto", orderedStructureIds: [s2.id, s1.id] } }));
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty("recapEditable");
    expect(r.body.mode).toBe("auto");
    expect(r.body.list.map((x: { structureId: string }) => x.structureId)).toEqual([s2.id, s1.id]);
  });

  it("option accept: Idempotency-Key makes the HTTP click idempotent; a late click without key is a duplicate, not a second booking", async () => {
    const { p, s1, s2, f1, f2 } = await scenario({ auto: false });
    const start = slot(15);
    const created = await as(p.id).post("/api/searches").send(searchBody(start));
    const sid = created.body.search.id as string;

    // un'alternativa (2a scelta) risponde SI: «Vuoi prenotare?»
    const check = (await checkFor(f2.id, start))!;
    const ans = await as(s2.gestoreId).post(`/api/gestore/checks/${check.id}/answer`).send({ answer: "yes" });
    expect(ans.status).toBe(200);
    const search = (await as(p.id).get(`/api/searches/${sid}`)).body.search;
    const opt = search.options.find((o: { structureId: string }) => o.structureId === s2.id);
    expect(opt.state).toBe("available");
    expect(search.status).toBe("OPTIONS_AVAILABLE");

    const key = `idem-${Math.random().toString(36).slice(2)}`;
    const a1 = await as(p.id).post(`/api/searches/${sid}/options/${opt.optionId}/accept`).set("Idempotency-Key", key);
    expect(a1.status).toBe(200);
    expect(a1.body).toMatchObject({ status: "booked", duplicate: false });
    const a2 = await as(p.id).post(`/api/searches/${sid}/options/${opt.optionId}/accept`).set("Idempotency-Key", key);
    expect(a2.status).toBe(200);
    expect(a2.body).toMatchObject({ status: "booked", bookingId: a1.body.bookingId, code: a1.body.code, duplicate: true });
    const a3 = await as(p.id).post(`/api/searches/${sid}/options/${opt.optionId}/accept`);
    expect(a3.body).toMatchObject({ bookingId: a1.body.bookingId, duplicate: true });

    const b = await bookingOfSearch(sid);
    expect(b?.id).toBe(a1.body.bookingId);
    // prenotazioni del giocatore
    const list = await as(p.id).get("/api/bookings");
    expect(list.body.bookings.map((x: { id: string }) => x.id)).toContain(b!.id);
    const detail = await as(p.id).get(`/api/bookings/${b!.id}`);
    expect(detail.body.booking).toMatchObject({ code: a1.body.code, status: "BOOKED", fieldId: f2.id });
    // un altro giocatore non la vede
    const other = await scenario();
    expect((await as(other.p.id).get(`/api/bookings/${b!.id}`)).status).toBe(404);
    // la struttura 1 non ha nulla
    expect(f1.id).not.toBe(b!.fieldId);
    expect(s1.id).not.toBe(b!.structureId);
  });

  it("decline: «No» drops the option for this search only", async () => {
    const { p, s2, f2 } = await scenario({ auto: false });
    const start = slot(16);
    const sid = (await as(p.id).post("/api/searches").send(searchBody(start))).body.search.id as string;
    const check = (await checkFor(f2.id, start))!;
    await as(s2.gestoreId).post(`/api/gestore/checks/${check.id}/answer`).send({ answer: "yes" });
    const opt = (await as(p.id).get(`/api/searches/${sid}`)).body.search.options.find((o: { structureId: string }) => o.structureId === s2.id);
    expect((await as(p.id).post(`/api/searches/${sid}/options/${opt.optionId}/decline`)).status).toBe(200);
    expect((await as(p.id).post(`/api/searches/${sid}/options/${opt.optionId}/decline`)).status).toBe(409);
    expect(await bookingOfSearch(sid)).toBeUndefined();
  });
});

describe("gestore API: authorization and workflow", () => {
  it("a gestore cannot touch another structure (403) but sees his own", async () => {
    const { s1, s2, f1, f2, p } = await scenario({ auto: true });
    const start = slot(20);
    await as(p.id).post("/api/searches").send(searchBody(start));
    const c1 = (await checkFor(f1.id, start))!;
    const c2 = (await checkFor(f2.id, start))!;

    // elenco: solo le proprie verifiche, anonime
    const mine = await as(s1.gestoreId).get("/api/gestore/checks");
    expect(mine.status).toBe(200);
    expect(mine.body.checks.map((c: { id: string }) => c.id)).toEqual([c1.id]);
    expect(JSON.stringify(mine.body)).not.toMatch(/player|userId|phone/i);

    expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c2.id}/answer`).send({ answer: "yes" })).status).toBe(403);
    expect((await as(s1.gestoreId).get(`/api/gestore/calendar?fieldId=${f2.id}`)).status).toBe(403);
    expect((await as(s1.gestoreId).put(`/api/gestore/fields/${f2.id}`).send({ name: "Rubato" })).status).toBe(403);
    expect((await as(s1.gestoreId).get(`/api/gestore/structure?structureId=${s2.id}`)).status).toBe(403);
    expect((await as(s1.gestoreId).post("/api/gestore/external-events").send({ fieldId: f2.id, from: start.toISOString(), to: new Date(start.getTime() + 5400_000).toISOString() })).status).toBe(403);
    expect((await as(s1.gestoreId).post("/api/gestore/delegations/preview").send({ kind: "single", fieldId: f2.id, startAt: start.toISOString() })).status).toBe(403);
    // un giocatore non e' un gestore
    expect((await as(p.id).get("/api/gestore/checks")).status).toBe(403);

    // SI sul proprio campo: prenotazione automatica (auto ON) e dettaglio con i dati autorizzati
    expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c1.id}/answer`).send({ answer: "yes" })).status).toBe(200);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f1.id));
    expect(b?.status).toBe("BOOKED");
    const detail = await as(s1.gestoreId).get(`/api/gestore/bookings/${b!.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.booking.player).toMatchObject({ name: p.name, phone: p.phoneE164 });
    expect((await as(s2.gestoreId).get(`/api/gestore/bookings/${b!.id}`)).status).toBe(403);

    // segnalazione di variazione (UC17): solo la struttura della prenotazione
    expect((await as(s2.gestoreId).post(`/api/gestore/bookings/${b!.id}/conflict`).send({ reason: "other" })).status).toBe(403);
    const cf = await as(s1.gestoreId).post(`/api/bookings/${b!.id}/conflict`).send({ reason: "already_busy", details: "Doppia prenotazione" });
    expect(cf.status).toBe(200);
    // S3b: la segnalazione annulla subito la prenotazione
    const seen = (await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking;
    expect(seen).toMatchObject({ status: "CANCELLED", cancellation: { by: "gestore", reason: "structure", structureReason: { code: "already_busy", details: "Doppia prenotazione" } } });
  });

  it("fromClosure: true se l'ha annullata una chiusura del gestore, false se la segnalazione «Chiusura» e' sulla prenotazione", async () => {
    const book = async (day: number) => {
      const { p, s1, f1 } = await scenario({ auto: true });
      const start = slot(day);
      await as(p.id).post("/api/searches").send(searchBody(start));
      const c1 = (await checkFor(f1.id, start))!;
      expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c1.id}/answer`).send({ answer: "yes" })).status).toBe(200);
      const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f1.id));
      return { p, s1, b: b!, start };
    };
    // chiusura della struttura: fromClosure true su vista giocatore, elenco e dettaglio gestore
    const a = await book(23);
    // la chiusura annulla una prenotazione: l'anteprima la mostra e la conferma ne porta il token
    const closeBody = { structureId: a.s1.id, ranges: [{ from: slot(23, 19).toISOString(), to: slot(23, 22).toISOString() }] };
    const preview = await as(a.s1.gestoreId).post("/api/gestore/closures/preview").send(closeBody);
    expect(preview.body.bookings.map((x: { id: string }) => x.id)).toEqual([a.b.id]);
    const closed = await as(a.s1.gestoreId).post("/api/gestore/closures").send({ ...closeBody, note: "Ferie", previewToken: preview.body.previewToken });
    expect(closed.status).toBe(201);
    const seen = (await as(a.p.id).get(`/api/bookings/${a.b.id}`)).body.booking;
    expect(seen.cancellation.structureReason).toEqual({ code: "closure", details: "Ferie", fromClosure: true });
    const list = (await as(a.p.id).get("/api/bookings")).body.bookings.find((x: { id: string }) => x.id === a.b.id);
    expect(list.cancellation.structureReason).toMatchObject({ code: "closure", fromClosure: true });
    expect((await as(a.s1.gestoreId).get(`/api/gestore/bookings/${a.b.id}`)).body.booking.cancellation.structureReason).toMatchObject({ code: "closure", fromClosure: true });
    // «Segnala variazione» con motivo Chiusura: la chiusura e' scelta sulla singola prenotazione, non e' una chiusura del gestore
    const r = await book(24);
    expect((await as(r.s1.gestoreId).post(`/api/gestore/bookings/${r.b.id}/conflict`).send({ reason: "closure", details: "Lavori" })).status).toBe(200);
    expect((await as(r.p.id).get(`/api/bookings/${r.b.id}`)).body.booking.cancellation.structureReason).toEqual({ code: "closure", details: "Lavori", fromClosure: false });
    expect((await as(r.s1.gestoreId).get(`/api/gestore/bookings/${r.b.id}`)).body.booking.cancellation.structureReason).toMatchObject({ code: "closure", fromClosure: false });
  });

  it("anteprima della ricerca: availability e closedReason per struttura nello slot", async () => {
    const { p, s1, f1 } = await scenario();
    const start = slot(25);
    expect((await as(s1.gestoreId).post("/api/gestore/closures").send({ structureId: s1.id, ranges: [{ from: slot(25, 19).toISOString(), to: slot(25, 22).toISOString() }], note: "Ferie" })).status).toBe(201);
    void f1;
    const prev = (await as(p.id).post("/api/searches/preview").send(searchBody(start))).body;
    const one = prev.candidates.find((c: { structureId: string }) => c.structureId === s1.id);
    expect(one).toMatchObject({ availability: "closed", closedReason: "Ferie" });
    expect(prev.list.find((c: { structureId: string }) => c.structureId === s1.id)).toMatchObject({ availability: "closed", closedReason: "Ferie" });
    expect(prev.candidates.filter((c: { structureId: string }) => c.structureId !== s1.id).every((c: { availability: unknown }) => c.availability === null)).toBe(true);
  });

  it("«Altro» needs a written reason (422 details_required); the player always sees the reason, also once the booking is cancelled", async () => {
    const { p, s1, f1 } = await scenario({ auto: true });
    const start = slot(21);
    await as(p.id).post("/api/searches").send(searchBody(start));
    const c1 = (await checkFor(f1.id, start))!;
    expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c1.id}/answer`).send({ answer: "yes" })).status).toBe(200);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f1.id));
    const url = `/api/gestore/bookings/${b!.id}/conflict`;
    for (const body of [{ reason: "other" }, { reason: "other", details: "  " }, { reason: "other", details: "no" }]) {
      const r = await as(s1.gestoreId).post(url).send(body);
      expect(r.status).toBe(422);
      expect(r.body).toEqual({ error: "details_required" });
    }
    expect((await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking.status).toBe("BOOKED");

    expect((await as(s1.gestoreId).post(url).send({ reason: "other", details: "Campo allagato" })).status).toBe(200);
    const open = (await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking;
    // S3b: cancelled at once, the booking carries the structure's reason
    expect(open.status).toBe("CANCELLED");
    expect(open.conflict).toMatchObject({ status: "declined", reasonCode: "other", details: "Campo allagato" });
    expect(open.cancellation).toEqual({ by: "gestore", reason: "structure", structureReason: { code: "other", details: "Campo allagato", fromClosure: false } });
    const list = (await as(p.id).get("/api/bookings")).body.bookings.find((x: { id: string }) => x.id === b!.id);
    expect(list.cancellation).toMatchObject({ reason: "structure", structureReason: { details: "Campo allagato" } });
    const gdetail = (await as(s1.gestoreId).get(`/api/gestore/bookings/${b!.id}`)).body.booking;
    expect(gdetail.cancellation).toMatchObject({ reason: "structure", structureReason: { code: "other", details: "Campo allagato" } });
    expect(gdetail.conflicts[0]).toMatchObject({ reasonCode: "other", details: "Campo allagato" });
  });

  it("legacy suspended conflict (rows created before S3b): the player declines, the cancelled booking still carries the structure's reason", async () => {
    const { p, s1, f1 } = await scenario({ auto: true });
    const start = slot(22);
    await as(p.id).post("/api/searches").send(searchBody(start));
    const c1 = (await checkFor(f1.id, start))!;
    expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c1.id}/answer`).send({ answer: "yes" })).status).toBe(200);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f1.id));
    await legacyReportConflict({ bookingId: b!.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s1.gestoreId) });
    const open = (await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking;
    expect(open.conflict).toMatchObject({ status: expect.stringMatching(/open|replacement_offered/), reasonCode: "other", details: "Campo allagato" });
    expect(open.cancellation).toBeNull();
    expect((await as(p.id).post(`/api/bookings/${b!.id}/alternatives/decline`).send({})).status).toBe(200);
    const closed = (await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking;
    expect(closed.status).toBe("CANCELLED");
    expect(closed.cancellation).toEqual({ by: "player", reason: "conflict", structureReason: { code: "other", details: "Campo allagato", fromClosure: false } });
  });

  it("booking notes: gestore adds (201-less 200, validated, idempotent) and removes; player and gestore views list the active ones; foreign gestore 403; no cancellation", async () => {
    const { p, s1, s2, f1 } = await scenario({ auto: true });
    const start = slot(23);
    await as(p.id).post("/api/searches").send(searchBody(start));
    const c1 = (await checkFor(f1.id, start))!;
    expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c1.id}/answer`).send({ answer: "yes" })).status).toBe(200);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f1.id));
    const url = `/api/gestore/bookings/${b!.id}/notes`;
    expect((await as(s2.gestoreId).post(url).send({ text: "Le docce non funzionano" })).status).toBe(403);
    expect((await as(p.id).post(url).send({ text: "Le docce non funzionano" })).status).toBe(403);
    for (const text of ["", "ab", "x".repeat(301)]) expect((await as(s1.gestoreId).post(url).send({ text })).status).toBe(400);

    const ok = await as(s1.gestoreId).post(url).set("idempotency-key", "note-1").send({ text: "  Le docce non funzionano " });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "applied", noteId: expect.any(String) });
    const again = await as(s1.gestoreId).post(url).set("idempotency-key", "note-1").send({ text: "Le docce non funzionano" });
    expect(again.body.status).toBe("duplicate");

    const gdetail = (await as(s1.gestoreId).get(`/api/gestore/bookings/${b!.id}`)).body.booking;
    expect(gdetail.status).toBe("BOOKED");
    expect(gdetail.notes).toEqual([{ id: ok.body.noteId, text: "Le docce non funzionano", createdAt: expect.any(String) }]);
    expect((await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking.notes).toEqual(gdetail.notes);
    const list = (await as(p.id).get("/api/bookings")).body.bookings.find((x: { id: string }) => x.id === b!.id);
    expect(list.notes).toHaveLength(1);

    expect((await as(s2.gestoreId).delete(`${url}/${ok.body.noteId}`)).status).toBe(403);
    expect((await as(s1.gestoreId).delete(`${url}/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
    expect((await as(s1.gestoreId).delete(`${url}/${ok.body.noteId}`)).status).toBe(200);
    expect((await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking.notes).toEqual([]);
    expect((await as(s1.gestoreId).get(`/api/gestore/bookings/${b!.id}`)).body.booking.notes).toEqual([]);
  });

  it("player cancellation: owner only, idempotent, calendar freed, gestore told; 409 already_started and not_active; no 24h window", async () => {
    const { p, s1, f1, f2 } = await scenario({ auto: true });
    const start = slot(24);
    await as(p.id).post("/api/searches").send(searchBody(start));
    const c1 = (await checkFor(f1.id, start))!;
    expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c1.id}/answer`).send({ answer: "yes" })).status).toBe(200);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f1.id));
    const url = `/api/bookings/${b!.id}/cancel`;
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.bookingId, b!.id));
    const w = newWorld();
    const other = await w.player();
    const foreign = await as(other.id).post(url).send({});
    expect(foreign.status).toBe(403);
    expect(foreign.body).toEqual({ error: "forbidden" });
    expect((await as(s1.gestoreId).post(url).send({})).status).toBe(403);
    expect((await as(p.id).post(`/api/bookings/00000000-0000-4000-8000-000000000000/cancel`).send({})).status).toBe(404);

    // a 10 minuti dall'inizio si può ancora annullare (nessuna finestra)
    const soon = new Date(Date.now() + 10 * 60_000);
    await db.update(schema.bookings).set({ startAt: soon, endAt: new Date(soon.getTime() + 5400_000) }).where(eq(schema.bookings.id, b!.id));
    const ok = await as(p.id).post(url).set("idempotency-key", "cancel-1").send({});
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ status: "cancelled" });
    expect((await as(p.id).post(url).set("idempotency-key", "cancel-1").send({})).body).toEqual({ status: "duplicate" });
    const view = (await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking;
    expect(view).toMatchObject({ status: "CANCELLED", cancellation: { by: "player", reason: "player", structureReason: null } });
    expect((await as(s1.gestoreId).get(`/api/gestore/bookings/${b!.id}`)).body.booking.cancellation).toMatchObject({ by: "player", reason: "player" });
    const rows = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.kind, "gestore.booking_cancelled"));
    expect(rows.filter((r) => r.bookingId === b!.id)).toHaveLength(1);

    // già annullata da altro (non dal giocatore): 409 not_active; partita iniziata: 409 already_started
    await db.update(schema.bookings).set({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "conflict" }).where(eq(schema.bookings.id, b!.id));
    const na = await as(p.id).post(url).send({});
    expect(na.status).toBe(409);
    expect(na.body).toEqual({ error: "not_active" });
    const past = new Date(Date.now() - 600_000);
    await db.update(schema.bookings).set({ status: "BOOKED", cancelledBy: null, cancelReason: null, cancelledAt: null, startAt: past, endAt: new Date(past.getTime() + 5400_000) }).where(eq(schema.bookings.id, b!.id));
    const st = await as(p.id).post(url).send({});
    expect(st.status).toBe(409);
    expect(st.body).toEqual({ error: "already_started" });
    void f2;
  });

  it("player cancellation from a reported conflict: closed by the player, not «after the conflict» (cancelledAfterConflict false), conflict declined", async () => {
    const { p, s1, f1 } = await scenario({ auto: true });
    const start = slot(25);
    await as(p.id).post("/api/searches").send(searchBody(start));
    const c1 = (await checkFor(f1.id, start))!;
    expect((await as(s1.gestoreId).post(`/api/gestore/checks/${c1.id}/answer`).send({ answer: "yes" })).status).toBe(200);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f1.id));
    await legacyReportConflict({ bookingId: b!.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s1.gestoreId) });
    expect((await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking.status).toBe("CONFLICT_REPORTED");
    expect((await as(p.id).post(`/api/bookings/${b!.id}/cancel`).send({})).body).toEqual({ status: "cancelled" });
    const view = (await as(p.id).get(`/api/bookings/${b!.id}`)).body.booking;
    expect(view).toMatchObject({ status: "CANCELLED", cancelledAfterConflict: false, conflict: { status: "declined" } });
    expect(view.cancellation).toEqual({ by: "player", reason: "player", structureReason: null });
  });

  it("calendar, external events, delegations preview, channels, call windows and service state", async () => {
    const w = newWorld();
    const s = await w.structure();
    const f = await w.field(s.id);
    const g = s.gestoreId;
    const day = slot(30);
    const dayStr = day.toISOString().slice(0, 10);

    const cal = await as(g).get(`/api/gestore/calendar?fieldId=${f.id}&from=${dayStr}&to=${dayStr}`);
    expect(cal.status).toBe(200);
    expect(cal.body.slots.length).toBeGreaterThan(0);
    expect(cal.body.slots[0]).toMatchObject({ state: "UNKNOWN", symbol: "…" });

    const from = cal.body.slots[0].startAt as string;
    const to = cal.body.slots[0].endAt as string;
    const ev = await as(g).post("/api/gestore/external-events").send({ fieldId: f.id, from, to, note: "Stefano" });
    expect(ev.status).toBe(201);
    const cal2 = await as(g).get(`/api/gestore/calendar?fieldId=${f.id}&from=${dayStr}&to=${dayStr}`);
    expect(cal2.body.slots[0].state).toBe("EXTERNAL_BUSY");
    expect((await as(g).delete(`/api/gestore/external-events/${ev.body.eventId}`)).status).toBe(200);
    expect((await as(g).get(`/api/gestore/calendar?fieldId=${f.id}&from=${dayStr}&to=${dayStr}`)).body.slots[0].state).toBe("UNKNOWN");

    const prev = await as(g).post("/api/gestore/delegations/preview").send({ kind: "single", fieldId: f.id, startAt: from });
    expect(prev.status).toBe(200);
    expect(prev.body).toMatchObject({ included: 3, excluded: 0, includedMinutes: 90 });
    const del = await as(g).post("/api/gestore/delegations").send({ kind: "single", fieldId: f.id, startAt: from });
    expect(del.status).toBe(201);
    expect((await as(g).get(`/api/gestore/calendar?fieldId=${f.id}&from=${dayStr}&to=${dayStr}`)).body.slots[0].state).toBe("VERIFIED_FREE");
    // «Riprendi controllo» non esiste piu': 409 e niente cambia; l'elenco delle deleghe e' vuoto
    expect(del.body).toMatchObject({ status: "applied", cancelledBookingIds: [] });
    // l'id dell'apertura non e' una delega; una delega storica della struttura risponde 409 e resta com'e'
    const rev = await as(g).post(`/api/gestore/delegations/${del.body.delegationId}/revoke`);
    expect([rev.status, rev.body.error]).toEqual([404, "not_found"]);
    const [legacy] = await db.insert(schema.delegations).values({ structureId: s.id, kind: "single", status: "revoked", rule: {} }).returning();
    const rev2 = await as(g).post(`/api/gestore/delegations/${legacy!.id}/revoke`);
    expect([rev2.status, rev2.body.error]).toEqual([409, "not_supported"]);
    expect((await as(g).get("/api/gestore/delegations")).body).toEqual({ delegations: [] });
    expect((await as(g).get(`/api/gestore/calendar?fieldId=${f.id}&from=${dayStr}&to=${dayStr}`)).body.slots[0].state).toBe("VERIFIED_FREE");

    // canali e fasce (UC34)
    const ch = await as(g).get("/api/gestore/channels");
    expect(ch.body).toMatchObject({ primary: "phone", phone: { verified: true, isPrimary: true } });
    const win = { windows: [1, 2, 3, 4, 5].map((d) => ({ dayOfWeek: d, startMinute: 540, endMinute: 1260 })), exceptions: [{ date: "2037-08-15", startMinute: 600, endMinute: 720, enabled: true }] };
    const cw = await as(g).put("/api/gestore/call-windows").send(win);
    expect(cw.status).toBe(200);
    expect(cw.body.windows).toHaveLength(5);
    expect((await as(g).put("/api/gestore/call-windows").send({ windows: [{ dayOfWeek: 1, startMinute: 600, endMinute: 600 }], exceptions: [] })).status).toBe(422);
    expect((await as(g).put("/api/gestore/call-windows").send({ windows: [{ dayOfWeek: 1, startMinute: 540, endMinute: 720 }, { dayOfWeek: 1, startMinute: 700, endMinute: 800 }], exceptions: [] })).status).toBe(422);
    expect((await as(g).put("/api/gestore/channels").send({ primary: "telegram" })).status).toBe(409); // non collegato

    // struttura e campi
    const st = await as(g).put("/api/gestore/structure").send({ street: "Via Prova", streetNumber: "1", city: "Roma", postalCode: "00100", lat: 41.9, lng: 12.5 });
    expect(st.status).toBe(200);
    const nf = await as(g).post("/api/gestore/fields").send({ name: "Campo nuovo", footballType: 7, environment: "indoor", price90Cents: 9500 });
    expect(nf.status).toBe(201);
    expect((await as(g).put(`/api/gestore/fields/${nf.body.field.id}`).send({ price90Cents: 10000 })).body.field.price90Cents).toBe(10000);
    expect((await as(g).post("/api/gestore/fields").send({ name: "Campo nuovo", footballType: 7, environment: "indoor", price90Cents: 9500 })).status).toBe(409);
    expect((await as(g).post("/api/gestore/fields").send({ name: "Campo 13", footballType: 13, environment: "indoor", price90Cents: 1 })).status).toBe(400);
    // calcetto a 8: creazione e modifica ok, il 10 no
    const f8 = await as(g).post("/api/gestore/fields").send({ name: "Campo a 8", footballType: 8, environment: "outdoor", price90Cents: 9000 });
    expect(f8.status).toBe(201);
    expect(f8.body.field.footballType).toBe(8);
    expect((await as(g).put(`/api/gestore/fields/${nf.body.field.id}`).send({ footballType: 8 })).body.field.footballType).toBe(8);
    expect((await as(g).post("/api/gestore/fields").send({ name: "Campo a 10", footballType: 10, environment: "indoor", price90Cents: 1 })).status).toBe(400);

    // nessun contatore consumi per il gestore (D19)
    expect((await as(g).get("/api/gestore/usage")).status).toBe(404);
    expect((await as(g).get("/api/gestore/consumption")).status).toBe(404);

    // stato del servizio: il gestore lo legge, lo cambia solo l'admin
    expect((await as(g).get("/api/gestore/service-state")).body.serviceState).toBe("setup");
    expect((await as(g).get("/api/gestore/service-state")).body.trialDays).toBe(domainConfig.gestoreTrialDays);
  });

  it("gestore registration: structure + session + phone OTP (docs/03 §1)", async () => {
    const agent = request.agent(app);
    const email = `g${Date.now().toString(36)}@test.local`;
    const reg = await agent.post("/api/gestore/register").send({
      name: "Referente Prova",
      email,
      password: "password-di-prova",
      terms: true,
      phone: "+393205550101",
      structure: { name: `Struttura ${Date.now().toString(36)}`, street: "Via Roma", streetNumber: "10", postalCode: "00100", city: "Roma", province: "RM", lat: 41.9, lng: 12.5 },
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe("gestore");
    expect(reg.body.structures).toHaveLength(1);
    expect(reg.body.structures[0]).toMatchObject({ status: "draft", serviceState: "setup" });
    expect((await agent.get("/api/gestore/structure")).status).toBe(200);
    expect((await request(app).post("/api/gestore/register").send({ name: "x", email, password: "password-di-prova", terms: true, phone: "+393205550101", structure: { name: "Altra", street: "Via", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5 } })).status).toBe(409);
  });

  it("gestore registration e modifica struttura: l'indirizzo vuole le coordinate (dentro l'Italia) e le salva", async () => {
    const tag = Date.now().toString(36);
    const addr = { street: "Via Roma", postalCode: "10121", city: "Torino", province: "TO" };
    const reg = (structure: object, email: string) => request(app).post("/api/gestore/register").send({ email, password: "password-di-prova", terms: true, structure });
    expect((await reg({ name: `NoCoord ${tag}`, ...addr }, `a${tag}@test.local`)).status).toBe(400);
    expect((await reg({ name: `Fuori ${tag}`, ...addr, lat: 48.85, lng: 2.35 }, `b${tag}@test.local`)).status).toBe(400);
    const ok = await reg({ name: `Coord ${tag}`, ...addr, lat: 45.0677, lng: 7.6824 }, `c${tag}@test.local`);
    expect(ok.status).toBe(201);
    const sid = ok.body.structures[0].id as string;
    const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, sid));
    expect(row).toMatchObject({ lat: 45.0677, lng: 7.6824, coordinatesVerified: false, province: "TO" });
    // senza provincia: il database la lascia vuota
    const noProv = await reg({ name: `NoProv ${tag}`, street: "Via Test", postalCode: "07026", city: "Olbia", lat: 40.92, lng: 9.5 }, `d${tag}@test.local`);
    expect(noProv.status).toBe(201);
    const [np] = await db.select().from(schema.structures).where(eq(schema.structures.id, noProv.body.structures[0].id));
    expect(np!.province).toBeNull();

    const g = ok.body.user.id as string;
    const newAddr = { street: "Via Garibaldi", streetNumber: "4", postalCode: "10122", city: "Torino", province: "TO" };
    expect((await as(g).put("/api/gestore/structure").send(newAddr)).status).toBe(400);
    expect((await as(g).put("/api/gestore/structure").send({ ...newAddr, lat: 0, lng: 0 })).status).toBe(400);
    const upd = await as(g).put("/api/gestore/structure").send({ ...newAddr, lat: 45.07, lng: 7.68 });
    expect(upd.status).toBe(200);
    expect(upd.body.structure).toMatchObject({ street: "Via Garibaldi", lat: 45.07, lng: 7.68, coordinatesVerified: false });
    // un cambio senza indirizzo non chiede coordinate
    expect((await as(g).put("/api/gestore/structure").send({ openingTime: "08:00" })).status).toBe(200);
    // Trello #122: la chiusura dev'essere dopo l'apertura, salvo "00:00" (mezzanotte di fine giornata)
    const put = (b: object) => as(g).put("/api/gestore/structure").send(b);
    expect((await put({ openingTime: "14:00", closingTime: "23:00" })).status).toBe(200);
    for (const bad of [{ closingTime: "01:00" }, { closingTime: "14:00" }, { openingTime: "23:30" }, { openingTime: "10:00", closingTime: "09:30" }]) {
      const r = await put(bad);
      expect([r.status, r.body.error]).toEqual([400, "closing_not_after_opening"]);
    }
    expect((await put({ closingTime: "00:00" })).status).toBe(200);
    expect((await put({ openingTime: "00:00" })).status).toBe(200); // 24 ore
    expect((await put({ openingTime: "16:00", closingTime: "23:30" })).status).toBe(200);
    // una riga gia' salvata con orari non validi non blocca un PUT che non li tocca
    await db.update(schema.structures).set({ openingTime: "20:00", closingTime: "10:00" }).where(eq(schema.structures.managerUserId, g));
    expect((await put({ entranceNotes: "Citofono" })).status).toBe(200);
    expect((await put({ closingTime: "11:00" })).status).toBe(400);
  });

  it("gestore registration: senza telefono né username riesce; il nome dato finisce in users.name e contactName", async () => {
    const tag = Date.now().toString(36);
    const struttura = (n: string) => ({ name: `${n} ${tag}`, street: "Via Roma", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5 });
    const senza = await request(app).post("/api/gestore/register").send({ email: `s${tag}@test.local`, password: "password-di-prova", terms: true, structure: struttura("Senza") });
    expect(senza.status).toBe(201);
    expect(senza.body.user.name).toBe("");
    const con = await request(app).post("/api/gestore/register").send({ name: " Mario ", email: `c${tag}@test.local`, password: "password-di-prova", terms: true, structure: struttura("Con") });
    expect(con.status).toBe(201);
    expect(con.body.user.name).toBe("Mario");
    const [sRow] = await db.select().from(schema.structures).where(eq(schema.structures.id, con.body.structures[0].id));
    expect(sRow!.contactName).toBe("Mario");
    const [nRow] = await db.select().from(schema.structures).where(eq(schema.structures.id, senza.body.structures[0].id));
    expect(nRow!.contactName).toBeNull();
  });
});

describe("production surface", () => {
  it("there are no demo routes and the dev header grants nothing", async () => {
    const { p } = await scenario();
    for (const path of ["/api/demo/state", "/api/demo/reset", "/api/demo/switch", "/identity/cie/start"]) {
      expect((await as(p.id).post(path).send({ role: "gestore" })).status).toBe(404);
    }
    expect((await request(app).get("/api/me").set("X-Dev-User-Id", p.id)).status).toBe(401);
    expect((await as(p.id).get("/api/me")).status).toBe(200);
    const config = (await request(app).get("/api/config")).body;
    expect(Object.keys(config.features).sort()).toEqual(["moveRequests", "providers"]);
    // lo stato dell'abbonamento non si cambia piu' dal lato gestore
    expect((await as(p.id).put("/api/gestore/service-state").send({ serviceState: "active" })).status).toBeGreaterThanOrEqual(400);
  });

  it("the gestore's yes books automatically: no notice call, the reply to the yes carries the confirmation", async () => {
    const { p, s1, f1 } = await scenario({ auto: true });
    const start = slot(40);
    const created = await as(p.id).post("/api/searches").send(searchBody(start));
    expect(created.status).toBe(201);

    const pending = (await checkFor(f1.id, start))!;
    expect(pending).toBeTruthy();
    const ans = await as(s1.gestoreId).post(`/api/gestore/checks/${pending.id}/answer`).send({ answer: "yes" });
    expect(ans.status).toBe(200);
    const b = await bookingOfSearch(created.body.search.id);
    expect(b?.status).toBe("BOOKED");

    // nothing is sent to the gestore: the reply to the yes IS the notice
    const rows = (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.bookingId, b!.id))).filter((r) => r.kind === "booking.notice");
    expect(rows).toHaveLength(0);
    expect(ans.body.booked).toMatchObject({ bookingId: b!.id, title: "Prenotazione effettuata" });
    expect(ans.body.booked.text).toContain(`#${b!.code}`);
    expect(ans.body.booked.text).toContain("Se è tutto corretto non devi fare nulla.");
    void dispatchOnce;
  });

  it("a manual booking (the player accepts after the gestore's yes) still sends the notice call through the provider", async () => {
    const { p, s2, f2 } = await scenario({ auto: false });
    const start = slot(41);
    const created = await as(p.id).post("/api/searches").send(searchBody(start));
    const sid = created.body.search.id as string;
    const pending = (await checkFor(f2.id, start))!;
    const ans = await as(s2.gestoreId).post(`/api/gestore/checks/${pending.id}/answer`).send({ answer: "yes" });
    expect(ans.status).toBe(200);
    expect(ans.body.booked).toBeUndefined();
    const search = (await as(p.id).get(`/api/searches/${sid}`)).body.search;
    const opt = search.options.find((o: { structureId: string }) => o.structureId === s2.id);
    const acc = await as(p.id).post(`/api/searches/${sid}/options/${opt.optionId}/accept`);
    expect(acc.body).toMatchObject({ status: "booked" });
    const b = await bookingOfSearch(sid);

    const [row] = (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.bookingId, b!.id))).filter((r) => r.kind === "booking.notice");
    expect(row).toBeTruthy();
    expect(row!.structureId).toBe(s2.id);
    // the notice waits PHONE_NOTICE_MIN_DELAY_MS after creation: simulate it being due
    await processRow({ ...row!, attempts: 1, createdAt: new Date(Date.now() - 10 * 60_000) });
    const [after] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, row!.id));
    expect(after!.status).toBe("sent");
  });
});
