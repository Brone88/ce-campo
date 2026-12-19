/**
 * S5 (Trello #79/#80): pulizia della sessione all'orario della partita. Orari finti (`now` passato allo sweep), sweep sempre
 * filtrato per id (il DB di test è condiviso tra file in parallelo).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { World, bookingOfSearch, checkFor, closeDb, db, delegate, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./helpers";
import { sweepSessionCleanups } from "../../src/agent/cleanup";
import { bus } from "../../src/domain";
import { sent } from "../fakes/providers";

const deleted = sent.deletedConversations;

type Conv = typeof schema.conversations.$inferSelect;
type Pending = { command: string; args: Record<string, unknown>; createdAt: string };
const agentOf = (c: Conv | undefined) => ((c?.scope as { agent?: { pending: Record<string, Pending>; proposals: Record<string, unknown>; notes: string[]; noticeKeys?: string[]; lastNotice?: unknown; cleanupDue?: boolean } } | null)?.agent ?? null);
/** La memoria unica della persona (D76): conversazione OpenAI e pulizia rimandata. */
const memOf = async (userId: string, role: "player" | "gestore") => (await db.select().from(schema.agentMemories).where(and(eq(schema.agentMemories.userId, userId), eq(schema.agentMemories.role, role))))[0];
const min = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

