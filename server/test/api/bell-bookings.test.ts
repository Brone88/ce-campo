import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { deliversTo } from "../../src/http/events";
import { acceptAlternative, proposeAlternatives } from "../../src/domain";
import { bookingOfSearch, delegate, gestoreActor, search, slot } from "../domain/helpers";
import { legacyReportConflict } from "../domain/legacy-conflict";
import { as, closeDb, db, plus, World } from "./helpers";

afterAll(closeDb);

const worlds: World[] = [];
afterAll(async () => {
  for (const x of worlds) await x.cleanup();
});

const day = 86_400_000;
/** L'`asOf` dell'elenco (orologio del DB, che scrive `created_at`). */
const asOfOf = async (gestoreId: string) => (await as(gestoreId).get("/api/gestore/bookings")).body.asOf as string;
/** Campanella del gestore: le prenotazioni CeCampo nuove (Trello #119). */
async function scene() {
  const w = new World();
  worlds.push(w);
  const s1 = await w.structure();
  const s2 = await w.structure();
  const f1 = await w.field(s1.id);
  const f2 = await w.field(s2.id);
  const p = await w.player({ order: [f1.id, f2.id], auto: false });
  let n = 0;
  const book = async (s: { id: string }, fieldId: string, o: { origin?: "cecampo" | "external"; status?: "BOOKED" | "CANCELLED" | "CONFLICT_REPORTED"; startsIn?: number; seen?: boolean; createdAt?: Date } = {}) => {
    const start = new Date(Date.now() + (o.startsIn ?? 3 * day) + n++ * 3_600_000 * 2);
    const [b] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: p.id, structureId: s.id, fieldId, startAt: start, endAt: plus(start, 90), priceCents: 6000, origin: o.origin ?? "cecampo", status: o.status ?? "BOOKED", gestoreSeenAt: o.seen ? new Date() : null, ...(o.createdAt ? { createdAt: o.createdAt } : {}) })
      .returning();
    return b!;
  };
  return { s1, s2, f1, f2, p, book };
}

