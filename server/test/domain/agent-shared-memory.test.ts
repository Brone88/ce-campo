/**
 * Memoria unica del Joker per persona (Trello #160, D76): una conversazione OpenAI condivisa da app, WhatsApp e Telegram;
 * messaggi, bozza, riepilogo e pulsanti restano di ogni chat. Il database di test è condiviso fra file in parallelo:
 * ogni scenario usa i propri utenti e nessuno sweep globale.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { World, bookingOfSearch, closeDb, db, delegate, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./helpers";
import { MAX_ROUNDS, armGestoreConflictConfirmation, handleTurn, recordGestoreNote, recordNotice, resetChat } from "../../src/agent";
import { recordBookingRetried } from "../../src/agent/orchestrator";
import { buildInstructions } from "../../src/agent/prompt";
import { dropMemory, loadMemory, personKey, saveMemoryConversation } from "../../src/agent/memory";
import { drainDeletions, listForDeletion } from "../../src/agent/openai-deletions";
import { wipeRecoveredAccount } from "../../src/agent/cleanup";
import { enqueue } from "../../src/agent/queue";
import * as provider from "../../src/metering/providers/openai";
import { loadConversation } from "../../src/agent/state";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { sent } from "../fakes/providers";

type Step = (p: { input: unknown; conversation?: string; instructions?: string }) => { text?: string; calls?: Array<{ name: string; args?: unknown }>; fail?: { status: number; message: string } } | Promise<{ text?: string; calls?: Array<{ name: string; args?: unknown }>; fail?: { status: number; message: string } }>;
interface Call { conversation?: string; input: unknown[]; instructions?: string }

/** Client OpenAI finto al confine del provider: ogni giro consuma un passo dello script; si registra tutto. */
function fakeOpenAI(script: Step[]) {
  const calls: Call[] = [];
  const created: string[] = [];
  const issued: string[] = [];
  const items: Array<{ conversationId: string; items: Array<Record<string, unknown>> }> = [];
  let n = 0;
  setOpenAIClient({
    conversations: {
      create: async () => {
        const id = `conv_fake_${Math.random().toString(36).slice(2, 8)}`;
        created.push(id);
        return { id };
      },
      items: {
        create: async (conversationId: string, body: { items: Array<Record<string, unknown>> }) => {
          items.push({ conversationId, items: body.items });
          return { data: [], first_id: `item_${++n}` };
        },
      },
    },
    responses: {
      create: async (params: { conversation?: string; input: unknown[]; instructions?: string }) => {
        calls.push({ conversation: params.conversation, input: params.input, instructions: params.instructions });
        const step = script.shift();
        if (!step) throw new Error("fake model: script exhausted");
        const r = await step(params);
        if (r.fail) throw Object.assign(new Error(r.fail.message), { status: r.fail.status });
        const id = `resp_fake_${Date.now()}_${++n}_${Math.random().toString(36).slice(2, 6)}`;
        const output = (r.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args ?? {}) }));
        issued.push(...output.map((o) => o.call_id));
        return {
          id,
          output,
          output_text: r.text ?? "",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
  return { calls, created, items, issued, remaining: () => script.length };
}

const ok = (text = "Ok."): Step => () => ({ text });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const min = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
type AgentState = { pending: Record<string, unknown>; proposals: Record<string, unknown>; notes: string[]; chatNotes: string[]; draft?: unknown; last?: unknown };

describe.skipIf(!hasDb)("memoria unica del Joker (#160)", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    setOpenAIClient(null);
    await w.cleanup();
    await closeDb();
  });

  const say = (userId: string, text: string, channel: "pwa" | "telegram" | "whatsapp" = "pwa", key = userId, role: "player" | "gestore" = "player") =>
    handleTurn({ userId, role, channel, externalKey: key, input: { text } });
  const memory = async (userId: string, role: "player" | "gestore" = "player") => (await db.select().from(schema.agentMemories).where(and(eq(schema.agentMemories.userId, userId), eq(schema.agentMemories.role, role))))[0];
  const chat = async (channel: string, key: string) => (await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, key))))[0];
  const agentOf = (c: { scope: unknown } | undefined) => ((c?.scope as { agent?: AgentState } | null)?.agent ?? null);
  const msgs = async (convId: string) => (await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId))).length;
  const setScope = (convId: string, agent: Record<string, unknown>) =>
    db.update(schema.conversations).set({ scope: { agent: { proposals: {}, pending: {}, notes: [], chatNotes: [], ...agent } } }).where(eq(schema.conversations.id, convId));
  const mkChat = async (userId: string, role: "player" | "gestore", channel: string, key: string, agent: Record<string, unknown> = {}, lastActivityAt?: Date) => {
    const [c] = await db.insert(schema.conversations).values({ channel, externalKey: key, userId, role, ...(lastActivityAt ? { lastActivityAt } : {}) }).returning();
    await setScope(c!.id, agent);
    return c!;
  };
  async function booked(day: number) {
    const st = await w.structure();
    const f = await w.field(st.id);
    const start = slot(day, 20);
    await delegate(st, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const srch = await search(p.id, start);
    const b = (await bookingOfSearch(srch.id))!;
    return { s: st, f, p, b, start };
  }

  it("richiesta iniziata su WhatsApp e continuata nell'app: una sola conversazione OpenAI", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([ok("Quando?"), ok("Alle 20, ok.")]);
    await say(p.id, "vorrei giocare domani", "whatsapp", `wa-${p.id}`);
    await say(p.id, "alle 20", "pwa");
    expect(fake.created).toHaveLength(1);
    expect(fake.calls.map((c) => c.conversation)).toEqual([fake.created[0], fake.created[0]]);
    expect((await memory(p.id))!.openaiConversationId).toBe(fake.created[0]);
    // i messaggi visibili restano di ogni chat
    expect(await msgs((await chat("whatsapp", `wa-${p.id}`))!.id)).toBe(2);
    expect(await msgs((await chat("pwa", p.id))!.id)).toBe(2);
  });

  it("un «sì» vale solo nella chat in cui è stata fatta la domanda: su un altro canale non esegue nulla, nella chat giusta sì", async () => {
    const x = await booked(401);
    const act = `a-${randomUUID()}`;
    const wa = await mkChat(x.p.id, "player", "whatsapp", `wa-${x.p.id}`, {
      pending: { [act]: { command: "p_booking_cancel", args: { bookingId: x.b.id }, createdAt: new Date().toISOString(), label: "Sì, annulla", yes: true } },
      last: { options: [{ n: 0, actionId: act, label: "Sì, annulla", yes: true }], at: new Date().toISOString() },
    });
    const status = async () => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id)))[0]!.status;
    const fake = fakeOpenAI([ok("Non vedo nulla da confermare qui.")]);
    await say(x.p.id, "sì", "telegram", `tg-${x.p.id}`);
    expect(await status()).toBe("BOOKED");
    expect(fake.calls[0]!.instructions).toContain("NON c'è alcuna conferma esplicita");
    // nella chat dove è nata la domanda lo stesso «sì» annulla
    fakeOpenAI([]);
    const r = await say(x.p.id, "sì", "whatsapp", `wa-${x.p.id}`);
    expect(await status()).toBe("CANCELLED");
    expect(r.plainText.length).toBeGreaterThan(0);
    expect(wa.id).toBeTruthy();
  });

  it("annullamento in chat con un'altra chat aperta: il turno termina (niente attesa su se stesso) e l'altra chat perde le azioni", async () => {
    const x = await booked(402);
    const act = `a-${randomUUID()}`;
    const pending = { command: "p_booking_cancel", args: { bookingId: x.b.id }, createdAt: new Date().toISOString(), label: "Sì, annulla", yes: true };
    await mkChat(x.p.id, "player", "whatsapp", `wa-${x.p.id}`, { pending: { [act]: pending }, last: { options: [{ n: 0, actionId: act, label: "Sì, annulla", yes: true }], at: new Date().toISOString() } });
    const tg = await mkChat(x.p.id, "player", "telegram", `tg-${x.p.id}`, { pending: { b1: pending }, notes: ["resta"] });
    fakeOpenAI([]);
    const done = await Promise.race([say(x.p.id, "sì", "whatsapp", `wa-${x.p.id}`).then(() => "fatto"), sleep(8000).then(() => "bloccato")]);
    expect(done).toBe("fatto");
    expect(Object.keys(agentOf(await chat("telegram", `tg-${x.p.id}`))!.pending)).toEqual([]);
    // nessuna nota per l'altra chat: il turno stesso entra in memoria
    expect(agentOf(await chat("telegram", `tg-${x.p.id}`))!.notes).toEqual(["resta"]);
    expect(tg.id).toBeTruthy();
  });

  it("due messaggi insieme da due canali: due risposte, turni non intrecciati", async () => {
    const p = await w.player();
    const order: string[] = [];
    const step = (label: string, ms: number): Step => async () => {
      order.push(`${label}:start`);
      await sleep(ms);
      order.push(`${label}:end`);
      return { text: `risposta ${label}` };
    };
    fakeOpenAI([step("A", 150), step("B", 10)]);
    const [a, b] = await Promise.all([say(p.id, "uno", "whatsapp", `wa-${p.id}`), say(p.id, "due", "telegram", `tg-${p.id}`)]);
    expect(a.plainText).toBe("risposta A");
    expect(b.plainText).toBe("risposta B");
    expect(order).toEqual(["A:start", "A:end", "B:start", "B:end"]);
  });

  it("avviso su due canali: due messaggi visibili, una sola voce nella memoria del modello", async () => {
    const p = await w.player();
    const wa = `wa-${p.id}`;
    const bookingId = randomUUID();
    const payload = { code: "CC-160", structureName: "Struttura Prova", bookingId };
    await recordNotice({ userId: p.id, role: "player", kind: "player.booked", payload, deliveredOn: { channel: "pwa" } });
    await recordNotice({ userId: p.id, role: "player", kind: "player.booked", payload, deliveredOn: { channel: "whatsapp", externalKey: wa } });
    const pwa = (await chat("pwa", p.id))!;
    const waChat = (await chat("whatsapp", wa))!;
    expect(await msgs(pwa.id)).toBe(1);
    expect(await msgs(waChat.id)).toBe(1);
    const copies = [agentOf(pwa)!, agentOf(waChat)!].flatMap((a) => a.notes).filter((n) => n.includes("Struttura Prova"));
    expect(copies).toHaveLength(1);
    expect((await memory(p.id))!.noticeKeys).toContain(`booked:${bookingId}`);
    // un secondo avviso con la stessa chiave non cambia nulla (nemmeno in memoria)
    await recordNotice({ userId: p.id, role: "player", kind: "player.booked", payload, deliveredOn: { channel: "whatsapp", externalKey: wa } });
    expect(await msgs(waChat.id)).toBe(1);
  });

  it("nota generale letta una volta sola da qualunque chat; nota legata alla chat letta solo lì", async () => {
    const p = await w.player();
    const wa = await mkChat(p.id, "player", "whatsapp", `wa-${p.id}`, { notes: ["NOTA-GENERALE"], chatNotes: ["NOTA-DI-CHAT"] });
    const fake = fakeOpenAI([ok(), ok(), ok()]);
    await say(p.id, "ciao", "pwa");
    expect(fake.calls[0]!.instructions).toContain("NOTA-GENERALE");
    expect(fake.calls[0]!.instructions).not.toContain("NOTA-DI-CHAT");
    expect(agentOf(await chat("whatsapp", `wa-${p.id}`))!.notes).toEqual([]);
    expect(agentOf(await chat("whatsapp", `wa-${p.id}`))!.chatNotes).toEqual(["NOTA-DI-CHAT"]);
    await say(p.id, "ciao", "whatsapp", `wa-${p.id}`);
    expect(fake.calls[1]!.instructions).not.toContain("NOTA-GENERALE");
    expect(fake.calls[1]!.instructions).toContain("NOTA-DI-CHAT");
    await say(p.id, "ancora", "whatsapp", `wa-${p.id}`);
    expect(fake.calls[2]!.instructions).not.toContain("NOTA-DI-CHAT");
    expect(wa.id).toBeTruthy();
  });

  it("conferma di annullamento armata su WhatsApp: un messaggio nell'app non la consuma", async () => {
    const s = await w.structure();
    const g = s.gestoreId;
    await armGestoreConflictConfirmation(g, "whatsapp", `wa-${g}`, { bookingId: randomUUID(), code: "CC-777", reason: "closure" });
    const fake = fakeOpenAI([ok(), ok()]);
    await say(g, "ciao", "pwa", g, "gestore");
    expect(fake.calls[0]!.instructions).not.toContain("CC-777");
    await say(g, "ciao", "whatsapp", `wa-${g}`, "gestore");
    expect(fake.calls[1]!.instructions).toContain("CC-777");
  });

  it("«Altro» toccato su WhatsApp (in attesa del motivo): un messaggio nell'app non consuma la nota", async () => {
    const s = await w.structure();
    const g = s.gestoreId;
    await recordGestoreNote(g, "whatsapp", `wa-${g}`, "(motivo atteso per #CC-778)");
    const fake = fakeOpenAI([ok(), ok()]);
    await say(g, "ciao", "pwa", g, "gestore");
    expect(fake.calls[0]!.instructions).not.toContain("CC-778");
    await say(g, "docce rotte", "whatsapp", `wa-${g}`, "gestore");
    expect(fake.calls[1]!.instructions).toContain("CC-778");
  });

  it("404 sulla conversazione: il nuovo tentativo porta ancora le note non lette", async () => {
    const p = await w.player();
    await mkChat(p.id, "player", "pwa", p.id, { notes: ["NOTA-G"], chatNotes: ["NOTA-C"] });
    const fake = fakeOpenAI([() => ({ fail: { status: 404, message: "Conversation with id 'conv_x' not found." } }), ok()]);
    await say(p.id, "ciao");
    expect(fake.calls[1]!.instructions).toContain("NOTA-G");
    expect(fake.calls[1]!.instructions).toContain("NOTA-C");
    expect(agentOf(await chat("pwa", p.id))!.notes).toEqual([]);
  });

  it("404 che non riguarda la conversazione (modello inesistente): la memoria resta", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([ok(), () => ({ fail: { status: 404, message: "The model `x` does not exist" } })]);
    await say(p.id, "uno");
    await say(p.id, "due");
    expect((await memory(p.id))!.openaiConversationId).toBe(fake.created[0]);
  });

  it("/nuova: memoria azzerata per tutti i canali; messaggi, bozza e azioni delle altre chat restano", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([ok(), ok()]);
    await say(p.id, "ciao", "pwa");
    await say(p.id, "ciao", "telegram", `tg-${p.id}`);
    const old = (await memory(p.id))!.openaiConversationId!;
    expect(fake.created).toEqual([old]);
    const pwa = (await chat("pwa", p.id))!;
    await db.update(schema.conversations).set({ scope: { agent: { proposals: {}, pending: { keep: { command: "p_booking_cancel", args: { bookingId: randomUUID() }, createdAt: new Date().toISOString() } }, notes: ["nota vecchia"], chatNotes: ["di chat"], draft: { date: "2037-06-01" } } } }).where(eq(schema.conversations.id, pwa.id));
    await resetChat({ userId: p.id, role: "player", channel: "telegram", externalKey: `tg-${p.id}`, confirm: true });
    expect((await memory(p.id))!.openaiConversationId).toBeNull();
    expect(sent.deletedConversations).toContain(old);
    // chat dove si è chiesto: messaggi di conferma soltanto, stato azzerato
    const tg = (await chat("telegram", `tg-${p.id}`))!;
    expect(await msgs(tg.id)).toBe(1);
    expect(tg.scope).toBeNull();
    // l'altra chat: messaggi, bozza e azioni intatti; le note generali no (descrivono ciò che la memoria non sa più)
    expect(await msgs(pwa.id)).toBe(2);
    const a = agentOf(await chat("pwa", p.id))!;
    expect(Object.keys(a.pending)).toEqual(["keep"]);
    expect(a.draft).toEqual({ date: "2037-06-01" });
    expect(a.chatNotes).toEqual(["di chat"]);
    expect(a.notes).toEqual([]);
  });

  it("numero WhatsApp che passa da A a B: B non vede nulla di A, la memoria di A resta", async () => {
    const a = await w.player();
    const b = await w.player();
    const key = `wa-${randomUUID()}`;
    fakeOpenAI([ok("Ciao A"), ok("Ciao B")]);
    await say(a.id, "sono A", "whatsapp", key);
    const memA = (await memory(a.id))!.openaiConversationId!;
    const row = (await chat("whatsapp", key))!;
    await setScope(row.id, { notes: ["segreto di A"], draft: { date: "2037-06-01" } });
    await say(b.id, "sono B", "whatsapp", key);
    const after = (await chat("whatsapp", key))!;
    expect(after.userId).toBe(b.id);
    expect(await msgs(after.id)).toBe(2); // solo il messaggio di B e la risposta
    expect(JSON.stringify(after.scope)).not.toContain("segreto di A");
    expect((await memory(a.id))!.openaiConversationId).toBe(memA);
    expect((await memory(b.id))!.openaiConversationId).not.toBe(memA);
    expect(sent.deletedConversations).not.toContain(memA);
  });

  it("memoria da azzerare (recupero account): il primo uso la azzera e cancella la conversazione vecchia", async () => {
    const p = await w.player();
    fakeOpenAI([ok(), ok()]);
    await say(p.id, "ciao");
    const old = (await memory(p.id))!.openaiConversationId!;
    await db.update(schema.agentMemories).set({ resetDue: true }).where(eq(schema.agentMemories.userId, p.id));
    const wa = await mkChat(p.id, "player", "whatsapp", `wa-${p.id}`, { notes: ["vecchia"] });
    await say(p.id, "di nuovo");
    const m = (await memory(p.id))!;
    expect(m.resetDue).toBe(false);
    expect(m.openaiConversationId).not.toBe(old);
    expect(sent.deletedConversations).toContain(old);
    expect(agentOf(await chat("whatsapp", `wa-${p.id}`))!.notes).toEqual([]);
    expect(wa.id).toBeTruthy();
  });

  it("conversazione con 404: memoria buttata e un solo nuovo tentativo con conversazione nuova", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([ok("Primo."), () => ({ fail: { status: 404, message: "Conversation not found" } }), ok("Secondo, nuova.")]);
    await say(p.id, "uno");
    const old = (await memory(p.id))!.openaiConversationId!;
    const r = await say(p.id, "due");
    expect(r.plainText).toBe("Secondo, nuova.");
    expect(fake.created).toHaveLength(2);
    expect(fake.calls[2]!.conversation).toBe(fake.created[1]);
    expect(sent.deletedConversations).toContain(old);
    expect((await memory(p.id))!.openaiConversationId).toBe(fake.created[1]);
  });

  it("errore 400 per tool output mancante dopo che uno strumento è partito: memoria buttata, nessun nuovo tentativo, niente strumenti rieseguiti", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([() => ({ calls: [{ name: "show_access_card" }] }), () => ({ fail: { status: 400, message: "No tool output found for function call call_1." } })]);
    const r = await say(p.id, "mostrami");
    expect(fake.calls).toHaveLength(2);
    expect(r.plainText).toMatch(/problema/i);
    expect((await memory(p.id))!.openaiConversationId).toBeNull();
  });

  it("un errore di rete o 5xx non butta la memoria", async () => {
    const p = await w.player();
    fakeOpenAI([ok(), () => ({ fail: { status: 503, message: "unavailable" } })]);
    await say(p.id, "uno");
    const id = (await memory(p.id))!.openaiConversationId;
    await say(p.id, "due");
    expect((await memory(p.id))!.openaiConversationId).toBe(id);
  });

  it("uscita per MAX_ROUNDS: gli ultimi risultati degli strumenti entrano nella conversazione", async () => {
    const p = await w.player();
    const steps: Step[] = Array.from({ length: MAX_ROUNDS }, () => () => ({ calls: [{ name: "show_access_card" }] }));
    const fake = fakeOpenAI(steps);
    await say(p.id, "continua");
    expect(fake.calls).toHaveLength(MAX_ROUNDS);
    const last = fake.items.at(-1)!;
    expect(last.conversationId).toBe(fake.created[0]);
    expect(last.items[0]).toMatchObject({ type: "function_call_output" });
    expect(last.items[0]!.call_id).toBe(fake.issued.at(-1));
  });

  it("segno del canale: solo al cambio (mai la prima volta), con ruolo di sistema prima del messaggio; vale anche per i turni senza modello", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([ok(), ok(), ok(), ok()]);
    const first = (i: number) => (fake.calls[i]!.input as Array<{ role: string; content: string }>)[0]!;
    await say(p.id, "uno", "pwa");
    await say(p.id, "due", "pwa");
    await say(p.id, "tre", "telegram", `tg-${p.id}`);
    await say(p.id, "quattro", "telegram", `tg-${p.id}`);
    expect(first(0)).toMatchObject({ role: "user", content: "uno" });
    expect(first(1)).toMatchObject({ role: "user", content: "due" });
    expect(first(2).role).toBe("system");
    expect(first(2).content).toContain("Telegram");
    expect((fake.calls[2]!.input as unknown[])[1]).toMatchObject({ role: "user", content: "tre" });
    expect(first(3)).toMatchObject({ role: "user", content: "quattro" });
    expect((await memory(p.id))!.lastChannel).toBe("telegram");
    // turno deterministico (tellModel): il segno entra prima dell'etichetta
    const x = await booked(403);
    const act = `a-${randomUUID()}`;
    const fake2 = fakeOpenAI([ok()]);
    await say(x.p.id, "ciao", "pwa");
    const wa = await mkChat(x.p.id, "player", "whatsapp", `wa-${x.p.id}`, {
      pending: { [act]: { command: "p_booking_cancel", args: { bookingId: x.b.id }, createdAt: new Date().toISOString(), label: "Sì, annulla", yes: true } },
      last: { options: [{ n: 0, actionId: act, label: "Sì, annulla", yes: true }], at: new Date().toISOString() },
    });
    await say(x.p.id, "sì", "whatsapp", `wa-${x.p.id}`);
    const told = fake2.items.at(-1)!.items;
    expect(told[0]).toMatchObject({ role: "system" });
    expect(told[1]).toMatchObject({ role: "user" });
    expect(wa.id).toBeTruthy();
  });

  it("buildInstructions mostra insieme note generali e note di chat", async () => {
    const p = await w.player();
    const conv = await loadConversation("pwa", p.id, { id: p.id, role: "player" });
    conv.scope.notes = ["GEN"];
    conv.scope.chatNotes = ["CHAT"];
    const text = await buildInstructions({ user: { id: p.id, role: "player", name: "Prova", structureIds: [] }, conv, now: new Date(), brand: (await import("../../src/config/env")).brand, authorized: new Set(), channel: "pwa" } as never);
    expect(text).toContain("GEN CHAT");
  });

  it("annullamento/ricerca dalla pagina: azioni ritirate in tutte le chat, nota generale solo nella più recente", async () => {
    const x = await booked(404);
    const pend = { command: "retry_search", args: { bookingId: x.b.id }, createdAt: new Date().toISOString() };
    await mkChat(x.p.id, "player", "whatsapp", `wa-${x.p.id}`, { pending: { a: pend } }, min(new Date(), -60));
    await mkChat(x.p.id, "player", "telegram", `tg-${x.p.id}`, { pending: { b: pend } }, min(new Date(), -10));
    await recordBookingRetried(x.p.id, x.b.id);
    const a = agentOf(await chat("whatsapp", `wa-${x.p.id}`))!;
    const b = agentOf(await chat("telegram", `tg-${x.p.id}`))!;
    expect(a.pending).toEqual({});
    expect(b.pending).toEqual({});
    expect(a.notes).toEqual([]);
    expect(b.notes).toHaveLength(1);
  });

  it("saveMemoryConversation: se la persona è sparita (FK) la conversazione appena creata si cancella e l'errore sale", async () => {
    const ghost = randomUUID();
    await expect(saveMemoryConversation(null, ghost, "player", "conv_orfana_160")).rejects.toThrow();
    expect(sent.deletedConversations).toContain("conv_orfana_160");
  });

  it("dropMemory svuota anche la copia in memoria dello scope in mano a chi chiama", async () => {
    const p = await w.player();
    await db.insert(schema.agentMemories).values({ userId: p.id, role: "player", openaiConversationId: `conv_${randomUUID()}`, noticeKeys: ["booked:x"], lastChannel: "pwa" });
    const scope = { proposals: {}, pending: {}, notes: ["x"], chatNotes: ["y"] };
    await dropMemory(p.id, "player", { scopes: [scope] });
    expect(scope.notes).toEqual([]);
    expect(scope.chatNotes).toEqual(["y"]);
    expect(await memory(p.id)).toMatchObject({ openaiConversationId: null, noticeKeys: [], lastChannel: null });
  });

  it("una lettura fuori coda non innesca il drop; solo dentro la coda", async () => {
    const p = await w.player();
    await db.insert(schema.agentMemories).values({ userId: p.id, role: "player", openaiConversationId: `conv_${randomUUID()}`, resetDue: true });
    expect((await loadMemory(p.id, "player")).openaiConversationId).toBeNull();
    expect((await memory(p.id))!.resetDue).toBe(true);
    await loadMemory(p.id, "player", { drop: true });
    expect((await memory(p.id))!.resetDue).toBe(false);
  });

  it("cancellazione OpenAI non confermata: l'id resta in elenco e il job lo ritenta finché riesce", async () => {
    const p = await w.player();
    const id = `conv_${randomUUID()}`;
    const listed = async () => (await db.select().from(schema.openaiDeletions).where(eq(schema.openaiDeletions.openaiId, id))).length;
    await db.insert(schema.agentMemories).values({ userId: p.id, role: "player", openaiConversationId: id });
    const spy = vi.spyOn(provider, "deleteConversation").mockResolvedValue(false);
    try {
      await dropMemory(p.id, "player"); // la persona non ha nessuna chat: l'id non si perde lo stesso
      expect((await memory(p.id))!.openaiConversationId).toBeNull();
      expect(await listed()).toBe(1);
      expect(await drainDeletions(50, [id])).toBe(0);
      expect(await listed()).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(await drainDeletions(50, [id])).toBe(1);
    expect(await listed()).toBe(0);
    expect(sent.deletedConversations).toContain(id);
  });

  it("le cancellazioni in elenco vanno a gruppi", async () => {
    const ids = Array.from({ length: 3 }, () => `conv_${randomUUID()}`);
    await listForDeletion(db, ids);
    expect(await drainDeletions(2, ids)).toBe(2);
    expect(await drainDeletions(2, ids)).toBe(1);
  });

  it("recupero di un account mai provato: un turno ancora in corso non riporta messaggi, stato o memoria; ciò che arriva dopo resta", async () => {
    const p = await w.player();
    // il secondo passo è la revisione della sessione chiusa (classificatore), non un turno
    const fake = fakeOpenAI([ok("Ciao, vecchio!"), ok("{}"), ok("Ciao, titolare!")]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const blocker = enqueue(personKey(p.id), () => gate);
    const before = say(p.id, "sono chi lo aveva registrato");
    const wiped = wipeRecoveredAccount(p.id);
    const after = say(p.id, "sono il titolare");
    release();
    await Promise.all([blocker, before, wiped, after]);
    const c = (await chat("pwa", p.id))!;
    const texts = (await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, c.id))).map((m) => m.text);
    expect(texts.sort()).toEqual(["Ciao, titolare!", "sono il titolare"]);
    expect(fake.calls[2]!.conversation).toBe(fake.created[1]); // memoria nuova
    expect(sent.deletedConversations).toContain(fake.created[0]);
    const sessions = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.conversationId, c.id));
    expect(sessions.map((s) => s.endReason).sort()).toEqual([null, "reset"].sort());
  });

  it("deleteConversation: 404 conta come cancellata, altri errori no", async () => {
    const real = await (await import("vitest")).vi.importActual<typeof import("../../src/metering/providers/openai")>("../../src/metering/providers/openai");
    real.setOpenAIClient({ conversations: { delete: async () => { throw Object.assign(new Error("not found"), { status: 404 }); } } } as never);
    expect(await real.deleteConversation("c1")).toBe(true);
    real.setOpenAIClient({ conversations: { delete: async () => { throw Object.assign(new Error("boom"), { status: 500 }); } } } as never);
    expect(await real.deleteConversation("c1")).toBe(false);
    real.setOpenAIClient({ conversations: { delete: async () => ({}) } } as never);
    expect(await real.deleteConversation("c1")).toBe(true);
    real.setOpenAIClient(null);
  });

  it("migrazione 0046: tiene la conversazione della chat più recente, svuota la colonna di quella tenuta, porta cleanupDue", async () => {
    const sqlText = readFileSync(join(__dirname, "../../src/db/migrations/0046_shared_memory.sql"), "utf8");
    const stmts = sqlText.split("--> statement-breakpoint").filter((x) => /^\s*(--[^\n]*\n)*\s*(INSERT INTO "agent_memories"|UPDATE "conversations")/i.test(x));
    expect(stmts).toHaveLength(3);
    const u1 = randomUUID();
    const u2 = randomUUID();
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`drop table if exists tmp_conv_160`);
    await db.execute(sql`drop table if exists tmp_mem_160`);
    await db.execute(sql`create table tmp_conv_160 (id serial primary key, user_id uuid, role text, openai_conversation_id text, scope jsonb, last_activity_at timestamptz)`);
    await db.execute(sql`create table tmp_mem_160 (user_id uuid, role text, openai_conversation_id text, cleanup_due boolean not null default false)`);
    await db.execute(sql`insert into tmp_conv_160 (user_id, role, openai_conversation_id, scope, last_activity_at) values
      (${u1}, 'player', 'vecchia', null, '2026-01-01'),
      (${u1}, 'player', 'recente', '{"agent":{"cleanupDue":true,"notes":[]}}', '2026-06-01'),
      (${u1}, 'player', null, null, '2026-09-01'),
      (${u2}, 'gestore', null, '{"agent":{"cleanupDue":true}}', '2026-06-01')`);
    for (const st of stmts) await db.execute(sql.raw(st.replaceAll('"conversations"', "tmp_conv_160").replaceAll('"agent_memories"', "tmp_mem_160")));
    const mem = (await db.execute(sql`select user_id, role, openai_conversation_id, cleanup_due from tmp_mem_160 order by role`)).rows as Array<{ user_id: string; role: string; openai_conversation_id: string | null; cleanup_due: boolean }>;
    const conv = (await db.execute(sql`select openai_conversation_id as o, scope from tmp_conv_160 order by id`)).rows as Array<{ o: string | null; scope: unknown }>;
    await db.execute(sql`drop table tmp_conv_160`);
    await db.execute(sql`drop table tmp_mem_160`);
    expect(mem).toEqual([
      { user_id: u2, role: "gestore", openai_conversation_id: null, cleanup_due: true },
      { user_id: u1, role: "player", openai_conversation_id: "recente", cleanup_due: true },
    ]);
    expect(conv.map((c) => c.o)).toEqual(["vecchia", null, null, null]); // la tenuta si svuota, le altre restano da cancellare
    expect(JSON.stringify(conv[1]!.scope)).not.toContain("cleanupDue");
  });
});
