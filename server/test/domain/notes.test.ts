import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, outbox, resetConfig, schema, search, slot } from "./helpers";
import { activeNotesOf, activeStructureNotices, addBookingNote, addStructureNotice, removeBookingNote, removeStructureNotice } from "../../src/domain";
import { setDomainConfig } from "../../src/domain/config";
import { bus, type RealtimeEvent } from "../../src/domain/ports";

describe.skipIf(!hasDb)("avvisi sulla prenotazione (Trello #79 S2)", () => {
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
  });

  async function booked() {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(5, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    return { w, s, f, p, b: b! };
  }

  it("crea l'avviso: prenotazione resta BOOKED, notifica al giocatore con il testo, audit e booking.updated", async () => {
    const { s, p, b } = await booked();
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    const r = await addBookingNote({ bookingId: b.id, text: "  Le docce oggi non funzionano  ", actor: gestoreActor(s.gestoreId), idempotencyKey: `n-${randomUUID()}` });
    off();
    expect(r.status).toBe("applied");
    expect(r.noteId).toBeDefined();
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(after!.status).toBe("BOOKED");
    expect(await activeNotesOf(b.id)).toMatchObject([{ id: r.noteId, text: "Le docce oggi non funzionano" }]);
    const notes = await outbox({ kind: "player.booking_note", userId: p.id });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.bookingId).toBe(b.id);
    expect(notes[0]!.payload).toMatchObject({ noteId: r.noteId, bookingId: b.id, code: b.code, text: "Le docce oggi non funzionano" });
    // fatturazione: sul booking_commit della prenotazione, nessun nuovo tipo di operazione
    const [commit] = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "booking_commit"), eq(schema.operations.bookingId, b.id)));
    expect((notes[0]!.payload as { operationId?: string | null }).operationId).toBe(commit?.id);
    const audits = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.entityId, b.id), eq(schema.eventsAudit.type, "booking.note.added")));
    expect(audits).toHaveLength(1);
    expect(events).toContainEqual({ type: "booking.updated", bookingId: b.id, structureId: s.id, userId: p.id });
  });

  it("permessi, lunghezza, stato e prenotazione passata", async () => {
    const { w, s, p, b } = await booked();
    const other = await w.structure();
    expect(await addBookingNote({ bookingId: b.id, text: "Avviso valido", actor: gestoreActor(other.gestoreId) })).toMatchObject({ status: "rejected", reason: "forbidden" });
    expect(await addBookingNote({ bookingId: b.id, text: "Avviso valido", actor: { userId: p.id, role: "player", channel: "pwa" } })).toMatchObject({ status: "rejected", reason: "forbidden" });
    expect(await addBookingNote({ bookingId: randomUUID(), text: "Avviso valido", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(await addBookingNote({ bookingId: b.id, text: " ab ", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "text_too_short" });
    expect(await addBookingNote({ bookingId: b.id, text: "x".repeat(301), actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "text_too_long" });
    expect((await addBookingNote({ bookingId: b.id, text: "x".repeat(300), actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
    expect(await outbox({ kind: "player.booking_note", userId: p.id })).toHaveLength(1);

    // prenotazione finita: niente avviso
    const past = new Date(Date.now() - 3 * 3600_000);
    await db.update(schema.bookings).set({ startAt: past, endAt: new Date(past.getTime() + 5400_000) }).where(eq(schema.bookings.id, b.id));
    expect(await addBookingNote({ bookingId: b.id, text: "Avviso tardivo", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "booking_not_active" });

    // prenotazione non BOOKED
    await db.update(schema.bookings).set({ startAt: new Date(Date.now() + 86400_000), endAt: new Date(Date.now() + 86400_000 + 5400_000), status: "CONFLICT_REPORTED" }).where(eq(schema.bookings.id, b.id));
    expect(await addBookingNote({ bookingId: b.id, text: "Avviso su conflitto", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "booking_not_active" });
  });

  it("idempotenza: la stessa chiave non crea un secondo avviso né un secondo messaggio", async () => {
    const { s, p, b } = await booked();
    const key = `n-${randomUUID()}`;
    expect((await addBookingNote({ bookingId: b.id, text: "Parcheggio chiuso", actor: gestoreActor(s.gestoreId), idempotencyKey: key })).status).toBe("applied");
    expect((await addBookingNote({ bookingId: b.id, text: "Parcheggio chiuso", actor: gestoreActor(s.gestoreId), idempotencyKey: key })).status).toBe("duplicate");
    expect(await activeNotesOf(b.id)).toHaveLength(1);
    expect(await outbox({ kind: "player.booking_note", userId: p.id })).toHaveLength(1);
  });

  it("rimozione: logica, senza notifiche, con booking.updated; permessi e doppia rimozione", async () => {
    const { w, s, p, b } = await booked();
    const r = await addBookingNote({ bookingId: b.id, text: "Spogliatoi chiusi", actor: gestoreActor(s.gestoreId) });
    await addBookingNote({ bookingId: b.id, text: "Si gioca comunque", actor: gestoreActor(s.gestoreId) });
    const outboxBefore = (await outbox({ kind: "player.booking_note", userId: p.id })).length;
    const other = await w.structure();
    expect(await removeBookingNote({ noteId: r.noteId!, actor: gestoreActor(other.gestoreId) })).toMatchObject({ status: "rejected", reason: "forbidden" });
    expect(await removeBookingNote({ noteId: randomUUID(), actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "not_found" });
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    expect((await removeBookingNote({ noteId: r.noteId!, actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
    off();
    expect(events).toContainEqual({ type: "booking.updated", bookingId: b.id, structureId: s.id, userId: p.id });
    expect((await removeBookingNote({ noteId: r.noteId!, actor: gestoreActor(s.gestoreId) })).status).toBe("duplicate");
    expect((await activeNotesOf(b.id)).map((n) => n.text)).toEqual(["Si gioca comunque"]);
    const [row] = await db.select().from(schema.notices).where(eq(schema.notices.id, r.noteId!));
    expect(row!.removedAt).not.toBeNull();
    expect(row!.removedByUserId).toBe(s.gestoreId);
    expect(await outbox({ kind: "player.booking_note", userId: p.id })).toHaveLength(outboxBefore); // nessuna notifica nuova
  });
  it("un rifiuto non brucia la chiave: sistemato lo stato, lo stesso tentativo non è un «duplicate»", async () => {
    const { s, p, b } = await booked();
    const key = `n-${randomUUID()}`;
    await db.update(schema.bookings).set({ status: "CONFLICT_REPORTED" }).where(eq(schema.bookings.id, b.id));
    expect(await addBookingNote({ bookingId: b.id, text: "Docce guaste", actor: gestoreActor(s.gestoreId), idempotencyKey: key })).toMatchObject({ status: "rejected", reason: "booking_not_active" });
    await db.update(schema.bookings).set({ status: "BOOKED" }).where(eq(schema.bookings.id, b.id));
    expect((await addBookingNote({ bookingId: b.id, text: "Docce guaste", actor: gestoreActor(s.gestoreId), idempotencyKey: key })).status).toBe("applied");
    expect(await outbox({ kind: "player.booking_note", userId: p.id })).toHaveLength(1);
  });

  it("prenotazione senza giocatore: no_player, nessun avviso", async () => {
    const { s, b } = await booked();
    await db.update(schema.bookings).set({ userId: null }).where(eq(schema.bookings.id, b.id));
    expect(await addBookingNote({ bookingId: b.id, text: "Docce guaste", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "no_player" });
    expect(await activeNotesOf(b.id)).toHaveLength(0);
  });
});

describe.skipIf(!hasDb)("avvisi di struttura e di campo (Trello #63)", () => {
  const worlds: World[] = [];
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => resetConfig());
  afterAll(async () => {
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  /** Struttura con due campi; `book(field, hoursAhead)` crea la prenotazione di un nuovo giocatore e la sposta a quell'ora da adesso. */
  async function fx() {
    const w = new World();
    worlds.push(w);
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const f2 = await w.field(s.id);
    let n = 0;
    const book = async (field: { id: string }, hoursAhead: number) => {
      const start = slot(5 + n++, 20);
      await delegate(s, field.id, start);
      const p = await w.player({ order: [field.id], auto: true });
      const b = (await bookingOfSearch((await search(p.id, start)).id))!;
      const at = new Date(Date.now() + hoursAhead * 3600_000);
      await db.update(schema.bookings).set({ startAt: at, endAt: new Date(at.getTime() + 5400_000) }).where(eq(schema.bookings.id, b.id));
      return { p, b };
    };
    const notified = async (p: { id: string }) => (await outbox({ kind: "player.booking_note", userId: p.id })).length;
    return { w, s, f1, f2, book, notified };
  }

  it("avviso di struttura: validazioni, permessi, campo di un'altra struttura, audit e notice.updated", async () => {
    const { w, s, f1 } = await fx();
    const other = await w.structure();
    const of = await w.field(other.id);
    const a = gestoreActor(s.gestoreId);
    expect(await addStructureNotice({ structureId: s.id, fieldId: null, text: " ab ", actor: a })).toMatchObject({ status: "rejected", reason: "text_too_short" });
    expect(await addStructureNotice({ structureId: s.id, fieldId: null, text: "x".repeat(301), actor: a })).toMatchObject({ status: "rejected", reason: "text_too_long" });
    expect(await addStructureNotice({ structureId: randomUUID(), fieldId: null, text: "Parcheggio chiuso", actor: a })).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: gestoreActor(other.gestoreId) })).toMatchObject({ status: "rejected", reason: "forbidden" });
    expect(await addStructureNotice({ structureId: s.id, fieldId: of.id, text: "Parcheggio chiuso", actor: a })).toMatchObject({ status: "rejected", reason: "field_not_found" });
    expect(await addStructureNotice({ structureId: s.id, fieldId: randomUUID(), text: "Parcheggio chiuso", actor: a })).toMatchObject({ status: "rejected", reason: "field_not_found" });
    expect((await activeStructureNotices([s.id])).size).toBe(0);

    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    const r1 = await addStructureNotice({ structureId: s.id, fieldId: null, text: "  Parcheggio chiuso  ", actor: a });
    const r2 = await addStructureNotice({ structureId: s.id, fieldId: f1.id, text: "Campo 1: luci spente", actor: a });
    off();
    expect(r1.status).toBe("applied");
    expect(events).toContainEqual({ type: "notice.updated", structureId: s.id });
    const all = await activeStructureNotices([s.id, other.id]);
    expect(all.get(s.id)).toMatchObject([
      { id: r1.noticeId, text: "Parcheggio chiuso", fieldId: null, fieldName: null },
      { id: r2.noticeId, text: "Campo 1: luci spente", fieldId: f1.id, fieldName: f1.name },
    ]);
    expect(all.has(other.id)).toBe(false);
    expect((await auditOf(s.id, "structure.notice.added")).length).toBe(2);
  });

  it("activeStructureNotices: ingresso vuoto senza query; esclude avvisi di prenotazione e rimossi", async () => {
    const { s, f1, book } = await fx();
    expect((await activeStructureNotices([])).size).toBe(0);
    const { b } = await book(f1, 48);
    const a = gestoreActor(s.gestoreId);
    await addBookingNote({ bookingId: b.id, text: "Docce guaste", actor: a });
    expect((await activeStructureNotices([s.id])).size).toBe(0);
    const r = await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: a });
    expect((await activeStructureNotices([s.id])).get(s.id)).toHaveLength(1);
    await removeStructureNotice({ noticeId: r.noticeId!, actor: a });
    expect((await activeStructureNotices([s.id])).size).toBe(0);
  });

  it("fan-out struttura: tutti i campi entro N giorni; esclusi N+1, iniziata, senza giocatore, annullata", async () => {
    const { s, f1, f2, book, notified } = await fx();
    setDomainConfig({ noticeAlertDays: 7 });
    const in2 = await book(f1, 48);
    const in7 = await book(f2, 7 * 24 - 1);
    const late = await book(f1, 7 * 24 + 1);
    const started = await book(f2, -1);
    const orphan = await book(f1, 72);
    const cancelled = await book(f2, 72);
    await db.update(schema.bookings).set({ userId: null }).where(eq(schema.bookings.id, orphan.b.id));
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, cancelled.b.id));
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    const r = await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: gestoreActor(s.gestoreId) });
    off();
    for (const x of [in2, in7]) expect(await notified(x.p)).toBe(1);
    for (const x of [late, started, cancelled]) expect(await notified(x.p)).toBe(0);
    const rows = await outbox({ kind: "player.booking_note", userId: in2.p.id });
    expect(rows[0]!.bookingId).toBe(in2.b.id);
    expect(rows[0]!.payload).toMatchObject({ noteId: r.noticeId, bookingId: in2.b.id, code: in2.b.code, text: "Parcheggio chiuso", structureName: s.name });
    expect(events).toContainEqual({ type: "booking.updated", bookingId: in2.b.id, structureId: s.id, userId: in2.p.id });
    expect(events).toContainEqual({ type: "notice.updated", structureId: s.id });
  });

  it("fan-out campo: solo le prenotazioni di quel campo", async () => {
    const { s, f1, f2, book, notified } = await fx();
    const on1 = await book(f1, 48);
    const on2 = await book(f2, 48);
    expect((await addStructureNotice({ structureId: s.id, fieldId: f1.id, text: "Luci spente", actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
    expect(await notified(on1.p)).toBe(1);
    expect(await notified(on2.p)).toBe(0);
  });

  it("periodo (Trello #145): intervallo non valido o passato rifiutato; avviso scaduto non vivo; notifica solo a chi si sovrappone", async () => {
    const { s, f1, f2, book, notified } = await fx();
    setDomainConfig({ noticeAlertDays: 7 });
    const actor = gestoreActor(s.gestoreId);
    const h = (n: number) => new Date(Date.now() + n * 3600_000);
    const add = (startsAt: Date | null | undefined, endsAt: Date | null | undefined) => addStructureNotice({ structureId: s.id, fieldId: null, text: "Docce guaste", startsAt, endsAt, actor });
    expect(await add(h(1), null)).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await add(null, h(2))).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await add(h(3), h(2))).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await add(h(2), h(2))).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await add(h(-3), h(-2))).toMatchObject({ status: "rejected", reason: "interval_past" });
    expect((await activeStructureNotices([s.id])).get(s.id) ?? []).toHaveLength(0);
    // prenotazioni a +24h (dentro il periodo), +30h (fuori) e +10h: il periodo va da +23h a +26h
    const inside = await book(f1, 24);
    const outside = await book(f2, 30);
    const before = await book(f1, 10);
    const r = await add(h(23), h(26));
    expect(r.status).toBe("applied");
    expect(await notified(inside.p)).toBe(1);
    expect(await notified(outside.p)).toBe(0);
    expect(await notified(before.p)).toBe(0);
    const live = (await activeStructureNotices([s.id])).get(s.id)!;
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ startsAt: expect.any(String), endsAt: expect.any(String) });
    // scaduto: endsAt nel passato (riga scritta a mano) non è più vivo
    await db.update(schema.notices).set({ startsAt: h(-3), endsAt: h(-1) }).where(eq(schema.notices.id, r.noticeId!));
    expect((await activeStructureNotices([s.id])).get(s.id) ?? []).toHaveLength(0);
  });

  it("noticeAlertDays = 0: nessuna notifica, l'avviso c'è comunque", async () => {
    const { s, f1, book, notified } = await fx();
    setDomainConfig({ noticeAlertDays: 0 });
    const x = await book(f1, 24);
    const r = await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: gestoreActor(s.gestoreId) });
    expect(r.status).toBe("applied");
    expect(await notified(x.p)).toBe(0);
    expect((await activeStructureNotices([s.id])).get(s.id)).toHaveLength(1);
  });

  it("idempotenza: la stessa chiave non duplica avviso né notifiche", async () => {
    const { s, f1, book, notified } = await fx();
    const x = await book(f1, 24);
    const a = gestoreActor(s.gestoreId);
    const key = `n-${randomUUID()}`;
    expect((await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: a, idempotencyKey: key })).status).toBe("applied");
    expect((await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: a, idempotencyKey: key })).status).toBe("duplicate");
    expect((await activeStructureNotices([s.id])).get(s.id)).toHaveLength(1);
    expect(await notified(x.p)).toBe(1);
  });

  it("rimozione: logica, notice.updated, nessuna notifica; permessi, avviso di prenotazione, doppia rimozione", async () => {
    const { w, s, f1, book, notified } = await fx();
    const x = await book(f1, 24);
    const a = gestoreActor(s.gestoreId);
    const r = await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: a });
    const note = await addBookingNote({ bookingId: x.b.id, text: "Docce guaste", actor: a });
    const before = await notified(x.p);
    const other = await w.structure();
    expect(await removeStructureNotice({ noticeId: r.noticeId!, actor: gestoreActor(other.gestoreId) })).toMatchObject({ status: "rejected", reason: "forbidden" });
    expect(await removeStructureNotice({ noticeId: randomUUID(), actor: a })).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(await removeStructureNotice({ noticeId: note.noteId!, actor: a })).toMatchObject({ status: "rejected", reason: "not_found" });
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    expect((await removeStructureNotice({ noticeId: r.noticeId!, actor: a })).status).toBe("applied");
    off();
    expect(events).toEqual([{ type: "notice.updated", structureId: s.id }]);
    expect((await removeStructureNotice({ noticeId: r.noticeId!, actor: a })).status).toBe("duplicate");
    expect((await activeStructureNotices([s.id])).size).toBe(0);
    expect(await notified(x.p)).toBe(before);
    expect((await auditOf(s.id, "structure.notice.removed")).length).toBe(1);
  });
});
