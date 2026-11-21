import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, optionState, outbox, resetConfig, schema, search, slot } from "./helpers";
import { acceptOption, cancelBookingByPlayer, reportConflict } from "../../src/domain";
import { legacyReportConflict } from "./legacy-conflict";
import { PHONE_NOTICE_MIN_DELAY_MS, processRow } from "../../src/channels/dispatcher";
import { ensureOperationFor } from "../../src/channels/call-ops";
import { prepareAssistantVariables } from "../../src/channels/voice-variables";
import { sent } from "../fakes/providers";
import { bus, type RealtimeEvent } from "../../src/domain/ports";

describe.skipIf(!hasDb)("annullamento del giocatore (Trello #79 S3)", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => resetConfig());
  afterAll(async () => {
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const playerActor = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
  const cancel = (userId: string, bookingId: string, key?: string) => cancelBookingByPlayer({ bookingId, userId, actor: playerActor(userId), idempotencyKey: key });

  async function booked(opts: { deliver?: boolean } = {}) {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    // una seconda struttura nella ricerca: senza alternative un conflitto si chiude da solo
    const s2 = await w.structure();
    const f2 = await w.field(s2.id);
    const start = slot(5, 20);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    // the gestore has already been told about the booking (the usual case); `deliver: false` leaves the notice undelivered
    if (opts.deliver !== false) await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(and(eq(schema.notificationsOutbox.kind, "booking.notice"), eq(schema.notificationsOutbox.bookingId, b!.id)));
    return { w, s, f, s2, f2, p, b: b!, start, sr };
  }

  it("da BOOKED: CANCELLED con audit, slot libero, avviso al gestore e eventi", async () => {
    const { s, f, p, b } = await booked();
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    const r = await cancel(p.id, b.id, `c-${randomUUID()}`);
    off();
    expect(r).toEqual({ status: "cancelled" });
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(after).toMatchObject({ status: "CANCELLED", cancelledBy: "player", cancelReason: "player" });
    expect(after!.cancelledAt).toBeInstanceOf(Date);
    expect(await auditOf(b.id, "booking.cancelled.by_player")).toHaveLength(1);
    const notes = await outbox({ kind: "gestore.booking_cancelled", structureId: s.id });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.bookingId).toBe(b.id);
    expect(notes[0]!.payload).toMatchObject({ bookingId: b.id, code: b.code, structureName: s.name, fieldName: expect.any(String), playerName: p.name });
    expect(notes[0]!.payload).toHaveProperty("startAt");
    expect(notes[0]!.payload).toHaveProperty("endAt");
    expect(events).toContainEqual({ type: "calendar.updated", structureId: s.id, fieldId: f.id });
    expect(events).toContainEqual({ type: "booking.updated", bookingId: b.id, structureId: s.id, userId: p.id });
  });

  it("idempotenza: stessa chiave o secondo tocco = duplicate, un solo avviso", async () => {
    const { s, p, b } = await booked();
    const key = `c-${randomUUID()}`;
    expect(await cancel(p.id, b.id, key)).toEqual({ status: "cancelled" });
    expect(await cancel(p.id, b.id, key)).toEqual({ status: "duplicate" });
    expect(await cancel(p.id, b.id, `c-${randomUUID()}`)).toEqual({ status: "duplicate" });
    expect(await outbox({ kind: "gestore.booking_cancelled", structureId: s.id })).toHaveLength(1);
  });

  it("rifiuti: not_found, forbidden (non è sua), already_started; il rifiuto non brucia la chiave", async () => {
    const { w, p, b } = await booked();
    const other = await w.player();
    expect(await cancel(p.id, randomUUID())).toEqual({ status: "not_found" });
    expect(await cancel(other.id, b.id)).toEqual({ status: "forbidden" });

    const key = `c-${randomUUID()}`;
    const past = new Date(Date.now() - 600_000);
    const real = { startAt: b.startAt, endAt: b.endAt };
    await db.update(schema.bookings).set({ startAt: past, endAt: new Date(past.getTime() + 5400_000) }).where(eq(schema.bookings.id, b.id));
    expect(await cancel(p.id, b.id, key)).toEqual({ status: "already_started" });
    // sistemata la partita nel futuro, lo stesso tentativo con la stessa chiave non è un falso duplicate
    await db.update(schema.bookings).set(real).where(eq(schema.bookings.id, b.id));
    expect(await cancel(p.id, b.id, key)).toEqual({ status: "cancelled" });
  });

  it("senza finestra di cancellazione: a pochi minuti dall'inizio si può ancora annullare", async () => {
    const { p, b } = await booked();
    const soon = new Date(Date.now() + 10 * 60_000);
    await db.update(schema.bookings).set({ startAt: soon, endAt: new Date(soon.getTime() + 5400_000) }).where(eq(schema.bookings.id, b.id));
    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
  });

  it("già annullata dalla struttura con una segnalazione (S3b): not_active, nessun avviso al gestore", async () => {
    const { s, p, b } = await booked();
    expect((await reportConflict({ bookingId: b.id, reason: "closure", actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
    expect(await cancel(p.id, b.id)).toEqual({ status: "not_active" });
    expect(await outbox({ kind: "gestore.booking_cancelled", structureId: s.id })).toHaveLength(0);
  });

  it("prenotazione già annullata dal gestore o dal conflitto: not_active", async () => {
    const { p, b } = await booked();
    await db.update(schema.bookings).set({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "conflict" }).where(eq(schema.bookings.id, b.id));
    expect(await cancel(p.id, b.id)).toEqual({ status: "not_active" });
  });

  it("da CONFLICT_REPORTED: chiude anche il conflitto (declined) e l'operazione di conflitto", async () => {
    const { s, p, b } = await booked();
    expect((await legacyReportConflict({ bookingId: b.id, reason: "closure", actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
    const [mid] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(mid!.status).toBe("CONFLICT_REPORTED");

    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(after).toMatchObject({ status: "CANCELLED", cancelledBy: "player", cancelReason: "player" });
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b.id));
    expect(cf!.status).toBe("declined");
    expect(cf!.resolvedAt).toBeInstanceOf(Date);
    const [op] = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, b.id)));
    expect(op!.outcome).toBe("not_completed");
    // come un rifiuto: il gestore non viene avvisato
    expect(await outbox({ kind: "gestore.booking_cancelled", structureId: s.id })).toHaveLength(0);
  });

  it("da CONFLICT_REPORTED lo slot non si riapre: le opzioni `lost` di altre ricerche restano `lost`", async () => {
    const { w, s, f, p, b } = await booked();
    const pb = await w.player({ order: [f.id] });
    const sb = await search(pb.id, b.startAt);
    await db.update(schema.searchOptions).set({ state: "lost" }).where(and(eq(schema.searchOptions.searchId, sb.id), eq(schema.searchOptions.fieldId, f.id)));
    expect((await legacyReportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    expect((await optionState(sb.id, f.id))?.state).toBe("lost");
  });

  it("le opzioni `lost` di un'altra ricerca si riaprono e si rivalutano: lo slot delegato torna prenotabile", async () => {
    const w = world();
    const s0 = await w.structure();
    const first = await w.field(s0.id); // prima scelta mai verificata: le ricerche restano vive
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(9, 20);
    await delegate(s, f.id, start);
    const pa = await w.player({ order: [first.id, f.id] });
    const pb = await w.player({ order: [first.id, f.id] });
    const sa = await search(pa.id, start);
    const sb = await search(pb.id, start);
    const oa = await optionState(sa.id, f.id);
    expect((await acceptOption(sa.id, oa!.id, { userId: pa.id })).status).toBe("booked");
    expect((await optionState(sb.id, f.id))?.state).toBe("lost");
    const b = await bookingOfSearch(sa.id);

    expect(await cancel(pa.id, b!.id)).toEqual({ status: "cancelled" });
    // riaperta e rivalutata: lo slot è di nuovo libero (delega), quindi disponibile per chi era stato battuto
    expect((await optionState(sb.id, f.id))?.state).toBe("available");
    const ob = await optionState(sb.id, f.id);
    expect((await acceptOption(sb.id, ob!.id, { userId: pb.id })).status).toBe("booked");
  });

  it("riga di produzione: il gestore con il telefono come canale principale riceve la chiamata informativa, fatturata sul booking_commit", async () => {
    const { s, p, b } = await booked();
    // chiamabile a qualsiasi ora
    await db.insert(schema.callWindows).values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: s.id, dayOfWeek: d, startMinute: 0, endMinute: 1440 })));
    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    const [row] = await outbox({ kind: "gestore.booking_cancelled", structureId: s.id });
    const [commit] = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "booking_commit"), eq(schema.operations.bookingId, b.id)));
    // la riga reale: struttura + prenotazione, nessun utente; l'operazione è il booking_commit
    expect(row).toMatchObject({ userId: null, structureId: s.id, bookingId: b.id, channel: null });
    expect((row!.payload as { operationId?: string }).operationId).toBe(commit!.id);

    // troppo presto: rinviata, non composta
    const before = sent.calls.length;
    await processRow({ ...row!, attempts: 1 });
    expect(sent.calls.length).toBe(before);
    const [young] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, row!.id));
    expect(young!.status).toBe("pending");
    expect(young!.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(row!.createdAt.getTime() + PHONE_NOTICE_MIN_DELAY_MS);

    // passato il ritardo: chiamata con call_mode booking_cancelled, variabili preparate e operazione sul booking_commit
    const aged = { ...row!, createdAt: new Date(Date.now() - 10 * 60_000), attempts: 1 };
    await processRow(aged);
    expect(sent.calls.length).toBe(before + 1);
    const call = sent.calls[sent.calls.length - 1]!;
    expect(call.clientState).toEqual({ outboxId: row!.id, kind: "gestore.booking_cancelled" });
    const vars = await prepareAssistantVariables(call.callControlId, row!.id);
    expect(vars).toMatchObject({ call_mode: "booking_cancelled", structure_name: s.name, player_name: p.name });
    expect(vars.call_token).toBeTruthy();
    expect(await ensureOperationFor({ outboxId: row!.id, channel: "voice", actorRole: "system" })).toEqual({ operationId: commit!.id, type: "booking_commit" });
  });

  it("la chiamata informativa resta dentro le fasce di chiamata: fuori fascia è rinviata all'apertura, senza fasce abilitate è ritirata", async () => {
    const { s, p, b } = await booked();
    // nessuna fascia abilitata: la struttura non è mai chiamabile
    await db.insert(schema.callWindows).values({ structureId: s.id, dayOfWeek: 1, startMinute: 0, endMinute: 1440, enabled: false });
    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    const [row] = await outbox({ kind: "gestore.booking_cancelled", structureId: s.id });
    const before = sent.calls.length;
    await processRow({ ...row!, createdAt: new Date(Date.now() - 10 * 60_000), attempts: 1 });
    expect(sent.calls.length).toBe(before);
    const [after] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, row!.id));
    expect(after).toMatchObject({ status: "failed", lastError: "no_window" });
    expect((await auditOf(b.id, "booking.cancelled.call.escalated")).length).toBe(1);
  });

  it("la chiamata informativa non parte dopo l'inizio della partita: riga ritirata e auditata; nessuna richiamata oltre l'orario", async () => {
    const { s, p, b } = await booked();
    await db.insert(schema.callWindows).values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: s.id, dayOfWeek: d, startMinute: 0, endMinute: 1440 })));
    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    const [row] = await outbox({ kind: "gestore.booking_cancelled", structureId: s.id });
    const past = new Date(Date.now() - 3600_000).toISOString();
    const before = sent.calls.length;
    await processRow({ ...row!, createdAt: new Date(Date.now() - 10 * 60_000), attempts: 1, payload: { ...(row!.payload as object), startAt: past } });
    expect(sent.calls.length).toBe(before);
    const [after] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, row!.id));
    expect(after).toMatchObject({ status: "failed", lastError: "expired_after_start" });
    expect((await auditOf(b.id, "booking.cancelled.call.expired")).length).toBe(1);

    // a no-answer whose next call would fall after the start: no retry row
    const soon = new Date(Date.now() + 60_000).toISOString();
    const [r2] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "gestore.booking_cancelled", structureId: s.id, bookingId: b.id, channel: "phone", payload: { bookingId: b.id, startAt: soon, phoneAttempt: 1 } })
      .returning();
    const { domainCommands } = await import("../../src/domain/commands");
    await domainCommands.recordCallOutcome({ outboxId: r2!.id, outcome: "no_answer" });
    expect((await outbox({ kind: "gestore.booking_cancelled", bookingId: b.id })).length).toBe(3 - 1); // original + r2, no retry
    expect((await auditOf(b.id, "booking.cancelled.call.expired")).length).toBe(2);
  });

  it("alla cancellazione le notifiche «nuova prenotazione» non ancora consegnate vengono ritirate", async () => {
    const { s, p, b } = await booked({ deliver: false });
    const pending = await outbox({ kind: "booking.notice", bookingId: b.id });
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every((r) => r.status === "pending")).toBe(true);
    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    const after = await outbox({ kind: "booking.notice", bookingId: b.id });
    expect(after.every((r) => r.status === "failed" && r.lastError?.startsWith("cancelled:"))).toBe(true);
    // the gestore never heard of the booking: no «annullata» message either
    expect(await outbox({ kind: "gestore.booking_cancelled", structureId: s.id })).toHaveLength(0);
    expect((await auditOf(b.id, "booking.cancelled.by_player")).length).toBe(1);
  });

  it("le altre ricerche dello stesso giocatore non riaprono l'opzione dello slot appena annullato", async () => {
    const w = world();
    const s0 = await w.structure();
    const first = await w.field(s0.id);
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(11, 20);
    await delegate(s, f.id, start);
    const pa = await w.player({ order: [first.id, f.id] });
    const sa = await search(pa.id, start);
    const oa = await optionState(sa.id, f.id);
    expect((await acceptOption(sa.id, oa!.id, { userId: pa.id })).status).toBe("booked");
    const b = await bookingOfSearch(sa.id);
    // una seconda ricerca dello stesso giocatore sullo stesso slot (la prima è conclusa): l'opzione è `lost`
    const sa2 = await search(pa.id, start);
    await db.update(schema.searchOptions).set({ state: "lost" }).where(and(eq(schema.searchOptions.searchId, sa2.id), eq(schema.searchOptions.fieldId, f.id)));
    expect(await cancel(pa.id, b!.id)).toEqual({ status: "cancelled" });
    expect((await optionState(sa2.id, f.id))?.state).toBe("lost");
  });
});
