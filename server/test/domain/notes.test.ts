import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, outbox, resetConfig, schema, search, slot } from "./helpers";
import { activeNotesOf, addBookingNote, removeBookingNote } from "../../src/domain";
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
    await closeDb();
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
