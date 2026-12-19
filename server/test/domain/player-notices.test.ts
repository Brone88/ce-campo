import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatWidget } from "@cecampo/shared";
import { World, answer, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, optionState, outbox, resetConfig, schema, search, slot } from "./helpers";
import { acceptAlternative, declineOption, recordExternalEvent, reportConflict, sweepExpiredConflicts } from "../../src/domain";
import { recordConflictClosed } from "../../src/agent/orchestrator";
import { recordNotice } from "../../src/agent/orchestrator";
import { handleTurn } from "../../src/agent";
import { loadConversation } from "../../src/agent/state";
import { flushPlayerNotices, processRow } from "../../src/channels/dispatcher";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { sent } from "../fakes/providers";
import { legacyReportConflict } from "./legacy-conflict";

type Step = (params: { input: unknown }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };
interface Item {
  role: string;
  content: string;
}

/** Client OpenAI finto al confine del provider: registra le chiamate di `conversations.items.create` e consuma lo script dei giri. */
function fakeOpenAI(script: Step[] = []) {
  const itemCalls: Array<{ conversationId: string; items: Item[]; firstId: string }> = [];
  let n = 0;
  setOpenAIClient({
    conversations: {
      create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }),
      items: {
        create: async (conversationId: string, params: { items: Item[] }) => {
          const firstId = `item_${Math.random().toString(36).slice(2, 10)}`;
          itemCalls.push({ conversationId, items: params.items, firstId });
          return { data: [], first_id: firstId };
        },
      },
    },
    responses: {
      create: async (params: { input: unknown }) => {
        const step = script.shift();
        if (!step) throw new Error("fake model: script exhausted");
        const r = step(params);
        return {
          id: `resp_fake_${Math.random().toString(36).slice(2, 10)}`,
          output: (r.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${++n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
          output_text: r.text ?? "",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
  return { itemCalls };
}

const cards = (widgets: ChatWidget[]) => widgets.filter((w): w is Extract<ChatWidget, { type: "result_card" }> => w.type === "result_card");

describe.skipIf(!hasDb)("avvisi del giocatore nella cronologia delle chat (Trello #60)", () => {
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

  /** Il giocatore ha anche una chat WhatsApp già avviata (e il numero collegato, dove l'avviso parte dal dispatcher). */
  async function withWhatsApp(userId: string) {
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    await db.insert(schema.channelLinks).values({ userId, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    const conv = await loadConversation("whatsapp", phone, { id: userId, role: "player" });
    return { phone, convId: conv.id };
  }
  /** La memoria unica del Joker del giocatore (D76): la conversazione OpenAI che le sue chat condividono. */
  const setMemory = (userId: string, openaiId: string) =>
    db.insert(schema.agentMemories).values({ userId, role: "player", openaiConversationId: openaiId }).onConflictDoUpdate({ target: [schema.agentMemories.userId, schema.agentMemories.role], set: { openaiConversationId: openaiId } });
  const messagesOf = (convId: string) => db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId)).orderBy(schema.chatMessages.createdAt);
  const pwaOf = async (userId: string) => {
    const [c] = await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, "pwa"), eq(schema.conversations.externalKey, userId)));
    return c;
  };
  const scopeOf = (c: { scope: unknown } | undefined) => (c!.scope as { agent: { pending: Record<string, { command: string }>; notes: string[]; noticeKeys?: string[]; last?: { options: Array<{ yes?: boolean }> } } }).agent;
  const dispatch = async (kind: string, userId: string, attempts = 1) => {
    const [row] = await outbox({ kind, userId });
    expect(row).toBeTruthy();
    await processRow({ ...row!, attempts });
    await flushPlayerNotices();
  };

  async function offer(day: number) {
    const w2 = new World();
    afterAllCleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const s2 = await w2.structure();
    const f2 = await w2.field(s2.id);
    const p = await w2.player({ order: [f1.id, f2.id] });
    const start = slot(day);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    expect(opt.state).toBe("available");
    return { p, sr, opt, s2, f2, wa: await withWhatsApp(p.id) };
  }
  const afterAllCleanups: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const c of afterAllCleanups) await c();
  });

  /** Ricerca su una sola struttura, come la crea la chat quando il giocatore la nomina (Trello #58): il resto del catalogo è escluso. */
  async function bookedOnlyHere(day: number) {
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const others = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id).filter((id) => id !== s.id);
    const b = (await bookingOfSearch((await search(p.id, start, { orderedStructureIds: [s.id], excludedStructureIds: others })).id))!;
    return { s, f, p, b, wa: await withWhatsApp(p.id) };
  }

  async function booked(day: number) {
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    return { s, f, p, b, wa: await withWhatsApp(p.id) };
  }

  it("player.option_available: un solo messaggio nella PWA con la sola scheda e i pulsanti Sì/No; «sì» scritto lo accetta", async () => {
    const x = await offer(80);
    fakeOpenAI([() => ({ calls: [{ name: "answer_option", args: { option_id: x.opt.id, answer: "accept" } }] }), () => ({ text: "Fatto." })]);
    await dispatch("player.option_available", x.p.id);
    const pwa = await pwaOf(x.p.id);
    const [msg] = await messagesOf(pwa!.id);
    expect(msg).toMatchObject({ role: "assistant", text: "Vuoi prenotare?" });
    const ws = msg!.widgets as ChatWidget[];
    expect(cards(ws)).toHaveLength(1);
    expect(cards(ws)[0]).toMatchObject({ state: "available", title: x.s2.name, refs: { optionId: x.opt.id } });
    expect(cards(ws)[0]!.actions!.map((a) => a.label)).toEqual(["Sì, prenota", "No, continua"]);
    expect(Object.values(scopeOf(pwa).pending).map((p) => p.command).sort()).toEqual(["option_accept", "option_decline"]);
    // un «sì» dopo l'avviso conferma l'unica azione «sì»
    expect(scopeOf(pwa).last!.options.filter((o) => o.yes)).toHaveLength(1);
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sì" } });
    expect(await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.f2.id))).toHaveLength(1);
  });

  it("player.option_available: anche nella chat WhatsApp esistente, solo testo, e il dispatcher non invia un secondo messaggio", async () => {
    const x = await offer(81);
    fakeOpenAI();
    await dispatch("player.option_available", x.p.id);
    const msgs = await messagesOf(x.wa.convId);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ role: "assistant", widgets: [] });
    expect(msgs[0]!.text).toContain("Ho trovato un campo libero!");
    expect(sent.whatsapp.filter((m) => m.to === x.wa.phone)).toHaveLength(1);
    // la chat WhatsApp non ha opzioni numerate: solo le azioni silenziose «sì» (prenota) / «no» (continua), mai stampate
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, x.wa.convId));
    expect(scopeOf(c).last).toEqual({ options: [expect.objectContaining({ n: 0, silent: true, yes: true, label: "Sì, prenota" }), expect.objectContaining({ n: 0, silent: true, no: true, label: "No, continua" })] });
    expect(Object.values(scopeOf(c).pending).map((p) => p.command).sort()).toEqual(["option_accept", "option_decline"]);
    expect((c!.scope as { agent: { lastNotice: unknown } }).agent.lastNotice).toMatchObject({ kind: "player.option_available", searchId: x.sr.id, optionId: x.opt.id });
  });

  it("player.booked: scheda «prenotato» nella PWA e testo in WhatsApp; un nuovo tentativo non duplica", async () => {
    const x = await booked(82);
    fakeOpenAI();
    await dispatch("player.booked", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const [msg] = await messagesOf(pwa.id);
    expect(msg).toMatchObject({ role: "assistant", text: "Prenotazione effettuata" });
    expect(cards(msg!.widgets as ChatWidget[])[0]).toMatchObject({ state: "booked", refs: { bookingId: x.b.id } });
    const wa = await messagesOf(x.wa.convId);
    expect(wa).toHaveLength(1);
    expect(wa[0]!.text).toContain("Campo prenotato!");
    expect(wa[0]!.widgets).toEqual([]);
    // secondo tentativo della stessa riga: nessuna riscrittura (push e cronologia solo al primo)
    await dispatch("player.booked", x.p.id, 2);
    expect(await messagesOf(pwa.id)).toHaveLength(1);
    expect(await messagesOf(x.wa.convId)).toHaveLength(1);
    // anche una consegna ripetuta al primo tentativo è assorbita dalla chiave booked:<id>
    await dispatch("player.booked", x.p.id, 1);
    expect(await messagesOf(pwa.id)).toHaveLength(1);
    expect(scopeOf(await pwaOf(x.p.id)).noticeKeys).toEqual([`booked:${x.b.id}`]);
  });

  it("una prenotazione già mostrata in chat (chiave presente) non si ripete; l'altra chat la riceve", async () => {
    const x = await offer(83);
    fakeOpenAI();
    await dispatch("player.option_available", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const msgs = await messagesOf(pwa.id);
    const yes = cards(msgs[0]!.widgets as ChatWidget[])[0]!.actions![0]!;
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { actionId: yes.id } });
    const before = (await messagesOf(pwa.id)).length;
    expect(scopeOf(await pwaOf(x.p.id)).noticeKeys?.some((k) => k.startsWith("booked:"))).toBe(true);
    await dispatch("player.booked", x.p.id);
    expect(await messagesOf(pwa.id)).toHaveLength(before);
    // la chat WhatsApp non l'aveva vista: la riceve (solo testo)
    const wa = await messagesOf(x.wa.convId);
    expect(wa.some((m) => m.text?.includes("Campo prenotato!"))).toBe(true);
  });

  it("player.search_exhausted: le schede della ricerca chiusa e la proposta; la chiave exhausted:<id> è registrata", async () => {
    const w2 = new World();
    afterAllCleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const f = await w2.field(s.id);
    const p = await w2.player({ order: [f.id] });
    const wa = await withWhatsApp(p.id);
    const start = slot(84);
    const sr = await search(p.id, start);
    await answer(s, f.id, start, "no");
    fakeOpenAI();
    await dispatch("player.search_exhausted", p.id);
    const pwa = (await pwaOf(p.id))!;
    const [msg] = await messagesOf(pwa.id);
    expect(msg!.text).toMatch(/^.*Vuoi riprovare con un altro orario\?$/);
    expect(msg!.text).not.toContain("Nessuna disponibilità");
    expect(cards(msg!.widgets as ChatWidget[])[0]).toMatchObject({ state: "unavailable", title: s.name });
    expect(scopeOf(pwa).noticeKeys).toEqual([`exhausted:${sr.id}`]);
    expect(await messagesOf(wa.convId)).toHaveLength(1);
    expect(sent.whatsapp.filter((m) => m.to === wa.phone)).toHaveLength(1);
  });

  it("player.conflict (S3b) su una sola struttura: annullata subito, motivo e nessuna offerta di un altro campo", async () => {
    const x = await bookedOnlyHere(85);
    await reportConflict({ bookingId: x.b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(x.s.gestoreId) });
    const [row] = await outbox({ kind: "player.conflict", userId: x.p.id });
    expect(row!.payload).toMatchObject({ stage: "cancelled", alternatives: 0, retryOffer: false, searchStructures: [] });
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const [msg] = await messagesOf(pwa.id);
    // motivo nella scheda, niente bolla, niente domanda né pulsanti
    expect(msg!.text).toBeNull();
    const card = cards(msg!.widgets as ChatWidget[])[0]!;
    expect(card).toMatchObject({ state: "unavailable", statusLabel: "Annullata dalla struttura", note: "Motivo: Campo allagato" });
    expect(card.question).toBeUndefined();
    expect(card.actions ?? []).toEqual([]);
    expect(Object.values(scopeOf(pwa).pending)).toEqual([]);
    const [closed] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id));
    expect(closed).toMatchObject({ status: "CANCELLED", cancelReason: "structure" });
    const wa = await messagesOf(x.wa.convId);
    expect(wa).toHaveLength(1);
    expect(wa[0]!.text).toBe("Mi dispiace, la struttura ha annullato la tua prenotazione #" + x.b.code.replace(/^#/, "") + ".\nMotivo: Campo allagato");
  });

  /** Segnalazione vera (S3b) su una prenotazione la cui ricerca aveva altre strutture: annullata, con l'offerta «cerca un altro campo». */
  async function cancelledWithOffer(day: number) {
    const x = await conflictWithAlternative(day, true);
    return x;
  }

  it("player.conflict (S3b) con altre strutture: offerta «Vuoi che cerchi un altro campo alla stessa ora?» con pulsanti in PWA e «sì» silenzioso in WhatsApp", async () => {
    const x = await cancelledWithOffer(103);
    const wa = await withWhatsApp(x.p.id);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const [msg] = await messagesOf(pwa.id);
    expect(msg!.text).toBeNull();
    const card = cards(msg!.widgets as ChatWidget[])[0]!;
    expect(card).toMatchObject({ state: "unavailable", statusLabel: "Annullata dalla struttura", note: "Motivo: Già occupato", question: "Vuoi che cerchi un altro campo alla stessa ora?" });
    const acts = card.actions ?? [];
    expect((msg!.widgets as ChatWidget[]).some((wd) => wd.type === "actions")).toBe(false);
    expect(acts.map((a) => [a.label, a.action.type === "command" ? a.action.command : ""])).toEqual([["Cerca un altro campo", "retry_search"], ["No, grazie", "retry_skip"]]);
    expect((await messagesOf(wa.convId))[0]!.text).toContain("Vuoi che cerchi un altro campo alla stessa ora? Dimmi sì e parto.");
  });

  it("«Cerca un altro campo» (PWA): nuova ricerca per lo stesso orario con le altre strutture, una sola volta", async () => {
    const x = await cancelledWithOffer(104);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const acts = (await messagesOf(pwa.id))[0]!.widgets as ChatWidget[];
    const yes = cards(acts)[0]!.actions!.find((a) => a.label === "Cerca un altro campo")!;
    const r = await turn(x.p.id, { actionId: yes.id });
    expect(r.messages.length).toBeGreaterThan(0);
    const started = (await db.select().from(schema.searches).where(and(eq(schema.searches.userId, x.p.id), eq(schema.searches.startAt, x.b.startAt)))).find((r) => r.id !== x.b.searchId);
    expect(started).toBeTruthy();
    const opts = await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, started!.id));
    expect([...new Set(opts.map((o) => o.structureId))]).toEqual([x.s2.id]);
    expect(Object.values(scopeOf(await pwaOf(x.p.id)).pending).filter((a) => a.command.startsWith("retry_"))).toEqual([]);
  });

  it("«sì» scritto su WhatsApp dopo l'annullamento: il modello chiama retry_search e parte la ricerca", async () => {
    const x = await cancelledWithOffer(105);
    const wa = await withWhatsApp(x.p.id);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const sc = scopeOf((await db.select().from(schema.conversations).where(eq(schema.conversations.id, wa.convId)).then((r) => r[0])) as { scope: unknown });
    expect(sc.last?.options).toEqual([expect.objectContaining({ yes: true, silent: true, label: "Cerca un altro campo" })]);
    expect((await messagesOf(wa.convId))[0]!.text).toContain("Vuoi che cerchi un altro campo alla stessa ora? Dimmi sì e parto.");
    fakeOpenAI([() => ({ calls: [{ name: "retry_search", args: { booking: x.b.id } }] }), () => ({ text: "Cerco." })]);
    await turn(x.p.id, { text: "sì" }, "whatsapp", wa.phone);
    const found = await db.select().from(schema.searches).where(and(eq(schema.searches.userId, x.p.id), eq(schema.searches.startAt, x.b.startAt)));
    expect(found.length).toBe(2);
    // senza il sì il tool non parte
    const y = await cancelledWithOffer(106);
    const wb = await withWhatsApp(y.p.id);
    fakeOpenAI([() => ({ calls: [{ name: "retry_search", args: { booking: y.b.id } }] }), () => ({ text: "Mi serve il sì." })]);
    await turn(y.p.id, { text: "boh" }, "whatsapp", wb.phone);
    expect((await db.select().from(schema.searches).where(and(eq(schema.searches.userId, y.p.id), eq(schema.searches.startAt, y.b.startAt)))).length).toBe(1);
  });

  it("player.conflict (righe esistenti, con alternative) su WhatsApp: azioni silenziose «sì»/«no»; un «no» scritto passa dal modello e annulla senza codice (decline_alternatives)", async () => {
    const x = await conflictWithAlternative(107);
    const wa = await withWhatsApp(x.p.id);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, wa.convId));
    expect(scopeOf(conv).last!.options).toEqual([expect.objectContaining({ silent: true, yes: true, label: "Sì, cerca" }), expect.objectContaining({ silent: true, no: true, label: "No, grazie" })]);
    expect(Object.values(scopeOf(conv).pending).map((a) => a.command).sort()).toEqual(["alt_decline", "alt_request"]);
    expect((conv!.scope as { agent: { lastNotice: unknown } }).agent.lastNotice).toMatchObject({ kind: "player.conflict", bookingId: x.b.id });
    fakeOpenAI([() => ({ calls: [{ name: "decline_alternatives", args: {} }] }), () => ({ text: "Ok." })]);
    await turn(x.p.id, { text: "no" }, "whatsapp", wa.phone);
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
  });

  it("«Sì, cerca» su un vecchio avviso di una prenotazione annullata dalla struttura: non più disponibile (l'offerta è «cerca un altro campo»)", async () => {
    const x = await bookedOnlyHere(86);
    await reportConflict({ bookingId: x.b.id, reason: "already_busy", actor: gestoreActor(x.s.gestoreId) });
    fakeOpenAI();
    const r = await handleTurn({
      userId: x.p.id,
      role: "player",
      channel: "whatsapp",
      externalKey: x.wa.phone,
      input: { tap: { label: "Sì, cerca", command: "alt_request", args: { bookingId: x.b.id }, idempotencyKey: "pcf-none-1" } },
    });
    // annullata subito dalla struttura (D27): l'azione è quella dell'offerta «cerca un altro campo», non il vecchio «Sì, cerca»
    expect(r.plainText).toContain("Questa azione non è più disponibile.");
    expect(r.plainText).not.toContain("Vuoi riprovare con un altro orario?");
  });

  it("la memoria del modello: addConversationItems nell'operazione del dispatcher, col testo completo; senza conversazione OpenAI finisce nelle note", async () => {
    const x = await booked(86);
    await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s.gestoreId) });
    const fake = fakeOpenAI();
    // la memoria del Joker è una sola, con una conversazione OpenAI: la condividono la chat PWA e quella WhatsApp
    await setMemory(x.p.id, "conv_existing_pwa");
    const [row] = await outbox({ kind: "player.conflict", userId: x.p.id });
    await processRow({ ...row!, attempts: 1 });
    await flushPlayerNotices();
    expect(fake.itemCalls).toHaveLength(1);
    expect(fake.itemCalls[0]!.conversationId).toBe("conv_existing_pwa");
    const text = fake.itemCalls[0]!.items[0]!.content;
    expect(fake.itemCalls[0]!.items[0]!.role).toBe("assistant");
    expect(text).toContain(x.s.name);
    expect(text).toContain(x.f.name);
    expect(text).toContain(`#${x.b.code.replace(/^#/, "")}`);
    expect(text).toContain("Chiusura");
    // misurata sull'operazione dell'invio del dispatcher (quella del payload), mai su una conversation_free
    const opId = (row!.payload as { operationId?: string }).operationId;
    expect(opId).toBeTruthy();
    const usage = await db.select().from(schema.usageEvents).where(like(schema.usageEvents.providerRef, `items:conv_existing_pwa:${fake.itemCalls[0]!.firstId}`));
    expect(usage).toHaveLength(1);
    expect(usage[0]!.operationId).toBe(opId);
    const free = await db.select().from(schema.operations).where(and(eq(schema.operations.userId, x.p.id), eq(schema.operations.type, "conversation_free")));
    expect(free).toHaveLength(0);
    // l'avviso è nella cronologia di entrambe le chat, ma al modello è raccontato una volta sola: nessuna nota nella chat WhatsApp
    const [wa] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, x.wa.convId));
    expect(scopeOf(wa).notes).toEqual([]);
    expect(await messagesOf(x.wa.convId)).toHaveLength(1);
    const [mem] = await db.select().from(schema.agentMemories).where(eq(schema.agentMemories.userId, x.p.id));
    expect(mem!.noticeKeys.length).toBeGreaterThan(0);
  });

  it("una chat PWA con altro ruolo non viene toccata né azzerata", async () => {
    const x = await booked(87);
    fakeOpenAI();
    // la riga PWA di questo utente risulta di un gestore (stato anomalo): si salta, senza azzerare
    const conv = await loadConversation("pwa", x.p.id, { id: x.p.id, role: "player" });
    await db.update(schema.conversations).set({ role: "gestore", scope: { agent: { proposals: {}, pending: {}, notes: ["keep"] } } }).where(eq(schema.conversations.id, conv.id));
    await dispatch("player.booked", x.p.id);
    const row = (await pwaOf(x.p.id))!;
    expect(row.role).toBe("gestore");
    expect(scopeOf(row).notes).toEqual(["keep"]);
    expect(await messagesOf(row.id)).toHaveLength(0);
  });

  it("un utente gestore (ruolo vero nel DB) non produce nulla: nessuna chat creata", async () => {
    const s = await w.structure();
    fakeOpenAI();
    await recordNotice({ userId: s.gestoreId, role: "player", kind: "player.booked", payload: { code: "CC-9", structureName: "X", bookingId: randomUUID() }, deliveredOn: { channel: "pwa" } });
    expect(await pwaOf(s.gestoreId)).toBeUndefined();
  });

  it("option_available già decisa (rifiutata prima dell'avviso): nessun messaggio, nota o memoria", async () => {
    const x = await offer(88);
    const fake = fakeOpenAI();
    await declineOption(x.sr.id, x.opt.id, { userId: x.p.id });
    await dispatch("player.option_available", x.p.id);
    const pwa = await pwaOf(x.p.id);
    if (pwa) {
      expect(await messagesOf(pwa.id)).toHaveLength(0);
      expect(pwa.scope).toBeNull();
    }
    expect(await messagesOf(x.wa.convId)).toHaveLength(0);
    expect(fake.itemCalls).toHaveLength(0);
  });

  it("un avviso senza azioni azzera le opzioni numerate: un «sì» non conferma più una proposta più vecchia", async () => {
    const x = await offer(89);
    fakeOpenAI();
    await dispatch("player.option_available", x.p.id);
    expect(scopeOf(await pwaOf(x.p.id)).last!.options.some((o) => o.yes)).toBe(true);
    await recordNotice({ userId: x.p.id, role: "player", kind: "player.booked", payload: { code: "CC-9", structureName: "X", bookingId: randomUUID() }, deliveredOn: { channel: "pwa" } });
    expect(scopeOf(await pwaOf(x.p.id)).last!.options).toEqual([]);
  });

  it("conversazione OpenAI ma nessuna operazione del dispatcher: niente scrittura in OpenAI, il testo va nelle note", async () => {
    const x = await booked(90);
    const fake = fakeOpenAI();
    const conv = await loadConversation("pwa", x.p.id, { id: x.p.id, role: "player" });
    await setMemory(x.p.id, "conv_no_ctx");
    await recordNotice({ userId: x.p.id, role: "player", kind: "player.booked", payload: { code: x.b.code, structureName: x.s.name, bookingId: x.b.id }, deliveredOn: { channel: "pwa" } });
    expect(fake.itemCalls).toHaveLength(0);
    expect(scopeOf(await pwaOf(x.p.id)).notes.some((n) => n.includes(x.s.name))).toBe(true);
  });

  it("scrittura in memoria fallita: il testo finisce comunque nelle note", async () => {
    const x = await booked(91);
    fakeOpenAI();
    setOpenAIClient({ conversations: { items: { create: async () => { throw new Error("items down"); } } } } as never);
    const conv = await loadConversation("pwa", x.p.id, { id: x.p.id, role: "player" });
    await setMemory(x.p.id, "conv_down");
    await dispatch("player.booked", x.p.id);
    expect(scopeOf(await pwaOf(x.p.id)).notes.some((n) => n.includes(x.s.name))).toBe(true);
  });

  it("exhausted: l'ultimo rifiuto in chat chiude la ricerca e l'avviso non si ripete nella stessa chat PWA", async () => {
    const w2 = new World();
    afterAllCleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const s2 = await w2.structure();
    const f2 = await w2.field(s2.id);
    const p = await w2.player({ order: [f1.id, f2.id] });
    const start = slot(92);
    const sr = await search(p.id, start);
    await answer(s1, f1.id, start, "no");
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    fakeOpenAI();
    await dispatch("player.option_available", p.id);
    const pwa = (await pwaOf(p.id))!;
    const msgs = await messagesOf(pwa.id);
    const no = cards(msgs[0]!.widgets as ChatWidget[])[0]!.actions!.find((a) => a.label === "No, continua")!;
    await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { actionId: no.id } });
    expect(scopeOf(await pwaOf(p.id)).noticeKeys).toContain(`exhausted:${sr.id}`);
    expect(opt.id).toBeTruthy();
    const before = (await messagesOf(pwa.id)).length;
    await dispatch("player.search_exhausted", p.id);
    expect(await messagesOf(pwa.id)).toHaveLength(before);
  });

  it("alternativa accettata in chat: booked:<nuova> è registrata, l'avviso non si ripete e i pulsanti del conflitto escono", async () => {
    const w2 = new World();
    afterAllCleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const s2 = await w2.structure();
    const f1 = await w2.field(s1.id, { priceCents: 10000 });
    const f2 = await w2.field(s2.id, { priceCents: 9000 });
    const start = slot(93, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w2.player({ order: [f1.id, f2.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await legacyReportConflict({ bookingId: b.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId) });
    fakeOpenAI();
    await dispatch("player.conflict", p.id);
    const pwa = (await pwaOf(p.id))!;
    // con un'altra struttura nella ricerca l'avviso chiede «cerco un'alternativa?» con «Sì, cerca» / «No»
    const conflictMsg = (await messagesOf(pwa.id))[0]!;
    expect(conflictMsg.text).toBeNull();
    expect(cards(conflictMsg.widgets as ChatWidget[])[0]).toMatchObject({ state: "conflict", note: "Motivo: Già occupato", question: expect.stringContaining("Vuoi che cerchi un'alternativa con gli stessi vincoli?") });
    expect(cards(conflictMsg.widgets as ChatWidget[])[0]!.actions!.map((a) => [a.label, a.action.type])).toEqual([["Sì, cerca", "command"], ["No, grazie", "command"]]);
    const yes = cards((await messagesOf(pwa.id))[0]!.widgets as ChatWidget[])[0]!.actions!.find((a) => a.label === "Sì, cerca")!;
    await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { actionId: yes.id } });
    // «Sì, cerca» è fatta: i pulsanti dell'avviso escono da pending
    expect(Object.values(scopeOf(await pwaOf(p.id)).pending).some((a) => a.command === "alt_request")).toBe(false);
    // nessuna scheda offre «Mantieni e contatta assistenza»; sotto l'elenco c'è «Annulla la prenotazione»
    const shown = (await messagesOf(pwa.id)).map((m) => JSON.stringify(m.widgets)).join("");
    expect(shown).not.toContain("Mantieni e contatta assistenza");
    expect(shown).toContain("Annulla la prenotazione");
    const pend = scopeOf(await pwaOf(p.id)).pending;
    const accept = Object.entries(pend).find(([, a]) => a.command === "alt_accept");
    expect(accept).toBeTruthy();
    await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { actionId: accept![0] } });
    const [nb] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f2.id));
    expect(scopeOf(await pwaOf(p.id)).noticeKeys).toContain(`booked:${nb!.id}`);
    const before = (await messagesOf(pwa.id)).length;
    await dispatch("player.booked", p.id);
    const rows = await outbox({ kind: "player.booked", userId: p.id, bookingId: nb!.id });
    await processRow({ ...rows[0]!, attempts: 1 });
    await flushPlayerNotices();
    const after = await messagesOf(pwa.id);
    expect(after.filter((m) => m.text === "Prenotazione effettuata" && JSON.stringify(m.widgets).includes(nb!.id))).toHaveLength(0);
    expect(after.length).toBeGreaterThanOrEqual(before);
  });

  /** Problema segnalato con un'alternativa vera (due strutture delegate), avviso già in chat PWA. */
  async function conflictWithAlternative(day: number, fresh = false) {
    const w2 = new World();
    afterAllCleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const s2 = await w2.structure();
    const f1 = await w2.field(s1.id, { priceCents: 10000 });
    const f2 = await w2.field(s2.id, { priceCents: 9000 });
    const start = slot(day, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w2.player({ order: [f1.id, f2.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await (fresh ? reportConflict : legacyReportConflict)({ bookingId: b.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId) });
    return { p, b, s1, s2, f1, f2 };
  }
  const closedState = async (bookingId: string) => {
    const [bk] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId));
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, bookingId));
    return { booking: bk!.status, conflict: cf!.status };
  };
  const RETRY = "Prenotazione annullata. Vuoi riprovare con un altro orario?";
  const turn = (userId: string, input: Parameters<typeof handleTurn>[0]["input"], channel: "pwa" | "whatsapp" | "telegram" = "pwa", externalKey = userId) =>
    handleTurn({ userId, role: "player", channel, externalKey, input });

  it("«Sì, cerca» → schede con la sola autorizzazione e «Annulla la prenotazione» sotto l'elenco; il pulsante chiude la prenotazione", async () => {
    const x = await conflictWithAlternative(94);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const yes = cards((await messagesOf(pwa.id))[0]!.widgets as ChatWidget[])[0]!.actions!.find((a) => a.label === "Sì, cerca")!;
    const r1 = await turn(x.p.id, { actionId: yes.id });
    const alt = r1.messages.flatMap((m) => m.widgets ?? []);
    const altCard = cards(alt).find((c) => c.refs?.fieldId === x.f2.id)!;
    expect(altCard.actions!.map((a) => a.label)).toEqual(["Autorizza questa alternativa"]);
    const decline = alt.flatMap((wd) => (wd.type === "actions" ? wd.actions : [])).find((a) => a.label === "Annulla la prenotazione")!;
    expect(decline).toMatchObject({ variant: "ghost" });
    expect(JSON.stringify(alt)).not.toContain("Mantieni e contatta assistenza");
    // WhatsApp/Telegram: l'ultima opzione numerata è l'annullamento
    expect(Object.values(scopeOf(await pwaOf(x.p.id)).pending).map((a) => a.command)).toContain("alt_decline");

    const r2 = await turn(x.p.id, { actionId: decline.id });
    expect(r2.plainText).toContain(RETRY);
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
    const pending = Object.values(scopeOf(await pwaOf(x.p.id)).pending).map((a) => a.command);
    expect(pending.filter((c) => c.startsWith("alt_"))).toEqual([]);
    expect(JSON.stringify(r2.messages)).toContain("Annullata");
    // il comando ripetuto è idempotente e un vecchio «Mantieni» non fa nulla
    const [kept] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.userId, x.p.id)).limit(1);
    expect(kept).toBeTruthy();
    const keep = await turn(x.p.id, { tap: { label: "Mantieni e contatta assistenza", command: "alt_keep", args: { bookingId: x.b.id }, idempotencyKey: "keep-1" } });
    expect(keep.plainText).toContain("Questa azione non è più disponibile.");
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
  });

  it("«No» sull'avviso della PWA chiude la prenotazione e propone di riprovare", async () => {
    const x = await conflictWithAlternative(95);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const no = cards((await messagesOf(pwa.id))[0]!.widgets as ChatWidget[])[0]!.actions!.find((a) => a.label === "No, grazie")!;
    const r = await turn(x.p.id, { actionId: no.id });
    expect(r.plainText).toContain(RETRY);
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
  });

  it("il tocco pcf:<id>:n del template WhatsApp chiude la prenotazione: la risposta finisce con «Vuoi riprovare con un altro orario?»", async () => {
    const x = await conflictWithAlternative(96);
    const wa = await withWhatsApp(x.p.id);
    fakeOpenAI();
    const r = await turn(x.p.id, { tap: { label: "No, grazie", command: "alt_decline", args: { bookingId: x.b.id }, idempotencyKey: "pcf-n-1" } }, "whatsapp", wa.phone);
    expect(r.plainText.split("\n")[0]).toMatch(/Vuoi riprovare con un altro orario[?]$/);
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
  });

  it("un «no» scritto: il modello chiama decline_alternatives e la prenotazione si chiude (l'avviso è in chat)", async () => {
    const x = await conflictWithAlternative(97);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    fakeOpenAI([() => ({ calls: [{ name: "decline_alternatives", args: { booking: x.b.id } }] }), () => ({ text: "Va bene, ho annullato." })]);
    await turn(x.p.id, { text: "no, lascia stare" });
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
  });

  it("decline_alternatives senza avviso né alternative in chat per quella prenotazione: non annulla", async () => {
    const x = await conflictWithAlternative(98);
    fakeOpenAI([() => ({ calls: [{ name: "decline_alternatives", args: { booking: x.b.id } }] }), () => ({ text: "Non posso." })]);
    await turn(x.p.id, { text: "no" });
    expect(await closedState(x.b.id)).toEqual({ booking: "CONFLICT_REPORTED", conflict: "open" });
  });

  it("un vecchio «Sì, cerca» su una prenotazione sostituita da un'alternativa risponde «non più disponibile»", async () => {
    const x = await conflictWithAlternative(99);
    const done = await acceptAlternative({ bookingId: x.b.id, fieldId: x.f2.id, userId: x.p.id, authorized: true });
    expect(done.status).toBe("replaced");
    fakeOpenAI();
    const r = await turn(x.p.id, { tap: { label: "Sì, cerca", command: "alt_request", args: { bookingId: x.b.id }, idempotencyKey: "late-yes-1" } });
    expect(r.plainText).toContain("Questa azione non è più disponibile.");
    expect(r.plainText).not.toContain("Prenotazione annullata");
  });

  it("«Sì, cerca» quando le alternative sono sparite: la prenotazione si annulla da sola (attore di sistema), nota al modello", async () => {
    const w2 = new World();
    afterAllCleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const s2 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const f2 = await w2.field(s2.id);
    const start = slot(100, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const others = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id).filter((id) => id !== s1.id && id !== s2.id);
    const p = await w2.player({ order: [f1.id, f2.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start, { orderedStructureIds: [s1.id, s2.id], excludedStructureIds: others })).id))!;
    await legacyReportConflict({ bookingId: b.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    // l'alternativa si occupa dopo l'avviso
    await recordExternalEvent({ structureId: s2.id, fieldId: f2.id, from: start, to: new Date(start.getTime() + 90 * 60_000), actor: gestoreActor(s2.gestoreId) });
    fakeOpenAI();
    const r = await turn(p.id, { tap: { label: "Sì, cerca", command: "alt_request", args: { bookingId: b.id }, idempotencyKey: "none-yes-1" } });
    expect(r.plainText).toContain("Prenotazione annullata. ");
    expect(r.plainText).toContain("Vuoi riprovare con un altro orario?");
    expect(await closedState(b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
    const [aud] = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.entityId, b.id), eq(schema.eventsAudit.type, "booking.conflict.declined")));
    expect(aud?.actorRole).toBe("system");
  });

  it("chiusura fuori dalla chat (pagina o sweep all'orario): la chat perde avviso e pulsanti, il modello trova la nota, nessun messaggio", async () => {
    const x = await conflictWithAlternative(101);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    const pwa = (await pwaOf(x.p.id))!;
    const before = (await messagesOf(pwa.id)).length;
    expect(Object.values(scopeOf(pwa).pending).map((a) => a.command)).toContain("alt_decline");

    // all'orario di inizio senza risposta: lo sweep chiude, il job aggiorna le chat
    const start = x.b.startAt;
    expect((await sweepExpiredConflicts(5000, new Date(start.getTime() - 60_000), { bookingIds: [x.b.id] })).map((c) => c.bookingId)).not.toContain(x.b.id);
    const closed = await sweepExpiredConflicts(5000, new Date(start.getTime() + 60_000), { bookingIds: [x.b.id] });
    expect(closed.map((c) => c.bookingId)).toContain(x.b.id);
    for (const c of closed.filter((c) => c.bookingId === x.b.id)) await recordConflictClosed(c.userId!, c.bookingId, "auto");
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
    const after = scopeOf((await pwaOf(x.p.id))!);
    expect(Object.values(after.pending).filter((a) => a.command.startsWith("alt_"))).toEqual([]);
    expect(after.notes.join(" ")).toContain("in automatico all'orario di inizio");
    expect(await messagesOf(pwa.id)).toHaveLength(before);
    // nessun avviso al giocatore né al gestore per la chiusura
    expect(await outbox({ kind: "player.conflict", userId: x.p.id })).toHaveLength(1);

    // dalla pagina della prenotazione: stessa pulizia, nota diversa
    const y = await conflictWithAlternative(102);
    fakeOpenAI();
    await dispatch("player.conflict", y.p.id);
    await recordConflictClosed(y.p.id, y.b.id, "page");
    const afterY = scopeOf((await pwaOf(y.p.id))!);
    expect(Object.values(afterY.pending).filter((a) => a.command.startsWith("alt_"))).toEqual([]);
    expect(afterY.notes.join(" ")).toContain("dalla pagina della prenotazione");
  });
  /** S8: il giocatore ha solo Telegram (canale principale): nessun bottone in uscita, si risponde scrivendo. */
  const withTelegram = async (userId: string) => {
    const chatId = String(Math.floor(1e9 + Math.random() * 8e9));
    await db.insert(schema.channelLinks).values({ userId, provider: "telegram", externalUserId: chatId, chatId, isPrimary: true });
    return chatId;
  };
  const lastTg = (chatId: string) => sent.telegram.filter((m) => m.chatId === chatId).at(-1)!;

  it("S8 Telegram: option_available senza tastiera; «sì» scritto prenota", async () => {
    const w2 = new World();
    afterAllCleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const s2 = await w2.structure();
    const f2 = await w2.field(s2.id);
    const p = await w2.player({ order: [f1.id, f2.id] });
    const start = slot(120);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    const chat = await withTelegram(p.id);
    fakeOpenAI();
    await dispatch("player.option_available", p.id);
    expect(lastTg(chat).keyboard).toBeUndefined();
    expect(lastTg(chat).text).toContain("Lo prenotiamo? Dimmi sì, oppure no e continuo a cercare.");
    fakeOpenAI([() => ({ calls: [{ name: "answer_option", args: { option_id: opt.id, answer: "accept" } }] }), () => ({ text: "Fatto." })]);
    await turn(p.id, { text: "sì" }, "telegram", chat);
    expect(await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f2.id))).toHaveLength(1);
  });

  it("S8 Telegram: conflitto con alternative (righe esistenti) senza tastiera; «no» scritto annulla", async () => {
    const x = await conflictWithAlternative(121);
    const chat = await withTelegram(x.p.id);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    expect(lastTg(chat).keyboard).toBeUndefined();
    expect(lastTg(chat).text).toContain("Dimmi sì o no.");
    fakeOpenAI([() => ({ calls: [{ name: "decline_alternatives", args: {} }] }), () => ({ text: "Ok." })]);
    await turn(x.p.id, { text: "no" }, "telegram", chat);
    expect(await closedState(x.b.id)).toEqual({ booking: "CANCELLED", conflict: "declined" });
  });

  it("S8 Telegram: annullamento della struttura con offerta senza tastiera; «sì» scritto fa partire la nuova ricerca", async () => {
    const x = await cancelledWithOffer(122);
    const chat = await withTelegram(x.p.id);
    fakeOpenAI();
    await dispatch("player.conflict", x.p.id);
    expect(lastTg(chat).keyboard).toBeUndefined();
    expect(lastTg(chat).text).toContain("Dimmi sì e parto.");
    fakeOpenAI([() => ({ calls: [{ name: "retry_search", args: { booking: x.b.id } }] }), () => ({ text: "Cerco." })]);
    await turn(x.p.id, { text: "sì" }, "telegram", chat);
    expect((await db.select().from(schema.searches).where(and(eq(schema.searches.userId, x.p.id), eq(schema.searches.startAt, x.b.startAt)))).length).toBe(2);
  });

  it("S8 WhatsApp e Telegram: «riprova alle 21» dopo player.search_exhausted arriva al modello con il contesto della ricerca chiusa", async () => {
    for (const [i, channel] of (["whatsapp", "telegram"] as const).entries()) {
      const w2 = new World();
      afterAllCleanups.push(() => w2.cleanup());
      const s = await w2.structure();
      const f = await w2.field(s.id);
      const p = await w2.player({ order: [f.id] });
      const key = channel === "whatsapp" ? (await withWhatsApp(p.id)).phone : await withTelegram(p.id);
      const start = slot(123 + i);
      await search(p.id, start);
      await answer(s, f.id, start, "no");
      fakeOpenAI();
      await dispatch("player.search_exhausted", p.id);
      const text = channel === "whatsapp" ? sent.whatsapp.filter((m) => m.to === key).at(-1)!.text : lastTg(key).text;
      expect(text).toContain("Se vuoi riproviamo con un altro orario: scrivimelo.");
      const seen: string[] = [];
      fakeOpenAI([(params) => (seen.push(String((params as { instructions?: string }).instructions)), { text: "Provo alle 21." })]);
      await turn(p.id, { text: "riprova alle 21" }, channel, key);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toContain("si è chiusa senza disponibilità");
    }
  });
});
