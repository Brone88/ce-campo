/**
 * Trello #79/#80 S3b: la segnalazione del gestore (chiusura, prenotazione esterna, «altro» bloccante) annulla subito la prenotazione,
 * l'orario resta bloccato in calendario, il giocatore può cercare un altro campo alla stessa ora (una nuova ricerca).
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordExternalEvent, reportConflict } from "../../src/domain";
import { retrySearchForBooking } from "../../src/domain/retry-search";
import { World, bookingOfSearch, delegate, gestoreActor, migrateOnce, optionState, plus, resetConfig, search, slot } from "../domain/helpers";
import { as, closeDb, db } from "./helpers";
import { schema } from "../../src/db/client";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
  resetConfig();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

/** Una prenotazione automatica nella prima struttura, la seconda (e la terza, se chiesta) restano nella ricerca d'origine. */
async function scenario(day: number, extra = 1, mode?: "auto" | "manual") {
  const s1 = await w.structure();
  const f1 = await w.field(s1.id);
  const start = slot(day, 20);
  await delegate(s1, f1.id, start);
  const others: Array<{ s: Awaited<ReturnType<typeof w.structure>>; f: Awaited<ReturnType<typeof w.field>> }> = [];
  for (let i = 0; i < extra; i++) {
    const s = await w.structure();
    const f = await w.field(s.id);
    await delegate(s, f.id, start);
    others.push({ s, f });
  }
  const p = await w.player({ order: [f1.id, ...others.map((o) => o.f.id)], auto: true, radiusKm: 48 });
  // la ricerca vede solo queste strutture (il database di test condiviso ne contiene altre)
  const mine = [s1.id, ...others.map((o) => o.s.id)];
  const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
  const sr = await search(p.id, start, { ...(mode ? { mode } : {}), orderedStructureIds: mine, excludedStructureIds: everyone.filter((id) => !mine.includes(id)) });
  const b = (await bookingOfSearch(sr.id))!;
  expect(b.fieldId).toBe(f1.id);
  return { s1, f1, others, p, sr, b, start };
}
const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));

describe("segnalazione del gestore: annullamento immediato e calendario", () => {
  it("chiusura: annullata, evento `closed`, l'orario resta bloccato per gli altri e le opzioni perse non si riaprono", async () => {
    const x = await scenario(110);
    // un altro giocatore ha perso l'opzione su questo campo (battuto dalla prenotazione)
    const other = await w.player({ order: [x.f1.id], excluded: x.others.map((o) => o.f.id), auto: true, radiusKm: 48 });
    const sb = await search(other.id, x.start);
    await db.update(schema.searchOptions).set({ state: "lost" }).where(and(eq(schema.searchOptions.searchId, sb.id), eq(schema.searchOptions.fieldId, x.f1.id)));

    expect((await reportConflict({ bookingId: x.b.id, reason: "closure", details: "Campo chiuso per lavori", actor: gestoreActor(x.s1.gestoreId) })).status).toBe("applied");
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
    const evs = await eventsOf(x.f1.id);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "closed", source: "conflict_report", note: "Campo chiuso per lavori" });
    expect(evs[0]!.releasedAt).toBeNull();
    expect((await optionState(sb.id, x.f1.id))?.state).toBe("lost");
  });

  it("prenotazione esterna: annullata, evento `busy`", async () => {
    const x = await scenario(111);
    await reportConflict({ bookingId: x.b.id, reason: "already_busy", actor: gestoreActor(x.s1.gestoreId) });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelReason: "structure" });
    expect((await eventsOf(x.f1.id)).map((e) => [e.kind, e.source])).toEqual([["busy", "conflict_report"]]);
  });

  it("«altro» bloccante: annullata, evento `closed` con il motivo come nota; la nota non diventa una nota di prenotazione", async () => {
    const x = await scenario(112);
    await reportConflict({ bookingId: x.b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(x.s1.gestoreId) });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelReason: "structure" });
    const evs = await eventsOf(x.f1.id);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "closed", note: "Campo allagato", source: "conflict_report" });
    expect(await db.select().from(schema.notices).where(eq(schema.notices.bookingId, x.b.id))).toHaveLength(0);
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, x.b.id));
    expect(cf).toMatchObject({ status: "declined", reasonCode: "other", details: "Campo allagato" });
  });

  it("un evento inserito in calendario sopra la prenotazione la annulla allo stesso modo (cancelled_by del gestore che l'ha inserito)", async () => {
    const x = await scenario(113);
    const r = await recordExternalEvent({ structureId: x.s1.id, fieldId: x.f1.id, from: x.start, to: plus(x.start, 90), actor: gestoreActor(x.s1.gestoreId) });
    expect(r).toMatchObject({ status: "applied", conflictBookingIds: [x.b.id] });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
    // un evento di sistema (nessun gestore come attore) firma «system»
    const y = await scenario(114);
    await recordExternalEvent({ structureId: y.s1.id, fieldId: y.f1.id, from: y.start, to: plus(y.start, 90), actor: { userId: null, role: "system", channel: "system" } });
    expect(await bookingRow(y.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "system", cancelReason: "structure" });
  });

  it("annullata dalla struttura non è un rifiuto delle alternative: l'endpoint di rifiuto risponde 409, nessun «altro orario» legacy", async () => {
    const x = await scenario(123);
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    expect((await as(x.p.id).post(`/api/bookings/${x.b.id}/alternatives/decline`).send({})).status).toBe(409);
  });

  it("una prenotazione già finita non viene annullata da una segnalazione o da un evento; l'avviso di prenotazione ancora in coda si ritira", async () => {
    const x = await scenario(126);
    const [notice] = await db.insert(schema.notificationsOutbox).values({ kind: "booking.notice", userId: x.s1.gestoreId, structureId: x.s1.id, bookingId: x.b.id, payload: { bookingId: x.b.id } }).returning();
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    const [after] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, notice!.id));
    expect(after).toMatchObject({ status: "failed", lastError: "cancelled:booking_cancelled_by_structure" });

    const y = await scenario(127);
    await db.update(schema.bookings).set({ startAt: new Date(Date.now() - 6_000_000), endAt: new Date(Date.now() - 600_000) }).where(eq(schema.bookings.id, y.b.id));
    expect(await reportConflict({ bookingId: y.b.id, reason: "closure", actor: gestoreActor(y.s1.gestoreId) })).toMatchObject({ status: "rejected", reason: "booking_not_active" });
    const ev = await recordExternalEvent({ structureId: y.s1.id, fieldId: y.f1.id, from: new Date(Date.now() - 6_000_000), to: new Date(Date.now() - 300_000), actor: gestoreActor(y.s1.gestoreId) });
    expect(ev).toMatchObject({ status: "applied", conflictBookingIds: [] });
    expect((await bookingRow(y.b.id)).status).toBe("BOOKED");
  });

  it("una seconda segnalazione sulla stessa prenotazione è un duplicato, non un nuovo evento", async () => {
    const x = await scenario(115);
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    expect(await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) })).toMatchObject({ status: "duplicate" });
    expect(await eventsOf(x.f1.id)).toHaveLength(1);
  });
});

