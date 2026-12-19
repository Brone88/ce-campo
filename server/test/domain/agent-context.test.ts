/**
 * S4 (Trello #79/#80): fondamenta conversazionali. Ogni avviso in uscita (giocatore e gestore) entra nella chat del canale su cui
 * è davvero arrivato; `scope.lastNotice` dice a cosa risponde il prossimo messaggio; un «sì»/«no» scritto ha un senso senza bottoni;
 * il prompt ha il contesto dal DB e gli strumenti risolvono la prenotazione senza codice.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { moveCheckSlot } from "./check-fixtures";
import { World, answer, bookingOfSearch, checkFor, closeDb, db, delegate, hasDb, migrateOnce, optionState, outbox, resetConfig, schema, search, slot } from "./helpers";
import { handleTurn } from "../../src/agent";
import { loadConversation } from "../../src/agent/state";
import { flushNotices, processRow } from "../../src/channels/dispatcher";
import { localToUtc } from "../../src/domain/time";
import { ProviderError } from "../../src/metering/providers/errors";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { failNext, sent } from "../fakes/providers";

type Step = (params: { input: unknown; instructions?: string }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** Client OpenAI finto: registra le istruzioni e gli input di ogni giro, consuma lo script. */
function fakeOpenAI(script: Step[] = []) {
  const inputs: unknown[] = [];
  const instructions: string[] = [];
  let n = 0;
  setOpenAIClient({
    conversations: {
      create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }),
      items: { create: async () => ({ data: [], first_id: `item_${++n}` }) },
    },
    responses: {
      create: async (params: { input: unknown; instructions?: string }) => {
        inputs.push(params.input);
        instructions.push(params.instructions ?? "");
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
  return { inputs, instructions, remaining: () => script.length };
}

/** Uno slot a `days` giorni da ora (20:00 locale): dentro i «prossimi 7 giorni» del contesto del gestore. */
const near = (days: number, hour = 20) => {
  const d = new Date(Date.now() + days * 86_400_000);
  return localToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, 0);
};
const phoneNo = () => `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;

describe.skipIf(!hasDb)("S4: avvisi in memoria, contesto dal DB, risoluzione della prenotazione", () => {
  const w = new World();
  const cleanups: Array<() => Promise<void>> = [];
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    await flushNotices();
    setOpenAIClient(null);
    for (const c of cleanups) await c();
    await w.cleanup();
    await closeDb();
  });

  const link = async (userId: string, provider: "whatsapp" | "telegram", primary = false) => {
    const chatId = provider === "whatsapp" ? phoneNo() : String(Math.floor(1e9 + Math.random() * 8e9));
    await db.insert(schema.channelLinks).values({ userId, provider, externalUserId: chatId, chatId, isPrimary: primary });
    return chatId;
  };
  const convOf = async (channel: "pwa" | "whatsapp" | "telegram", key: string) => {
    const [c] = await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, key)));
    return c;
  };
  type AgentScope = { pending: Record<string, { command: string; args: Record<string, unknown> }>; notes: string[]; chatNotes: string[]; noticeKeys?: string[]; lastNotice?: { kind: string; bookingId?: string; checkId?: string; searchId?: string; optionId?: string; at: string }; last?: { options: Array<{ yes?: boolean; no?: boolean; silent?: boolean; label: string }> } };
  const scopeOf = (c: { scope: unknown } | undefined) => (c!.scope as { agent: AgentScope }).agent;
  const messagesOf = (convId: string) => db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId)).orderBy(schema.chatMessages.createdAt);
  const dispatchRow = async (row: typeof schema.notificationsOutbox.$inferSelect, attempts = 1) => {
    await processRow({ ...row, attempts });
    await flushNotices();
  };
  const pushRow = async (v: { kind: string; userId?: string; structureId?: string; bookingId?: string; payload: Record<string, unknown> }) => {
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: v.kind, userId: v.userId, structureId: v.structureId, bookingId: v.bookingId, payload: v.payload } as never).returning();
    return row!;
  };

  /** Prenotazione effettuata (delega + ricerca automatica) a `start`, con il gestore su WhatsApp. */
  async function booked(world: World, start: Date, s?: Awaited<ReturnType<World["structure"]>>) {
    const st = s ?? (await world.structure());
    const f = await world.field(st.id);
    await delegate(st, f.id, start);
    const p = await world.player({ order: [f.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    return { s: st, f, p, b };
  }
  const noticePayload = (x: { s: { name: string }; f: { name: string }; b: { code: string; startAt: Date; endAt: Date } }) => ({
    code: x.b.code,
    structureName: x.s.name,
    fieldName: x.f.name,
    startAt: x.b.startAt.toISOString(),
    endAt: x.b.endAt.toISOString(),
    player: { name: "Luca Rossi", phoneE164: "+393331112222" },
  });

  it("booking.notice al gestore su WhatsApp: la chat si crea, testo registrato, lastNotice e chiave; un nuovo invio non duplica; la PWA ha solo nota e lastNotice", async () => {
    const x = await booked(w, slot(300));
    const phone = await link(x.s.gestoreId, "whatsapp", true);
    expect(await convOf("whatsapp", phone)).toBeUndefined();
    fakeOpenAI();
    const row = await pushRow({ kind: "booking.notice", userId: x.s.gestoreId, structureId: x.s.id, bookingId: x.b.id, payload: noticePayload(x) });
    await dispatchRow(row);
    const wa = (await convOf("whatsapp", phone))!;
    expect(wa).toBeTruthy();
    expect(wa.role).toBe("gestore");
    const msgs = await messagesOf(wa.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ role: "assistant" });
    expect(msgs[0]!.text).toContain("Prenotazione effettuata");
    expect(msgs[0]!.text).toContain(x.b.code.replace(/^#/, ""));
    expect(scopeOf(wa).lastNotice).toMatchObject({ kind: "booking.notice", bookingId: x.b.id });
    expect(scopeOf(wa).noticeKeys).toEqual([`notice:${x.b.id}`]);
    // una sola voce per la memoria, dalla prima chat che l'ha ricevuta (D76)
    const told = [...scopeOf(wa).notes, ...scopeOf(await convOf("pwa", x.s.gestoreId)).notes].join(" ");
    expect(told.match(/prenotazione effettuata/g)).toHaveLength(1);
    expect(told).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    // lo stesso invio ripetuto non duplica (chiave notice:<id>)
    await dispatchRow(row, 2);
    expect(await messagesOf(wa.id)).toHaveLength(1);
    // PWA del gestore: nessun messaggio, ma la memoria
    const pwa = (await convOf("pwa", x.s.gestoreId))!;
    expect(pwa).toBeTruthy();
    expect(await messagesOf(pwa.id)).toHaveLength(0);
    expect(scopeOf(pwa).lastNotice).toMatchObject({ kind: "booking.notice", bookingId: x.b.id });
  });

  it("ripiego: WhatsApp rifiutato e consegnato su Telegram: l'avviso è nella chat Telegram, non in quella WhatsApp", async () => {
    const x = await booked(w, slot(301));
    const wa = await link(x.s.gestoreId, "whatsapp", true);
    const tg = await link(x.s.gestoreId, "telegram");
    fakeOpenAI();
    failNext.whatsapp = new ProviderError("Telnyx 400: 10015 session window closed", "telnyx", false, "10015");
    const row = await pushRow({ kind: "check.request", userId: x.s.gestoreId, structureId: x.s.id, payload: { checkId: randomUUID(), structureName: x.s.name, footballType: 5, startAt: x.b.startAt.toISOString(), endAt: x.b.endAt.toISOString() } });
    await dispatchRow(row);
    expect(sent.telegram.some((m) => m.chatId === tg)).toBe(true);
    expect(await convOf("whatsapp", wa)).toBeUndefined();
    const tgConv = (await convOf("telegram", tg))!;
    expect(tgConv).toBeTruthy();
    expect(scopeOf(tgConv).lastNotice).toMatchObject({ kind: "check.request" });
    expect((await messagesOf(tgConv.id))[0]!.text).toContain("Hai un campo libero?");
  });

  it("gestore con più membri: l'avviso entra solo nella chat del destinatario risolto", async () => {
    const x = await booked(w, slot(302));
    const [member] = await db.insert(schema.users).values({ role: "gestore", name: "Socio", email: `m-${randomUUID().slice(0, 8)}@test.local`, emailVerifiedAt: new Date() }).returning();
    await db.insert(schema.structureMembers).values({ structureId: x.s.id, userId: member!.id });
    const managerPhone = await link(x.s.gestoreId, "whatsapp", true);
    const memberPhone = await link(member!.id, "whatsapp", true);
    fakeOpenAI();
    const row = await pushRow({ kind: "booking.notice", structureId: x.s.id, bookingId: x.b.id, payload: noticePayload(x) });
    await dispatchRow(row);
    expect(await convOf("whatsapp", managerPhone)).toBeTruthy();
    expect(await convOf("whatsapp", memberPhone)).toBeUndefined();
    expect(await convOf("pwa", member!.id)).toBeUndefined();
    await db.delete(schema.structureMembers).where(eq(schema.structureMembers.userId, member!.id));
  });

  it("player.option_available a un giocatore con WhatsApp ma senza chat: la chat si crea; il «sì» scritto autorizza QUELLA proposta", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const s2 = await w2.structure();
    const f2 = await w2.field(s2.id);
    const p = await w2.player({ order: [f1.id, f2.id] });
    const phone = await link(p.id, "whatsapp", true);
    const start = slot(303);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    expect(await convOf("whatsapp", phone)).toBeUndefined();
    fakeOpenAI();
    const [row] = await outbox({ kind: "player.option_available", userId: p.id });
    await dispatchRow(row!);
    const conv = (await convOf("whatsapp", phone))!;
    expect(conv).toBeTruthy();
    expect(scopeOf(conv).lastNotice).toMatchObject({ kind: "player.option_available", searchId: sr.id, optionId: opt.id });
    expect(scopeOf(conv).last!.options.map((o) => [o.silent, o.yes, o.no])).toEqual([[true, true, undefined], [true, undefined, true]]);
    // «sì» scritto: l'autorizzazione c'è per option:<id>; il modello chiama answer_option e prenota
    let sawAuth = "";
    fakeOpenAI([
      (params) => {
        sawAuth = String((params as { instructions?: string }).instructions ?? "");
        return { calls: [{ name: "answer_option", args: { option_id: opt.id, answer: "accept" } }] };
      },
      () => ({ text: "Fatto." }),
    ]);
    await handleTurn({ userId: p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text: "sì" } });
    expect(sawAuth).toContain(`option:${opt.id}`);
    expect(await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f2.id))).toHaveLength(1);
  });

  /** Un gestore su WhatsApp con una verifica in attesa e il suo avviso già in chat. */
  async function askedCheck(day: number, world = new World(), provider: "whatsapp" | "telegram" = "whatsapp") {
    cleanups.push(() => world.cleanup());
    const s = await world.structure();
    const f = await world.field(s.id);
    const phone = await link(s.gestoreId, provider, true);
    const p = await world.player({ order: [f.id], auto: true });
    const start = slot(day);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    const row = await pushRow({ kind: "check.request", structureId: s.id, userId: s.gestoreId, payload: { checkId: check.id, structureName: s.name, footballType: 5, startAt: start.toISOString(), endAt: new Date(start.getTime() + 90 * 60_000).toISOString() } });
    fakeOpenAI();
    await dispatchRow(row);
    return { s, f, phone, check, start, world };
  }

  it("check.request: la chat si crea con lastNotice, chiave check:<id> e le azioni silenziose; un nuovo invio non duplica", async () => {
    const x = await askedCheck(304);
    const conv = (await convOf("whatsapp", x.phone))!;
    expect(scopeOf(conv).lastNotice).toMatchObject({ kind: "check.request", checkId: x.check.id });
    expect(scopeOf(conv).noticeKeys).toEqual([`check:${x.check.id}`]);
    expect(Object.values(scopeOf(conv).pending).map((p) => p.command)).toEqual(["check_answer", "check_answer"]);
    expect(scopeOf(conv).last!.options.every((o) => o.silent)).toBe(true);
    const before = (await messagesOf(conv.id)).length;
    const [row] = await outbox({ kind: "check.request", structureId: x.s.id });
    await dispatchRow(row!, 2);
    expect(await messagesOf(conv.id)).toHaveLength(before);
  });

  it("check.request: «sì» scritto con UNA sola verifica in attesa la registra, senza il modello", async () => {
    const x = await askedCheck(305);
    const fake = fakeOpenAI();
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "sì" } });
    expect(fake.inputs).toHaveLength(0);
    expect(r.plainText.length).toBeGreaterThan(0);
    expect(await checkFor(x.f.id, x.start)).toMatchObject({ status: "ANSWERED", answer: "yes" });
  });

  it("check.request: «no» scritto registra subito il no (come il tocco) e chiede l'intervallo come facoltativo, senza il modello", async () => {
    const x = await askedCheck(306);
    const fake = fakeOpenAI();
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "no" } });
    expect(fake.inputs).toHaveLength(0);
    expect(r.plainText).toBe("Ricevuto, l'orario non è disponibile. Se vuoi, scrivimi l'intervallo realmente occupato e il motivo.");
    expect(await checkFor(x.f.id, x.start)).toMatchObject({ status: "ANSWERED", answer: "no" });
    // una frase non è un «no» secco: va al modello
    const y = await askedCheck(307);
    const fake2 = fakeOpenAI([() => ({ text: "ok" })]);
    await handleTurn({ userId: y.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: y.phone, input: { text: "no scusa è domani" } });
    expect(fake2.remaining()).toBe(0);
    expect(fake2.inputs).toHaveLength(1);
    expect((await checkFor(y.f.id, y.start))!.status).toBe("CHECKING");
  });

  it.each(["sì, alle 21", "sì dalle 19", "ok vediamo", "sì ma solo il campo 2", "sì...", "ok..", "no...", "sì?", "sì🤔", "sì :)"])("check.request: «%s» non è un sì secco: va al modello, nulla registrato", async (text) => {
    const x = await askedCheck(320 + Math.floor(Math.random() * 400));
    const fake = fakeOpenAI([() => ({ text: "Intendi libero?" })]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text } });
    expect(fake.remaining()).toBe(0);
    expect((await checkFor(x.f.id, x.start))!.status).toBe("CHECKING");
  });

  it.each(["sì libero", "è libero", "ok", "Sì."])("check.request: «%s» è un sì secco", async (text) => {
    const x = await askedCheck(730 + Math.floor(Math.random() * 400));
    const fake = fakeOpenAI();
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text } });
    expect(fake.inputs).toHaveLength(0);
    expect(await checkFor(x.f.id, x.start)).toMatchObject({ status: "ANSWERED", answer: "yes" });
  });

  it("una conferma in attesa (proposta «Segna aperto») e poi arriva una verifica: nessun «sì» silenzioso, nota al modello; il «sì» non risponde alla verifica", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const f = await w2.field(s.id);
    const phone = await link(s.gestoreId, "whatsapp", true);
    const conv0 = await loadConversation("whatsapp", phone, { id: s.gestoreId, role: "gestore" });
    conv0.scope.proposals.d1 = { kind: "open", id: "d1", structureId: s.id, fieldId: f.id, args: {}, overwrite: true, bookings: 0, createdAt: new Date().toISOString() };
    await db.update(schema.conversations).set({ scope: { agent: conv0.scope } }).where(eq(schema.conversations.id, conv0.id));
    const p = await w2.player({ order: [f.id], auto: true });
    const start = slot(330);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    fakeOpenAI();
    await dispatchRow(await pushRow({ kind: "check.request", structureId: s.id, userId: s.gestoreId, payload: { checkId: check.id, structureName: s.name, footballType: 5, startAt: start.toISOString(), endAt: new Date(start.getTime() + 90 * 60_000).toISOString() } }));
    const conv = (await convOf("whatsapp", phone))!;
    expect(scopeOf(conv).last!.options).toEqual([]);
    expect(Object.values(scopeOf(conv).pending).some((a) => a.command === "check_answer")).toBe(false);
    expect(scopeOf(conv).chatNotes.join(" ")).toContain("chiedi quale intende");
    const fake = fakeOpenAI([() => ({ text: "A quale ti riferisci?" })]);
    await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "sì" } });
    expect(fake.remaining()).toBe(0);
    expect((await checkFor(f.id, start))!.status).toBe("CHECKING");
  });

  it("conferma di annullamento armata (cfr:c) e poi arriva una verifica: nessun «sì» silenzioso, la nota nomina il sospeso; «sì» non annulla né risponde", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const phone = await link(s.gestoreId, "whatsapp", true);
    const bk = await booked(w2, near(2), s);
    const { armGestoreConflictConfirmation } = await import("../../src/agent");
    await armGestoreConflictConfirmation(s.gestoreId, "whatsapp", phone, { bookingId: bk.b.id, code: bk.b.code, reason: "closure" });
    const p = await w2.player({ order: [bk.f.id], auto: true });
    const start = slot(340);
    await search(p.id, start);
    const check = (await checkFor(bk.f.id, start))!;
    fakeOpenAI();
    await dispatchRow(await pushRow({ kind: "check.request", structureId: s.id, userId: s.gestoreId, payload: { checkId: check.id, structureName: s.name, footballType: 5, startAt: start.toISOString(), endAt: new Date(start.getTime() + 90 * 60_000).toISOString() } }));
    const conv = (await convOf("whatsapp", phone))!;
    expect(Object.values(scopeOf(conv).pending).map((a) => a.command)).toEqual([]);
    expect(scopeOf(conv).chatNotes.join(" ")).toContain("c'era in sospeso: annullamento di una prenotazione");
    const fake = fakeOpenAI([() => ({ text: "A quale ti riferisci?" })]);
    await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "sì" } });
    expect(fake.remaining()).toBe(0);
    expect((await checkFor(bk.f.id, start))!.status).toBe("CHECKING");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, bk.b.id)))[0]!.status).toBe("BOOKED");
  });

  it("una proposta in sospeso da più di 10 minuti non blocca: la verifica arma il «sì» e nessuna nota «c'era in sospeso»", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const f = await w2.field(s.id);
    const phone = await link(s.gestoreId, "whatsapp", true);
    const conv0 = await loadConversation("whatsapp", phone, { id: s.gestoreId, role: "gestore" });
    conv0.scope.proposals.d1 = { kind: "open", id: "d1", structureId: s.id, fieldId: f.id, args: {}, overwrite: true, bookings: 0, createdAt: new Date(Date.now() - 20 * 60_000).toISOString() };
    await db.update(schema.conversations).set({ scope: { agent: conv0.scope } }).where(eq(schema.conversations.id, conv0.id));
    const p = await w2.player({ order: [f.id], auto: true });
    const start = slot(341);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    fakeOpenAI();
    await dispatchRow(await pushRow({ kind: "check.request", structureId: s.id, userId: s.gestoreId, payload: { checkId: check.id, structureName: s.name, footballType: 5, startAt: start.toISOString(), endAt: new Date(start.getTime() + 90 * 60_000).toISOString() } }));
    const conv = (await convOf("whatsapp", phone))!;
    expect(Object.values(scopeOf(conv).pending).map((a) => a.command)).toEqual(["check_answer", "check_answer"]);
    expect(scopeOf(conv).notes.join(" ")).not.toContain("c'era in sospeso");
    const fake = fakeOpenAI();
    await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "sì" } });
    expect(fake.inputs).toHaveLength(0);
    expect((await checkFor(f.id, start))!.status).toBe("ANSWERED");
  });

  it("l'ultimo avviso sparisce dal prompt oltre 48 ore o quando la verifica non è più in attesa", async () => {
    const x = await askedCheck(331);
    const fake = fakeOpenAI([() => ({ text: "a" }), () => ({ text: "b" }), () => ({ text: "c" })]);
    const say = (text: string) => handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text } });
    await say("ciao");
    expect(fake.instructions[0]).toContain("Ultimo avviso in questa chat:");
    const conv = (await convOf("whatsapp", x.phone))!;
    const sc = scopeOf(conv);
    sc.lastNotice!.at = new Date(Date.now() - 49 * 3600_000).toISOString();
    await db.update(schema.conversations).set({ scope: { agent: sc } }).where(eq(schema.conversations.id, conv.id));
    await say("ciao");
    expect(fake.instructions[1]).not.toContain("Ultimo avviso in questa chat:");
    sc.lastNotice!.at = new Date().toISOString();
    await db.update(schema.conversations).set({ scope: { agent: sc } }).where(eq(schema.conversations.id, conv.id));
    await answer({ id: x.s.id, gestoreId: x.s.gestoreId, name: x.s.name }, x.f.id, x.start, "no");
    await say("ciao");
    expect(fake.instructions[2]).not.toContain("Ultimo avviso in questa chat:");
  });

  it("player.option_lost: registrato (nota e lastNotice), le azioni «sì»/«no» della proposta escono, nessun nuovo messaggio nella PWA", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const s2 = await w2.structure();
    const f2 = await w2.field(s2.id);
    const p = await w2.player({ order: [f1.id, f2.id] });
    const phone = await link(p.id, "whatsapp", true);
    const start = slot(332);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    fakeOpenAI();
    const [row] = await outbox({ kind: "player.option_available", userId: p.id });
    await dispatchRow(row!);
    const conv = (await convOf("whatsapp", phone))!;
    expect(Object.values(scopeOf(conv).pending).map((a) => a.command).sort()).toEqual(["option_accept", "option_decline"]);
    await dispatchRow(await pushRow({ kind: "player.option_lost", userId: p.id, payload: { searchId: sr.id, optionId: opt.id, fieldId: f2.id } }));
    const after = (await convOf("whatsapp", phone))!;
    expect(Object.values(scopeOf(after).pending)).toEqual([]);
    expect(scopeOf(after).last!.options).toEqual([]);
    expect(scopeOf(after).lastNotice).toMatchObject({ kind: "player.option_lost", optionId: opt.id });
    const pwa = (await convOf("pwa", p.id))!;
    expect([...scopeOf(after).notes, ...scopeOf(pwa).notes].filter((n) => n.includes("Non è più prenotabile"))).toHaveLength(1);
    expect((await messagesOf(pwa.id)).some((m) => m.text?.includes("non più disponibile"))).toBe(false);
  });

  it("player.option_lost: le altre schede restano solo «portate avanti»: un «sì» dopo «Peccato, quel campo non è più libero» non ne prenota un'altra, un nome sì", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const s2 = await w2.structure();
    const f2 = await w2.field(s2.id);
    const p = await w2.player({ order: [f1.id, f2.id] });
    const phone = await link(p.id, "whatsapp", true);
    const start = slot(333);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    fakeOpenAI();
    await dispatchRow((await outbox({ kind: "player.option_available", userId: p.id }))[0]!);
    // in chat c'e anche un'altra scheda prenotabile (un'altra proposta ancora aperta)
    const conv0 = (await convOf("whatsapp", phone))!;
    const sc0 = scopeOf(conv0) as unknown as { pending: Record<string, unknown>; last: { options: unknown[] } };
    sc0.pending.other = { command: "option_accept", args: { searchId: sr.id, optionId: randomUUID() }, createdAt: new Date().toISOString(), yes: true, label: "Sì, prenota" };
    sc0.last.options.push({ n: 1, actionId: "other", label: "Sì, prenota", yes: true, command: "option_accept", hint: "Olimpia", card: 0, printed: ["Olimpia"] });
    await db.update(schema.conversations).set({ scope: { agent: sc0 } }).where(eq(schema.conversations.id, conv0.id));
    await dispatchRow(await pushRow({ kind: "player.option_lost", userId: p.id, payload: { searchId: sr.id, optionId: opt.id, fieldId: f2.id } }));
    const after = scopeOf((await convOf("whatsapp", phone))!);
    expect(after.last!.options.map((o) => (o as unknown as { actionId: string }).actionId)).toEqual(["other"]);
    expect((after.last as { carried?: boolean }).carried).toBe(true);
    const fake = fakeOpenAI([() => ({ text: "Dimmi pure." })]);
    await handleTurn({ userId: p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text: "sì" } });
    expect(fake.remaining()).toBe(0); // andato al modello, non eseguito in codice
    expect(scopeOf((await convOf("whatsapp", phone))!).pending.other).toBeTruthy();
    expect(await db.select().from(schema.bookings).where(eq(schema.bookings.userId, p.id))).toHaveLength(0);
  });

  /** Due schede prenotabili in chat (WhatsApp), appena uscite: come le lascia il rendering. */
  async function twoCards(day: number) {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s1 = await w2.structure();
    const f1 = await w2.field(s1.id);
    const s2 = await w2.structure();
    const f2 = await w2.field(s2.id);
    const p = await w2.player({ order: [f1.id, f2.id], auto: false });
    const phone = await link(p.id, "whatsapp", true);
    const start = slot(day);
    const sr = await search(p.id, start);
    // una sola proposta e davvero prenotabile (f2): e la prima scheda, «Sporting»; la seconda, «Olimpia», e solo un'altra scelta in chat
    await answer(s2, f2.id, start, "yes");
    const o1 = (await optionState(sr.id, f2.id))!;
    const o2 = (await optionState(sr.id, f1.id))!;
    fakeOpenAI([() => ({ text: "ciao" })]);
    await handleTurn({ userId: p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text: "ciao" } });
    const conv = (await convOf("whatsapp", phone))!;
    const printed = ["Sporting", "Olimpia"];
    const pending: Record<string, unknown> = {};
    const options: unknown[] = [];
    const tag = randomUUID().slice(0, 8); // la chiave di idempotenza della conferma e globale: id nuovi a ogni scenario
    [[o1, "Sporting", 0], [o2, "Olimpia", 1]].forEach(([o, hint, card], i) => {
      const opt = o as { id: string };
      const args = { searchId: sr.id, optionId: opt.id };
      pending[`y${i}${tag}`] = { command: "option_accept", args, createdAt: new Date().toISOString(), yes: true, label: "Sì, prenota", group: `g${i}` };
      pending[`n${i}${tag}`] = { command: "option_decline", args, createdAt: new Date().toISOString(), no: true, label: "No, continua", group: `g${i}` };
      options.push({ n: 2 * i + 1, actionId: `y${i}${tag}`, label: "Sì, prenota", yes: true, command: "option_accept", hint, card, printed });
      options.push({ n: 2 * i + 2, actionId: `n${i}${tag}`, label: "No, continua", no: true, command: "option_decline", hint, card, printed });
    });
    await db.update(schema.conversations).set({ scope: { agent: { proposals: {}, pending, notes: [], last: { options, at: new Date().toISOString() } } } }).where(eq(schema.conversations.id, conv.id));
    const say = (text: string) => handleTurn({ userId: p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text } });
    const booked = async (fieldId: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, fieldId))).length;
    return { say, booked, f1, f2, p, phone, sr };
  }

  it("WhatsApp con due schede: il nome prenota la scheda giusta, in codice e senza il modello; «la prima» la prima", async () => {
    const x = await twoCards(340);
    const fake = fakeOpenAI([]);
    await x.say("Sporting");
    expect(fake.remaining()).toBe(0);
    expect(await x.booked(x.f2.id)).toBe(1); // la proposta di «Sporting»
    const y = await twoCards(341);
    await y.say("la prima");
    expect(await y.booked(y.f2.id)).toBe(1);
  });

  it("WhatsApp con due schede: «sì» chiede «Sì a quale?» una volta, poi «Sporting» prenota quella; l'esito non cambia le scelte", async () => {
    const x = await twoCards(342);
    const fake = fakeOpenAI([]);
    const r1 = await x.say("sì");
    expect(r1.plainText).toBe("Sì a quale? Scrivimi il nome: Sporting o Olimpia.");
    expect(fake.remaining()).toBe(0);
    expect(await x.booked(x.f2.id)).toBe(0);
    await x.say("Sporting");
    expect(await x.booked(x.f2.id)).toBe(1);
  });

  it("WhatsApp con due schede: un emoji, «sì?» o «olimpia costa troppo» vanno al modello e non eseguono nulla", async () => {
    const x = await twoCards(343);
    for (const text of ["sporting👍", "sì🤔", "sì?", "sporting costa troppo", "il 2"]) {
      const fake = fakeOpenAI([() => ({ text: "Quale preferisci?" })]);
      const r = await x.say(text);
      expect(fake.remaining(), text).toBe(0);
      expect(r.plainText, text).toContain("Quale preferisci?");
    }
    expect(await x.booked(x.f2.id)).toBe(0);
    expect(await x.booked(x.f1.id)).toBe(0);
  });

  it("player.option_lost estraneo: la conferma di annullamento appena uscita diventa «portata avanti» e un «ok» non annulla nulla", async () => {
    const x = await twoCards(344);
    // una conferma di annullamento fresca al posto delle schede
    const conv = (await convOf("whatsapp", x.phone))!;
    const sc = scopeOf(conv) as unknown as { pending: Record<string, unknown>; last: { options: unknown[]; at: string; carried?: boolean } };
    sc.pending = { cancel: { command: "p_booking_cancel", args: { bookingId: randomUUID() }, createdAt: new Date().toISOString(), yes: true, label: "Annulla la prenotazione", group: "gc" } };
    sc.last = { options: [{ n: 1, actionId: "cancel", label: "Annulla la prenotazione", yes: true, command: "p_booking_cancel" }], at: new Date().toISOString() };
    await db.update(schema.conversations).set({ scope: { agent: sc } }).where(eq(schema.conversations.id, conv.id));
    await dispatchRow(await pushRow({ kind: "player.option_lost", userId: x.p.id, payload: { searchId: x.sr.id, optionId: randomUUID(), fieldId: x.f1.id } }));
    const after = scopeOf((await convOf("whatsapp", x.phone))!);
    expect((after.last as { carried?: boolean }).carried).toBe(true);
    const fake = fakeOpenAI([() => ({ text: "Ok, dimmi pure." })]);
    await x.say("ok");
    expect(fake.remaining()).toBe(0); // andato al modello, non eseguito in codice
    expect(scopeOf((await convOf("whatsapp", x.phone))!).pending.cancel).toBeTruthy();
  });

  it("check.request: con due verifiche in attesa nella stessa struttura un «sì» scritto non risponde a nessuna: decide il modello, che le vede in dettaglio", async () => {
    const x = await askedCheck(308);
    const p2 = await x.world.player({ order: [x.f.id], auto: true });
    const start2 = slot(309);
    await search(p2.id, start2);
    const check2 = (await checkFor(x.f.id, start2))!;
    expect(check2.id).not.toBe(x.check.id);
    const fake = fakeOpenAI([() => ({ text: "Di quale verifica parli?" })]);
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "sì" } });
    expect(fake.remaining()).toBe(0);
    expect(r.plainText).toContain("Di quale verifica parli?");
    expect((await checkFor(x.f.id, x.start))!.status).toBe("CHECKING");
    expect(fake.instructions[0]).toContain(`check_id=${x.check.id}`);
    expect(fake.instructions[0]).toContain(`check_id=${check2.id}`);
    expect(fake.instructions[0]).toContain("Ultimo avviso in questa chat: richiesta di verifica di disponibilità");
  });

  describe("verifiche con l'orario già iniziato (Trello #104 fase 4)", () => {
    const past = () => new Date(Date.now() - 60_000);

    it("non compaiono né nell'elenco, né nello strumento list_pending_checks, né nel contesto del modello", async () => {
      const x = await askedCheck(330);
      const { pendingChecks } = await import("../../src/agent/queries");
      expect((await pendingChecks([x.s.id])).map((c) => c.id)).toEqual([x.check.id]);
      await moveCheckSlot(x.check.id, past());
      expect(await pendingChecks([x.s.id])).toEqual([]);
      const fake = fakeOpenAI([() => ({ calls: [{ name: "list_pending_checks", args: {} }] }), () => ({ text: "Nessuna." })]);
      const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "ci sono verifiche?" } });
      expect(r.messages.some((m) => m.widgets.some((wd) => wd.type === "result_card"))).toBe(false);
      expect(fake.instructions[0]).toContain("Nessuna verifica in attesa.");
      expect(fake.instructions[0]).not.toContain(x.check.id);
      expect(JSON.stringify(fake.inputs[1])).not.toContain(x.check.id);
    });

    it.each(["whatsapp", "telegram"] as const)("%s: con una verifica iniziata e una futura un «sì» secco risponde a quella futura", async (provider) => {
      const x = await askedCheck(331 + (provider === "telegram" ? 1 : 0), new World(), provider);
      await moveCheckSlot(x.check.id, past());
      const p2 = await x.world.player({ order: [x.f.id], auto: true });
      const start2 = slot(340 + (provider === "telegram" ? 1 : 0));
      await search(p2.id, start2);
      const check2 = (await checkFor(x.f.id, start2))!;
      await dispatchRow(await pushRow({ kind: "check.request", structureId: x.s.id, userId: x.s.gestoreId, payload: { checkId: check2.id, structureName: x.s.name, footballType: 5, startAt: start2.toISOString(), endAt: new Date(start2.getTime() + 90 * 60_000).toISOString() } }));
      const fake = fakeOpenAI();
      const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: provider, externalKey: x.phone, input: { text: "sì" } });
      expect(fake.inputs).toHaveLength(0);
      expect(r.plainText.length).toBeGreaterThan(0);
      expect(await checkFor(x.f.id, start2)).toMatchObject({ status: "ANSWERED", answer: "yes" });
      expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, x.check.id)))[0]!.status).toBe("CHECKING");
    });

    it.each(["whatsapp", "telegram"] as const)("%s: con la sola verifica iniziata un «sì» secco non risponde a nulla: decide il modello", async (provider) => {
      const x = await askedCheck(334 + (provider === "telegram" ? 1 : 0), new World(), provider);
      await moveCheckSlot(x.check.id, past());
      const fake = fakeOpenAI([() => ({ text: "Quella verifica è già iniziata." })]);
      await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: provider, externalKey: x.phone, input: { text: "sì" } });
      expect(fake.remaining()).toBe(0);
      expect(fake.inputs).toHaveLength(1);
      expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, x.check.id)))[0]).toMatchObject({ status: "CHECKING", yesAt: null });
    });
  });

  it("dopo booking.notice «annullala, è chiusa» risolve la prenotazione senza codice (proposta con conferma); con due candidate e nessun avviso chiede quale", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const phone = await link(s.gestoreId, "whatsapp", true);
    const a = await booked(w2, near(2), s);
    const b = await booked(w2, near(3), s);

    // nessun avviso nella chat: due prenotazioni, il modello non può scegliere
    const outs: string[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { reason: "closure" } }] }),
      (params) => {
        outs.push(JSON.stringify(params.input));
        return { text: "Quale?" };
      },
    ]);
    await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "annullala, è chiusa" } });
    expect(outs[0]).toContain("which_booking");
    expect(outs[0]).toContain(a.b.code);
    expect(outs[0]).toContain(b.b.code);

    // l'avviso della seconda prenotazione: «annullala» è quella, anche con due candidate
    const row = await pushRow({ kind: "booking.notice", userId: s.gestoreId, structureId: s.id, bookingId: b.b.id, payload: noticePayload({ s, f: b.f, b: b.b }) });
    await dispatchRow(row);
    const outs2: string[] = [];
    let instr = "";
    fakeOpenAI([
      (params) => {
        instr = String((params as { instructions?: string }).instructions ?? "");
        return { calls: [{ name: "cancel_booking", args: { reason: "closure" } }] };
      },
      (params) => {
        outs2.push(JSON.stringify(params.input));
        return { text: "Confermi?" };
      },
    ]);
    await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "annullala, è chiusa" } });
    expect(outs2[0]).toContain("confirmation_requested");
    expect(outs2[0]).toContain(b.b.code);
    expect(outs2[0]).not.toContain(a.b.code);
    expect(instr).toContain("Ultimo avviso in questa chat: prenotazione effettuata, comunicata al gestore");
    expect(instr).toContain(`#${b.b.code.replace(/^#/, "")}`);
    // proposta, non annullamento
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.b.id)))[0]!.status).toBe("BOOKED");
    // il prompt ha anche le prenotazioni dei prossimi 7 giorni
    expect(instr).toContain("Prenotazioni dei prossimi 7 giorni");
    expect(instr).toContain(`#${a.b.code.replace(/^#/, "")}`);
  });

  it("accettazione S4: dopo booking.notice il gestore scrive «avvisa che le docce non vanno» e add_booking_note propone l'avviso sulla prenotazione giusta, senza codice", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const phone = await link(s.gestoreId, "whatsapp", true);
    const a = await booked(w2, near(2), s);
    const b = await booked(w2, near(3), s);
    await dispatchRow(await pushRow({ kind: "booking.notice", userId: s.gestoreId, structureId: s.id, bookingId: b.b.id, payload: noticePayload({ s, f: b.f, b: b.b }) }));
    const outs: string[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "add_booking_note", args: { text: "Le docce non vanno" } }] }),
      (params) => {
        outs.push(JSON.stringify(params.input));
        return { text: "Invio l'avviso?" };
      },
    ]);
    const r = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "avvisa che le docce non vanno" } });
    expect(outs[0]).toContain("confirmation_requested");
    expect(outs[0]).toContain(b.b.code);
    expect(outs[0]).not.toContain(a.b.code);
    expect(r.plainText).toContain(`#${b.b.code}`);
    expect(outs[0]).toContain("last_notice");
    expect(r.plainText).toContain(`(${b.f.name} · `); // scelta senza codice: la proposta dice campo e orario
    expect(await db.select().from(schema.notices).where(eq(schema.notices.bookingId, b.b.id))).toHaveLength(0); // proposta, non ancora inviato
  });

  it("gestore con più prenotazioni in arrivo e un avviso vecchio (oltre 30 minuti): senza codice chiede quale", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const phone = await link(s.gestoreId, "whatsapp", true);
    const a = await booked(w2, near(2), s);
    const b = await booked(w2, near(3), s);
    await dispatchRow(await pushRow({ kind: "booking.notice", userId: s.gestoreId, structureId: s.id, bookingId: b.b.id, payload: noticePayload({ s, f: b.f, b: b.b }) }));
    const conv = (await convOf("whatsapp", phone))!;
    const sc = scopeOf(conv);
    sc.lastNotice!.at = new Date(Date.now() - 2 * 3600_000).toISOString();
    await db.update(schema.conversations).set({ scope: { agent: sc } }).where(eq(schema.conversations.id, conv.id));
    const outs: string[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { reason: "closure" } }] }),
      (params) => {
        outs.push(JSON.stringify(params.input));
        return { text: "Quale?" };
      },
    ]);
    await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "annullala" } });
    expect(outs[0]).toContain("which_booking");
    expect(outs[0]).toContain(a.b.code);
  });

  it("l'ultimo avviso di una prenotazione già annullata non vale: cancel_booking ricade sulle candidate", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const phone = await link(s.gestoreId, "whatsapp", true);
    const a = await booked(w2, near(2), s);
    const b = await booked(w2, near(3), s);
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, a.b.id));
    await dispatchRow(await pushRow({ kind: "gestore.conflict_ack", userId: s.gestoreId, structureId: s.id, bookingId: a.b.id, payload: { code: a.b.code, stage: "cancelled" } }));
    const conv = (await convOf("whatsapp", phone))!;
    expect(scopeOf(conv).lastNotice).toMatchObject({ kind: "gestore.conflict_ack", bookingId: a.b.id });
    const outs: string[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { reason: "closure" } }] }),
      (params) => {
        outs.push(JSON.stringify(params.input));
        return { text: "ok" };
      },
    ]);
    await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "annullala" } });
    // l'unica candidata attiva è la seconda
    expect(outs[0]).toContain("confirmation_requested");
    expect(outs[0]).toContain(b.b.code);
  });

  it("giocatore: il contesto del prompt ha prenotazioni attive, avvisi della struttura e l'ultimo avviso", async () => {
    const x = await booked(w, near(2));
    const phone = await link(x.p.id, "whatsapp", true);
    await db.insert(schema.notices).values({ structureId: x.s.id, bookingId: x.b.id, text: "Le docce non vanno", createdByUserId: x.s.gestoreId });
    fakeOpenAI();
    await dispatchRow(await pushRow({ kind: "player.booking_note", userId: x.p.id, bookingId: x.b.id, payload: { code: x.b.code, structureName: x.s.name, fieldName: x.f.name, startAt: x.b.startAt.toISOString(), endAt: x.b.endAt.toISOString(), text: "Le docce non vanno" } }));
    let instr = "";
    fakeOpenAI([
      (params) => {
        instr = String((params as { instructions?: string }).instructions ?? "");
        return { text: "ok" };
      },
    ]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text: "ciao" } });
    expect(instr).toContain("Prenotazioni attive o appena iniziate");
    expect(instr).toContain(`#${x.b.code.replace(/^#/, "")}`);
    expect(instr).toContain("1 avviso della struttura");
    expect(instr).toContain("Ultimo avviso in questa chat: avviso della struttura sulla prenotazione");
  });
});