describe.skipIf(!hasDb)("S5: pulizia della sessione all'orario della partita", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    await w.cleanup();
    await closeDb();
  });

  /** Prenotazione effettuata a `start` (delega + ricerca automatica). */
  async function booked(start: Date, s?: Awaited<ReturnType<World["structure"]>>) {
    const st = s ?? (await w.structure());
    const f = await w.field(st.id);
    await delegate(st, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const srch = await search(p.id, start);
    const b = (await bookingOfSearch(srch.id))!;
    return { s: st, f, p, b, srch };
  }
  /** Un'altra prenotazione dello stesso giocatore in un altro giorno (resta viva). */
  async function bookedAgain(x: { s: { id: string; gestoreId: string; name: string }; f: { id: string }; p: { id: string } }, start: Date) {
    await delegate(x.s, x.f.id, start);
    const srch = await search(x.p.id, start);
    return (await bookingOfSearch(srch.id))!;
  }

  const pending = (command: string, args: Record<string, unknown>): Pending => ({ command, args, createdAt: new Date().toISOString() });
  async function conv(userId: string, role: "player" | "gestore", opts: { channel?: string; scope?: Record<string, unknown>; lastActivityAt?: Date; openai?: string | null; messages?: number } = {}) {
    const channel = opts.channel ?? "pwa";
    const [c] = await db
      .insert(schema.conversations)
      .values({
        channel,
        externalKey: channel === "pwa" ? userId : `${channel}-${randomUUID()}`,
        userId,
        role,
        scope: { agent: { proposals: {}, pending: {}, notes: [], ...(opts.scope ?? {}) } },
        lastActivityAt: opts.lastActivityAt ?? new Date("2030-01-01T00:00:00Z"),
      })
      .returning();
    // una sola memoria per persona e ruolo: la crea la prima chat; un `openai` esplicito la sostituisce
    const existing = await memOf(userId, role);
    if (opts.openai !== null && (!existing || opts.openai !== undefined)) {
      const id = opts.openai ?? `conv_${randomUUID()}`;
      await db.insert(schema.agentMemories).values({ userId, role, openaiConversationId: id }).onConflictDoUpdate({ target: [schema.agentMemories.userId, schema.agentMemories.role], set: { openaiConversationId: id } });
    }
    for (let i = 0; i < (opts.messages ?? 2); i++) await db.insert(schema.chatMessages).values({ conversationId: c!.id, role: i % 2 ? "assistant" : "user", text: `m${i}` });
    return c!;
  }
  const reload = async (id: string) => (await db.select().from(schema.conversations).where(eq(schema.conversations.id, id)))[0]!;
  const msgs = async (id: string) => (await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, id))).length;
  const sessionMark = async (bookingId: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)))[0]!.sessionCleanedAt;

  it("spurgo mirato con chat non quieta: via solo le tracce di quella prenotazione, restano quelle di un'altra; la rotazione si rinvia (cleanup_due)", async () => {
    const start = slot(0, 20);
    const x = await booked(start);
    const b2 = await bookedAgain(x, slot(3, 20));
    const c = await conv(x.p.id, "player", {
      scope: {
        pending: { a1: pending("p_booking_cancel", { bookingId: x.b.id }), a2: pending("p_booking_cancel", { bookingId: b2.id }), a3: pending("option_accept", { searchId: x.srch.id, optionId: randomUUID() }) },
        proposals: { k1: { kind: "conflict", id: "k1", bookingId: x.b.id, createdAt: new Date().toISOString() } },
        lastNotice: { kind: "player.booked", bookingId: x.b.id, at: new Date().toISOString() },
        noticeKeys: [`booked:${x.b.id}`, `booked:${b2.id}`],
        notes: [`Prenotazione ${x.b.code} confermata`, `Prenotazione ${b2.code} confermata`],
      },
      // recente: la rotazione si rimanda, quindi si vede il solo spurgo
      lastActivityAt: min(start, -5),
    });
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    const a = agentOf(await reload(c.id))!;
    expect(Object.keys(a.pending)).toEqual(["a2"]);
    expect(a.proposals).toEqual({});
    expect(a.lastNotice).toBeUndefined();
    expect(a.noticeKeys).toEqual([`booked:${b2.id}`]);
    expect(a.notes).toEqual([`Prenotazione ${b2.code} confermata`]);
    expect((await memOf(x.p.id, "player"))!.cleanupDue).toBe(true);
    expect(await msgs(c.id)).toBe(2);
    expect(await sessionMark(x.b.id)).not.toBeNull();
    expect(await sessionMark(b2.id)).toBeNull();
  });

  it("rotazione rinviata con attività recente, completata da uno sweep successivo; la cronologia resta se c'è altro di vivo", async () => {
    const start = slot(10, 20);
    const x = await booked(start);
    await bookedAgain(x, slot(13, 20)); // altra prenotazione futura: niente wipe
    const remote = `conv_${randomUUID()}`;
    const c = await conv(x.p.id, "player", { openai: remote, scope: { notes: ["nota vecchia"] }, lastActivityAt: min(start, -5) });
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id], userIds: [x.p.id] });
    let m = (await memOf(x.p.id, "player"))!;
    expect(m.openaiConversationId).toBe(remote);
    expect(m.cleanupDue).toBe(true);
    expect(deleted).not.toContain(remote);

    await sweepSessionCleanups(min(start, 30), { userIds: [x.p.id] });
    m = (await memOf(x.p.id, "player"))!;
    expect(m.openaiConversationId).toBeNull();
    expect(agentOf(await reload(c.id))!.notes).toEqual([]);
    expect(m.cleanupDue).toBe(false);
    expect(deleted).toContain(remote);
    expect(await msgs(c.id)).toBe(2);
  });

  it("wipe completo solo senza nient'altro di attivo: pubblica chat.message; idempotente", async () => {
    const start = slot(20, 20);
    const x = await booked(start);
    const c = await conv(x.p.id, "player", { scope: { pending: { a1: pending("p_booking_cancel", { bookingId: x.b.id }) } } });
    const events: Array<{ type: string; conversationId?: string }> = [];
    const off = bus.subscribe((e) => events.push(e as never));
    const out = await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    off();
    expect(out.cleaned).toBe(1);
    expect(await msgs(c.id)).toBe(0);
    expect((await reload(c.id)).scope).toBeNull();
    expect((await memOf(x.p.id, "player"))!.openaiConversationId).toBeNull();
    expect(events.some((e) => e.type === "chat.message" && e.conversationId === c.id)).toBe(true);
    // la ricerca che ha prodotto la prenotazione è segnata con lei
    expect((await db.select().from(schema.searches).where(eq(schema.searches.id, x.srch.id)))[0]!.sessionCleanedAt).not.toBeNull();
    // secondo sweep: niente da fare
    const again = await sweepSessionCleanups(min(start, 2), { bookingIds: [x.b.id], searchIds: [x.srch.id] });
    expect(again.cleaned).toBe(0);
  });

  it("ricerca finita NO_AVAILABILITY: pulita al suo orario (azioni sull'opzione comprese); una ricerca ancora attiva più avanti protegge la cronologia", async () => {
    const start = slot(30, 20);
    const st = await w.structure();
    const f = await w.field(st.id);
    const p = await w.player({ order: [f.id] });
    const srch = await search(p.id, start);
    await db.update(schema.searches).set({ status: "NO_AVAILABILITY" }).where(eq(schema.searches.id, srch.id));
    const c = await conv(p.id, "player", { scope: { pending: { a1: pending("search_stop", { searchId: srch.id }) }, noticeKeys: [`exhausted:${srch.id}`] } });
    // un'altra ricerca attiva più avanti: la cronologia resta
    const later = await search(p.id, slot(33, 20));
    const out = await sweepSessionCleanups(min(start, 1), { searchIds: [srch.id] });
    expect(out.cleaned).toBe(1);
    const r = await reload(c.id);
    expect(agentOf(r)!.pending).toEqual({});
    expect(agentOf(r)!.noticeKeys).toEqual([]);
    expect((await memOf(p.id, "player"))!.openaiConversationId).toBeNull();
    expect(await msgs(c.id)).toBe(2);
    // chiusa anche quella: ora la chat si svuota
    await db.update(schema.searches).set({ status: "CANCELLED" }).where(eq(schema.searches.id, later.id));
    const c2 = await conv(p.id, "player", { channel: "telegram", scope: { pending: { a1: pending("search_stop", { searchId: later.id }) } } });
    await sweepSessionCleanups(min(slot(33, 20), 1), { searchIds: [later.id] });
    expect(await msgs(c2.id)).toBe(0);
  });

  it("prenotazione pulita allo startAt nelle chat del giocatore E del gestore; il gestore con altre prenotazioni future tiene la cronologia", async () => {
    const start = slot(40, 20);
    const x = await booked(start);
    const other = await bookedAgain({ s: x.s, f: x.f, p: await w.player({ order: [x.f.id], auto: true }) }, slot(42, 20)); // altra prenotazione della struttura
    const cp = await conv(x.p.id, "player", { channel: "whatsapp", scope: { pending: { a1: pending("p_booking_cancel", { bookingId: x.b.id }) } } });
    const cg = await conv(x.s.gestoreId, "gestore", {
      scope: { pending: { g1: pending("conflict_report", { bookingId: x.b.id, reason: "other" }), g2: pending("conflict_report", { bookingId: other.id, reason: "other" }) }, proposals: { n1: { kind: "note", id: "n1", bookingId: x.b.id, text: "x", createdAt: new Date().toISOString() } } },
    });
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    expect(await msgs(cp.id)).toBe(0); // giocatore: nient'altro di vivo
    const g = await reload(cg.id);
    expect(Object.keys(agentOf(g)!.pending)).toEqual(["g2"]);
    expect(agentOf(g)!.proposals).toEqual({});
    expect(await msgs(cg.id)).toBe(2); // gestore: l'altra prenotazione è viva
    expect((await memOf(x.s.gestoreId, "gestore"))!.openaiConversationId).toBeNull(); // ...ma la memoria riparte
  });

  it("una prenotazione annullata si pulisce allo stesso modo al suo startAt", async () => {
    const start = slot(50, 20);
    const x = await booked(start);
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, x.b.id));
    const c = await conv(x.p.id, "player");
    const out = await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    expect(out.cleaned).toBe(1);
    expect(await msgs(c.id)).toBe(0);
  });

  it("prima dell'orario o dopo 48 ore non si tocca niente", async () => {
    const start = slot(60, 20);
    const x = await booked(start);
    const c = await conv(x.p.id, "player");
    expect((await sweepSessionCleanups(min(start, -1), { bookingIds: [x.b.id] })).cleaned).toBe(0);
    expect((await sweepSessionCleanups(min(start, 49 * 60), { bookingIds: [x.b.id] })).cleaned).toBe(0);
    expect(await msgs(c.id)).toBe(2);
    expect(await sessionMark(x.b.id)).toBeNull();
  });

  it("una prenotazione futura annullata (con offerta di un altro campo) protegge la cronologia; la sua ora la pulisce", async () => {
    const start = slot(70, 20);
    const x = await booked(start);
    const later = await bookedAgain(x, slot(72, 20));
    await db.update(schema.bookings).set({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" }).where(eq(schema.bookings.id, later.id));
    const c = await conv(x.p.id, "player");
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    expect(await msgs(c.id)).toBe(2);
    await sweepSessionCleanups(min(slot(72, 20), 1), { bookingIds: [later.id], userIds: [x.p.id] });
    expect(await msgs(c.id)).toBe(0); // l'ultima a finire svuota la chat
  });

  it("una ricerca futura NO_AVAILABILITY protegge la cronologia", async () => {
    const start = slot(75, 20);
    const x = await booked(start);
    const srch2 = await search(x.p.id, slot(77, 20));
    await db.update(schema.searches).set({ status: "NO_AVAILABILITY" }).where(eq(schema.searches.id, srch2.id));
    const c = await conv(x.p.id, "player");
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    expect(await msgs(c.id)).toBe(2);
  });

  it("proposta fresca o bozza bloccano la rotazione; una proposta scaduta no (e viene tolta); a chat ferma da ore non blocca più", async () => {
    const start = slot(80, 20);
    const x = await booked(start);
    await bookedAgain(x, slot(82, 20));
    const now = min(start, 1);
    const prop = (at: Date) => ({ k: { kind: "note", id: "k", bookingId: randomUUID(), text: "t", createdAt: at.toISOString() } });
    const fresh = await conv(x.p.id, "player", { channel: "telegram", scope: { proposals: prop(min(now, -30)) }, lastActivityAt: min(now, -20) });
    const draft = await conv(x.p.id, "player", { channel: "telegram", scope: { draft: { date: "2037-06-01" } }, lastActivityAt: min(now, -20) });
    const expired = await conv(x.p.id, "player", { channel: "telegram", scope: { proposals: prop(new Date("2030-01-01T00:00:00Z")) }, lastActivityAt: min(now, -20) });
    const stale = await conv(x.p.id, "player", { channel: "telegram", scope: { proposals: prop(min(now, -200)) }, lastActivityAt: min(now, -180) });
    await sweepSessionCleanups(now, { bookingIds: [x.b.id] });
    // la memoria è una per persona: finché UNA chat trattiene (proposta fresca, bozza) non si azzera
    let m = (await memOf(x.p.id, "player"))!;
    expect(m.openaiConversationId).not.toBeNull();
    expect(m.cleanupDue).toBe(true);
    expect(agentOf(await reload(expired.id))!.proposals).toEqual({}); // la proposta scaduta esce comunque
    // le due chat che trattenevano restano ferme da ore: ora tutte sono quiete e la memoria riparte
    await db.update(schema.conversations).set({ lastActivityAt: min(now, -180) }).where(inArray(schema.conversations.id, [fresh.id, draft.id, expired.id]));
    await sweepSessionCleanups(now, { userIds: [x.p.id] });
    m = (await memOf(x.p.id, "player"))!;
    expect(m.openaiConversationId).toBeNull();
    expect(m.cleanupDue).toBe(false);
    expect(stale.id).toBeTruthy();
  });

  it("l'ultima attività conta anche l'ultimo messaggio in cronologia", async () => {
    const start = slot(85, 20);
    const x = await booked(start);
    await bookedAgain(x, slot(87, 20));
    const now = min(start, 1);
    const c = await conv(x.p.id, "player", { lastActivityAt: min(now, -60), messages: 0 });
    await db.insert(schema.chatMessages).values({ conversationId: c.id, role: "assistant", text: "avviso", createdAt: min(now, -3) });
    await sweepSessionCleanups(now, { bookingIds: [x.b.id] });
    expect((await memOf(x.p.id, "player"))!.openaiConversationId).not.toBeNull();
    expect((await memOf(x.p.id, "player"))!.cleanupDue).toBe(true);
  });

  it("lo spurgo toglie anche le azioni delle proposte tolte e quelle sulle verifiche della ricerca", async () => {
    const start = slot(90, 20);
    const x = await booked(start);
    // una verifica vera, collegata alle opzioni della ricerca
    const f2 = await w.field(x.s.id);
    const p2 = await w.player({ order: [f2.id] });
    await search(p2.id, slot(92, 20));
    const realCheck = (await checkFor(f2.id, slot(92, 20)))!.id;
    const linked = await db.update(schema.searchOptions).set({ checkId: realCheck }).where(eq(schema.searchOptions.searchId, x.srch.id)).returning();
    expect(linked.length).toBeGreaterThan(0);
    const now = min(start, 1);
    const c = await conv(x.s.gestoreId, "gestore", {
      scope: {
        proposals: { n1: { kind: "note", id: "n1", bookingId: x.b.id, text: "t", createdAt: min(now, -10).toISOString() }, n2: { kind: "note", id: "n2", bookingId: randomUUID(), text: "t", createdAt: min(now, -10).toISOString() } },
        pending: { a1: pending("g_note_send", { proposalId: "n1" }), a2: pending("g_note_send", { proposalId: "n2" }), a3: pending("check_answer", { checkId: realCheck, answer: "yes" }), a4: pending("check_answer", { checkId: randomUUID(), answer: "yes" }) },
        last: { options: [{ n: 1, actionId: "a1", label: "x" }, { n: 2, actionId: "a2", label: "y" }] },
        lastNotice: { kind: "check.request", checkId: realCheck, at: now.toISOString() },
        noticeKeys: [`check:${realCheck}`, "check:altro"],
      },
      lastActivityAt: min(now, -5),
    });
    await sweepSessionCleanups(now, { bookingIds: [x.b.id] });
    const a = agentOf(await reload(c.id)) as unknown as { pending: Record<string, unknown>; proposals: Record<string, unknown>; last: { options: Array<{ actionId: string }> }; lastNotice?: unknown; noticeKeys: string[] };
    expect(Object.keys(a.pending).sort()).toEqual(["a2", "a4"]);
    expect(Object.keys(a.proposals)).toEqual(["n2"]);
    expect(a.last.options.map((o) => o.actionId)).toEqual(["a2"]);
    expect(a.lastNotice).toBeUndefined();
    expect(a.noticeKeys).toEqual(["check:altro"]);
  });

  it("una prenotazione spostata si pulisce al nuovo orario, non al vecchio", async () => {
    const start = slot(95, 20);
    const x = await booked(start);
    const c = await conv(x.p.id, "player");
    const moved = min(start, 24 * 60);
    await db.update(schema.bookings).set({ startAt: moved, endAt: min(moved, 90) }).where(eq(schema.bookings.id, x.b.id));
    expect((await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] })).cleaned).toBe(0);
    expect(await msgs(c.id)).toBe(2);
    expect((await sweepSessionCleanups(min(moved, 1), { bookingIds: [x.b.id] })).cleaned).toBe(1);
    expect(await msgs(c.id)).toBe(0);
  });

  it("gestore con solo una verifica in attesa: la cronologia resta", async () => {
    const start = slot(100, 20);
    const x = await booked(start);
    const f2 = await w.field(x.s.id);
    const p2 = await w.player({ order: [f2.id] });
    const later = slot(102, 20);
    await search(p2.id, later); // nessuna delega: parte una verifica per la struttura
    const check = await checkFor(f2.id, later);
    expect(check?.status).toBe("CHECKING");
    const cg = await conv(x.s.gestoreId, "gestore");
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    expect(await msgs(cg.id)).toBe(2);
  });

  it("chat rinviata (nient'altro in programma): il wipe arriva al tentativo successivo", async () => {
    const start = slot(105, 20);
    const x = await booked(start);
    const c = await conv(x.p.id, "player", { lastActivityAt: min(start, -5) });
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id], userIds: [x.p.id] });
    expect(await msgs(c.id)).toBe(2);
    expect((await memOf(x.p.id, "player"))!.cleanupDue).toBe(true);
    await sweepSessionCleanups(min(start, 30), { userIds: [x.p.id] });
    expect(await msgs(c.id)).toBe(0);
    expect((await reload(c.id)).scope).toBeNull();
  });

  it("una persona, due chat (D76): quella ferma perde la cronologia, quella attiva la tiene e la memoria resta; quando sono ferme tutte la memoria riparte", async () => {
    const start = slot(110, 20);
    const x = await booked(start);
    const now = min(start, 1);
    const stale = await conv(x.p.id, "player", { channel: "telegram", lastActivityAt: min(now, -60) });
    const active = await conv(x.p.id, "player", { lastActivityAt: min(now, -5) });
    const remote = (await memOf(x.p.id, "player"))!.openaiConversationId!;
    await sweepSessionCleanups(now, { bookingIds: [x.b.id], userIds: [x.p.id] });
    expect(await msgs(stale.id)).toBe(0);
    expect(await msgs(active.id)).toBe(2);
    expect((await memOf(x.p.id, "player"))).toMatchObject({ openaiConversationId: remote, cleanupDue: true });
    expect(deleted).not.toContain(remote);
    await sweepSessionCleanups(min(start, 30), { userIds: [x.p.id] });
    expect(await msgs(active.id)).toBe(0);
    expect(await memOf(x.p.id, "player")).toMatchObject({ openaiConversationId: null, cleanupDue: false });
    expect(deleted).toContain(remote);
  });

  it("chat ferma svuotata mentre un'altra è attiva: le note non ancora lette passano a quella attiva, quelle legate alla chat no", async () => {
    const start = slot(112, 20);
    const x = await booked(start);
    const now = min(start, 1);
    const stale = await conv(x.p.id, "player", { channel: "telegram", scope: { notes: ["avviso non letto"], chatNotes: ["solo qui"] }, lastActivityAt: min(now, -60) });
    const active = await conv(x.p.id, "player", { scope: { notes: ["già qui"] }, lastActivityAt: min(now, -5) });
    await sweepSessionCleanups(now, { bookingIds: [x.b.id], userIds: [x.p.id] });
    expect((await reload(stale.id)).scope).toBeNull();
    const a = agentOf(await reload(active.id)) as unknown as { notes: string[]; chatNotes: string[] };
    expect(a.notes).toEqual(["avviso non letto", "già qui"]);
    expect(a.chatNotes).toEqual([]);
  });

  it("persona rimandata: i giri successivi senza novità non riscrivono le chat", async () => {
    const start = slot(113, 20);
    const x = await booked(start);
    const now = min(start, 1);
    const stale = await conv(x.p.id, "player", { channel: "telegram", lastActivityAt: min(now, -60) });
    const active = await conv(x.p.id, "player", { lastActivityAt: min(now, -5) });
    await sweepSessionCleanups(now, { bookingIds: [x.b.id], userIds: [x.p.id] });
    // xmin cambia a ogni scrittura della riga
    const versions = async () => (await db.execute(sql`select id, xmin::text as v from conversations where id in (${stale.id}, ${active.id}) order by id`)).rows;
    const first = await versions();
    await sweepSessionCleanups(min(now, 1), { userIds: [x.p.id] });
    expect(await versions()).toEqual(first);
    expect((await memOf(x.p.id, "player"))!.cleanupDue).toBe(true);
  });

  it("chat già vuota: niente eventi né chiusure; nessuna memoria e nessuna chat: niente lavoro e i segni si spengono; il vecchio cleanupDue dello scope si riprende", async () => {
    const start = slot(115, 20);
    const x = await booked(start);
    const c = await conv(x.p.id, "player", { messages: 0, openai: null });
    const events: Array<{ type: string; conversationId?: string }> = [];
    const off = bus.subscribe((e) => events.push(e as never));
    await sweepSessionCleanups(min(start, 1), { bookingIds: [x.b.id] });
    off();
    expect(events.some((e) => e.type === "chat.message" && e.conversationId === c.id)).toBe(false);
    // nessuna chat e nessuna memoria, ma un segno acceso: si spegne
    const lone = await w.player();
    await db.insert(schema.agentMemories).values({ userId: lone.id, role: "player", cleanupDue: true });
    await sweepSessionCleanups(min(start, 2), { userIds: [lone.id] });
    expect((await memOf(lone.id, "player"))!.cleanupDue).toBe(false);
    // stato salvato prima di D76: lo sweep lo riprende e lo toglie dallo scope
    const old = await conv(lone.id, "player", { openai: null, scope: { cleanupDue: true }, lastActivityAt: min(start, -300) });
    await sweepSessionCleanups(min(start, 3), { userIds: [lone.id] });
    expect(agentOf(await reload(old.id))?.cleanupDue).toBeUndefined();
  });

  it("sweep senza filtri (come in produzione), su un orario che solo questo test usa", async () => {
    // molto oltre `slot(n)` degli altri file (giugno 2037 + n giorni: con n > 1000 arrivava a marzo 2040)
    const start = new Date(Date.UTC(2060, 2, 1, 19, 0));
    const x = await booked(start);
    const c = await conv(x.p.id, "player");
    const out = await sweepSessionCleanups(min(start, 1), { allMatches: true, userIds: [x.p.id] });
    expect(out.cleaned).toBe(1);
    expect(await sessionMark(x.b.id)).not.toBeNull();
    expect(await msgs(c.id)).toBe(0);
    expect((await sweepSessionCleanups(min(start, 2), { allMatches: true, userIds: [x.p.id] })).cleaned).toBe(0);
  });

  it("backfill della migrazione 0016: ciò che è già iniziato risulta pulito, il futuro no (nessun wipe al deploy)", async () => {
    const stmts = readFileSync(join(__dirname, "../../src/db/migrations/0016_session_cleanup.sql"), "utf8")
      .split("--> statement-breakpoint")
      .filter((x) => /^\s*(--[^\n]*\n)?\s*UPDATE "(bookings|searches)" SET "session_cleaned_at"/i.test(x));
    expect(stmts).toHaveLength(2);
    await db.execute(sql`drop table if exists tmp_cleanup_backfill`);
    await db.execute(sql`create table tmp_cleanup_backfill (k text primary key, start_at timestamptz not null, session_cleaned_at timestamptz)`);
    await db.execute(sql`insert into tmp_cleanup_backfill (k, start_at) values ('past', now() - interval '3 hours'), ('future', now() + interval '3 hours')`);
    for (const st of stmts) await db.execute(sql.raw(st.replaceAll('"bookings"', '"tmp_cleanup_backfill"').replaceAll('"searches"', '"tmp_cleanup_backfill"')));
    const rows = (await db.execute(sql`select k, session_cleaned_at is not null as cleaned from tmp_cleanup_backfill`)).rows as Array<{ k: string; cleaned: boolean }>;
    await db.execute(sql`drop table if exists tmp_cleanup_backfill`);
    expect(rows.find((r) => r.k === "past")!.cleaned).toBe(true);
    expect(rows.find((r) => r.k === "future")!.cleaned).toBe(false);
  });
});