describe("«Cerca un altro campo» (retry-search)", () => {
  it("nessun campo da cercare: 422 no_eligible_fields, l'offerta è consumata (retryExhausted) e la vista non la offre più", async () => {
    const x = await scenario(128, 1);
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    // la ricerca d'origine aveva solo questa struttura e un'altra che poi non è più in catalogo
    const row = await bookingRow(x.b.id);
    const snap = row.snapshot as { searchSnapshot: { orderedStructures: Array<{ structureId: string }> } };
    snap.searchSnapshot.orderedStructures = [...snap.searchSnapshot.orderedStructures.filter((o) => o.structureId === x.s1.id), { structureId: randomUUID() }];
    await db.update(schema.bookings).set({ snapshot: snap }).where(eq(schema.bookings.id, x.b.id));
    expect((await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking.retrySearchAvailable).toBe(true);

    const r = await as(x.p.id).post(`/api/bookings/${x.b.id}/retry-search`).send({});
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("no_eligible_fields");
    expect((await bookingRow(x.b.id)).snapshot).toMatchObject({ retryExhausted: true });
    expect((await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking.retrySearchAvailable).toBe(false);
    expect(await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id })).toEqual({ status: "not_offered" });
  });

  it("due richieste insieme avviano una sola ricerca; l'altra è già_avviata o in_corso", async () => {
    const x = await scenario(124, 2);
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    const rs = await Promise.all([retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id }), retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id })]);
    expect(rs.filter((r) => r.status === "started")).toHaveLength(1);
    expect(rs.filter((r) => r.status === "already_started" || r.status === "in_progress")).toHaveLength(1);
    const mine = (await db.select().from(schema.searches).where(and(eq(schema.searches.userId, x.p.id), eq(schema.searches.startAt, x.b.startAt)))).filter((r) => r.id !== x.sr.id);
    expect(mine).toHaveLength(1);
    // la richiesta non si rilascia a ricerca creata
    expect((await bookingRow(x.b.id)).snapshot).toMatchObject({ retrySearchId: mine[0]!.id });
  });

  it("un'attesa più vecchia di 60 secondi è un tentativo caduto: l'offerta torna libera; una recente dà in_progress", async () => {
    const x = await scenario(125, 1);
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    const claim = async (at: Date) => db.update(schema.bookings).set({ snapshot: { ...((await bookingRow(x.b.id)).snapshot as object), retryClaimedAt: at.toISOString() } }).where(eq(schema.bookings.id, x.b.id));
    await claim(new Date());
    expect(await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id })).toEqual({ status: "in_progress" });
    await claim(new Date(Date.now() - 120_000));
    expect((await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id })).status).toBe("started");
  });

  const ordered = async (searchId: string) => [...new Set((await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, searchId))).map((o) => o.structureId))].sort();

  it("nuova ricerca: stesso orario, strutture d'origine meno quella che ha annullato, una sola volta (idempotente)", async () => {
    const x = await scenario(116, 2, "manual");
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    const r = await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id });
    if (r.status !== "started") throw new Error(JSON.stringify(r));
    expect(r.searchId).not.toBe(x.sr.id);
    expect(r.search.startAt.getTime()).toBe(x.start.getTime());
    // le strutture della ricerca d'origine (tutto il catalogo idoneo del test) meno quella che ha annullato
    const origin = await ordered(x.sr.id);
    expect(origin).toContain(x.s1.id);
    expect(await ordered(r.searchId)).toEqual(origin.filter((id) => id !== x.s1.id));
    expect(await ordered(r.searchId)).toEqual(expect.arrayContaining(x.others.map((o) => o.s.id)));
    expect(r.search.mode).toBe("manual"); // la modalità della ricerca d'origine, non il default del profilo (auto)
    expect(await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id })).toEqual({ status: "already_started", searchId: r.searchId });
    expect((await bookingRow(x.b.id)).snapshot).toMatchObject({ retrySearchId: r.searchId });
  });

  it("solo il proprietario; non offerta su una prenotazione attiva, senza altre strutture o dopo l'inizio", async () => {
    const x = await scenario(117);
    const stranger = await w.player({});
    expect(await retrySearchForBooking({ bookingId: x.b.id, userId: stranger.id })).toEqual({ status: "forbidden" });
    expect(await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id })).toEqual({ status: "not_offered" }); // ancora BOOKED
    expect(await retrySearchForBooking({ bookingId: "00000000-0000-4000-8000-000000000000", userId: x.p.id })).toEqual({ status: "not_found" });

    // ricerca su una sola struttura: niente da offrire
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(118, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true, radiusKm: 48 });
    const others = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id).filter((id) => id !== s.id);
    const b = (await bookingOfSearch((await search(p.id, start, { orderedStructureIds: [s.id], excludedStructureIds: others })).id))!;
    await reportConflict({ bookingId: b.id, reason: "closure", actor: gestoreActor(s.gestoreId) });
    expect(await retrySearchForBooking({ bookingId: b.id, userId: p.id })).toEqual({ status: "not_offered" });

    // dopo l'inizio non più
    const y = await scenario(119);
    await reportConflict({ bookingId: y.b.id, reason: "closure", actor: gestoreActor(y.s1.gestoreId) });
    await db.update(schema.bookings).set({ startAt: new Date(Date.now() - 600_000), endAt: new Date(Date.now() + 4_800_000) }).where(eq(schema.bookings.id, y.b.id));
    expect(await retrySearchForBooking({ bookingId: y.b.id, userId: y.p.id })).toEqual({ status: "booking_started" });
  });

  it("API: POST /api/bookings/:id/retry-search; la vista dice quando l'offerta c'è; solo il proprietario", async () => {
    const x = await scenario(122);
    await reportConflict({ bookingId: x.b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(x.s1.gestoreId) });
    const view = (await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking;
    expect(view).toMatchObject({ status: "CANCELLED", retrySearchAvailable: true, cancellation: { by: "gestore", reason: "structure", structureReason: { code: "other", details: "Campo allagato" } } });
    expect((await as(x.p.id).get("/api/bookings")).body.bookings.find((b: { id: string }) => b.id === x.b.id).retrySearchAvailable).toBe(true);

    const stranger = await w.player({});
    expect((await as(stranger.id).post(`/api/bookings/${x.b.id}/retry-search`).send({})).status).toBe(403);
    const ok = await as(x.p.id).post(`/api/bookings/${x.b.id}/retry-search`).send({});
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "started" });
    const again = await as(x.p.id).post(`/api/bookings/${x.b.id}/retry-search`).send({});
    expect(again.body).toEqual({ status: "already_started", searchId: ok.body.searchId });
    expect((await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking.retrySearchAvailable).toBe(false);
  });

  it("con una ricerca già attiva non parte e si può riprovare dopo (la prenotazione non resta «presa»)", async () => {
    const x = await scenario(120);
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s1.gestoreId) });
    // una ricerca attiva con una prima scelta mai verificata resta viva
    const s0 = await w.structure();
    const first = await w.field(s0.id);
    const pending = await search(x.p.id, slot(121, 20), { orderedStructureIds: [s0.id], excludedStructureIds: [] });
    expect(pending.status).not.toBe("NO_AVAILABILITY");
    const blocked = await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id });
    expect(blocked).toMatchObject({ status: "failed", error: { error: "active_search_exists" } });
    const { cancelSearch } = await import("../../src/domain");
    await cancelSearch(x.p.id, pending.id);
    expect((await retrySearchForBooking({ bookingId: x.b.id, userId: x.p.id })).status).toBe("started");
    void first;
  });
});