describe("campanella: prenotazioni nuove (Trello #119)", () => {
  it("unseen conta solo cecampo, non annullate, non finite, non lette, delle proprie strutture", async () => {
    const { s1, s2, f1, f2, p, book } = await scene();
    expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 0 });
    await book(s1, f1.id);
    await book(s1, f1.id);
    await book(s1, f1.id, { origin: "external" });
    await book(s1, f1.id, { status: "CANCELLED" });
    await book(s1, f1.id, { seen: true });
    await book(s1, f1.id, { startsIn: -2 * day });
    await book(s2, f2.id);
    expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 2 });
    expect((await as(s2.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 1 });
    expect((await as(p.id).get("/api/gestore/bookings/unseen")).status).toBe(403);
  });

  it("GET /bookings espone seen (true per le occupazioni esterne)", async () => {
    const { s1, f1, book } = await scene();
    const fresh = await book(s1, f1.id);
    const read = await book(s1, f1.id, { seen: true });
    const ext = await book(s1, f1.id, { origin: "external" });
    const rows: Array<{ id: string; seen: boolean }> = (await as(s1.gestoreId).get("/api/gestore/bookings")).body.bookings;
    const seen = (id: string) => rows.find((x) => x.id === id)?.seen;
    expect([seen(fresh.id), seen(read.id), seen(ext.id)]).toEqual([false, true, true]);
  });

  it("GET /bookings espone playerName per le prenotazioni CeCampo e null per le esterne (Trello #141)", async () => {
    const { s1, f1, p, book } = await scene();
    const mine = await book(s1, f1.id);
    const ext = await book(s1, f1.id, { origin: "external" });
    const rows: Array<{ id: string; playerName: string | null }> = (await as(s1.gestoreId).get("/api/gestore/bookings")).body.bookings;
    const [u] = await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, p.id));
    expect(rows.find((x) => x.id === mine.id)?.playerName).toBe(u!.name?.trim() || null);
    expect(rows.find((x) => x.id === ext.id)?.playerName).toBeNull();
  });

  it("POST /bookings/seen segna solo le proprie strutture, è idempotente e pubblica bookings.seen", async () => {
    const { s1, s2, f1, f2, book } = await scene();
    const a = await book(s1, f1.id);
    const b = await book(s1, f1.id);
    const other = await book(s2, f2.id);
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => e.type === "bookings.seen" && events.push(e));
    try {
      for (const bad of [{}, { ids: [a.id] }, { before: "ieri" }, { before: 5 }]) {
        expect((await as(s1.gestoreId).post("/api/gestore/bookings/seen").send(bad)).status).toBe(400);
      }
      expect(events).toEqual([]);
      const before = await asOfOf(s1.gestoreId);
      const r = await as(s1.gestoreId).post("/api/gestore/bookings/seen").send({ before });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ seen: 2 });
      expect(events).toEqual([{ type: "bookings.seen", structureId: s1.id }]);
      const row = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
      expect((await row(a.id)).gestoreSeenAt).not.toBeNull();
      expect((await row(b.id)).gestoreSeenAt).not.toBeNull();
      expect((await row(other.id)).gestoreSeenAt).toBeNull();
      expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 0 });
      expect((await as(s2.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 1 });
      // seconda volta: nessuna riga toccata, nessun evento, l'istante di lettura non cambia
      const first = (await row(a.id)).gestoreSeenAt;
      const again = await as(s1.gestoreId).post("/api/gestore/bookings/seen").send({ before });
      expect(again.body).toEqual({ seen: 0 });
      expect(events).toHaveLength(1);
      expect((await row(a.id)).gestoreSeenAt).toEqual(first);
    } finally {
      off();
    }
  });

  it("`before` esclude le prenotazioni create dopo la lettura", async () => {
    const { s1, f1, book } = await scene();
    const before = await asOfOf(s1.gestoreId);
    const old = await book(s1, f1.id, { createdAt: new Date(new Date(before).getTime() - 60_000) });
    const late = await book(s1, f1.id, { createdAt: new Date(new Date(before).getTime() + 60_000) });
    expect((await as(s1.gestoreId).post("/api/gestore/bookings/seen").send({ before })).body).toEqual({ seen: 1 });
    const row = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
    expect((await row(old.id)).gestoreSeenAt).not.toBeNull();
    expect((await row(late.id)).gestoreSeenAt).toBeNull();
    expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 1 });
  });

  it("GET /bookings mette prima le nuove (anche oltre la 200ª riga per orario) e manda asOf; il POST con quell'asOf le segna", async () => {
    const { s1, f1, book } = await scene();
    // 200 prenotazioni già lette vengono prima per orario d'inizio: senza l'ordine «nuove prima» la nuova resterebbe fuori dal limite
    for (let i = 0; i < 200; i++) await book(s1, f1.id, { seen: true, startsIn: 3 * day });
    const fresh = await book(s1, f1.id);
    const list = (await as(s1.gestoreId).get("/api/gestore/bookings")).body as { asOf: string; bookings: Array<{ id: string }> };
    expect(list.bookings).toHaveLength(200);
    expect(list.bookings[0]!.id).toBe(fresh.id);
    expect(Number.isNaN(new Date(list.asOf).getTime())).toBe(false);
    expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 1 });
    expect((await as(s1.gestoreId).post("/api/gestore/bookings/seen").send({ before: list.asOf })).body).toEqual({ seen: 1 });
    expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 0 });
  }, 60_000);

  it("filtro: una prenotazione iniziata ma non finita conta, CONFLICT_REPORTED conta, annullata e finita no", async () => {
    const { s1, f1, book } = await scene();
    await book(s1, f1.id, { startsIn: -30 * 60_000 });
    await book(s1, f1.id, { status: "CONFLICT_REPORTED" });
    await book(s1, f1.id, { startsIn: -2 * day });
    await book(s1, f1.id, { status: "CANCELLED" });
    expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 2 });
    // il POST usa lo stesso filtro: le righe che non contano restano com'erano
    expect((await as(s1.gestoreId).post("/api/gestore/bookings/seen").send({ before: await asOfOf(s1.gestoreId) })).body).toEqual({ seen: 2 });
  });

  it("un gestore senza strutture ha 0 e non segna nulla", async () => {
    const { s1, f1, book } = await scene();
    await book(s1, f1.id);
    const [g] = await db.insert(schema.users).values({ role: "gestore", name: "Senza strutture", email: `g-${randomUUID().slice(0, 8)}@test.local`, emailVerifiedAt: new Date() }).returning();
    expect((await as(g!.id).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 0 });
    expect((await as(g!.id).post("/api/gestore/bookings/seen").send({ before: await asOfOf(s1.gestoreId) })).body).toEqual({ seen: 0 });
    expect((await as(s1.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 1 });
  });

  it("l'alternativa autorizzata in un'altra struttura è nuova per quella struttura, anche se la sostituita era già letta", async () => {
    for (const read of [true, false]) {
      const w = new World();
      worlds.push(w);
      const s1 = await w.structure();
      const s2 = await w.structure();
      const f1 = await w.field(s1.id, { priceCents: 10000 });
      const f2 = await w.field(s2.id, { priceCents: 9000 });
      const start = slot(read ? 22 : 23, 20);
      await delegate(s1, f1.id, start);
      await delegate(s2, f2.id, start);
      const p = await w.player({ order: [f1.id, f2.id], auto: true });
      const sr = await search(p.id, start);
      const b = await bookingOfSearch(sr.id);
      if (read) await db.update(schema.bookings).set({ gestoreSeenAt: new Date() }).where(eq(schema.bookings.id, b!.id));
      await legacyReportConflict({ bookingId: b!.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId) });
      await proposeAlternatives(b!.id, { userId: p.id });
      const done = await acceptAlternative({ bookingId: b!.id, fieldId: f2.id, userId: p.id, authorized: true });
      if (done.status !== "replaced") throw new Error(done.status);
      const [created] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, done.newBookingId));
      expect(created!.gestoreSeenAt).toBeNull();
      expect((await as(s2.gestoreId).get("/api/gestore/bookings/unseen")).body).toEqual({ total: 1 });
    }
  });

  it("deliversTo: bookings.seen solo ai membri della struttura", () => {
    const gest = { id: "g1", role: "gestore" as const, structureIds: ["s1"] };
    const player = { id: "u1", role: "player" as const, structureIds: [] };
    expect(deliversTo(gest, { type: "bookings.seen", structureId: "s1" })).toBe(true);
    expect(deliversTo(gest, { type: "bookings.seen", structureId: "s2" })).toBe(false);
    expect(deliversTo(player, { type: "bookings.seen", structureId: "s1" })).toBe(false);
  });
});
