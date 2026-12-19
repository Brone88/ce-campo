/**
 * S6a (Trello #79/#80): L'agente e lo spostamento della partita chiesto dal giocatore. Il giocatore propone («Invia richiesta»,
 * `move:<proposalId>`), la struttura risponde con `answer_move_request` (accettare solo con la conferma `moveans:<id>:accept`,
 * rifiutare verificato dal dominio). Strumenti nascosti col flag spento; il prompt e l'ultimo avviso vedono la richiesta.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatAction, ChatWidget } from "@cecampo/shared";
import { World, bookingOfSearch, closeDb, db, delegate, hasDb, migrateOnce, outbox, plus, resetConfig, schema, search, slot } from "./helpers";
import { handleTurn, type TurnResult } from "../../src/agent";
import { toolsForRole, openaiTools, callTool } from "../../src/agent/tools";
import { purgeScopeFor, type AgentScope } from "../../src/agent/state";
import { hasLiveItems } from "../../src/agent/queries";
import { flushNotices, processRow } from "../../src/channels/dispatcher";
import { answerMoveRequest, cancelMoveRequest, requestMove, setDomainConfig, cancelBookingByPlayer } from "../../src/domain";
import { setOpenAIClient } from "../../src/metering/providers/openai";

type Step = (params: { input: unknown; instructions?: string }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

function fakeOpenAI(script: Step[] = []) {
  const instructions: string[] = [];
  let n = 0;
  setOpenAIClient({
    conversations: {
      create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }),
      items: { create: async () => ({ data: [], first_id: `item_${++n}` }) },
    },
    responses: {
      create: async (params: { input: unknown; instructions?: string }) => {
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
  return { instructions, remaining: () => script.length };
}

const actionsOf = (w: ChatWidget): ChatAction[] => (w.type === "actions" ? w.actions : w.type === "result_card" ? (w.actions ?? []) : []);
const allActions = (r: TurnResult) => r.messages.flatMap((m) => m.widgets.flatMap(actionsOf));
const find = (r: TurnResult, label: string) => {
  const a = allActions(r).find((x) => x.label === label);
  if (!a) throw new Error(`action "${label}" not found in ${JSON.stringify(allActions(r).map((x) => x.label))}`);
  return a;
};
const phoneNo = () => `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

describe.skipIf(!hasDb)("S6a: L'agente e lo spostamento della partita", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => {
    resetConfig();
    setDomainConfig({ moveRequests: true });
  });
  afterAll(async () => {
    await flushNotices();
    setDomainConfig({ moveRequests: false });
    setOpenAIClient(null);
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const playerActor = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
  const gestoreActor = (id: string) => ({ userId: id, role: "gestore" as const, channel: "pwa" as const });
  const requestOf = async (bookingId: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, bookingId)))[0];
  const convOf = async (channel: string, key: string) => (await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, key))))[0];
  const scopeOf = (c: { scope: unknown } | undefined) => (c!.scope as { agent: AgentScope }).agent;

  async function booked(day: number) {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.bookingId, b.id));
    return { w, s, f, p, b, start };
  }

  it("flag spento: request_move e answer_move_request non sono esposti e il dispatcher li rifiuta; acceso, ci sono", async () => {
    const names = (role: "player" | "gestore") => toolsForRole(role).map((t) => t.name);
    expect(names("player")).toContain("request_move");
    expect(names("gestore")).toContain("answer_move_request");
    expect(openaiTools("player").map((t) => t.name)).toContain("request_move");
    setDomainConfig({ moveRequests: false });
    expect(names("player")).not.toContain("request_move");
    expect(names("gestore")).not.toContain("answer_move_request");
    expect(openaiTools("player").map((t) => t.name)).not.toContain("request_move");
    const x = await booked(160);
    const t = { user: { id: x.p.id, role: "player", structureIds: [], name: "x" } } as never;
    expect(await callTool(t, "request_move", { date: ymd(slot(160, 22)), time: "22:00" })).toEqual({ error: "tool_not_allowed", tool: "request_move" });
  });

  it("giocatore: request_move propone «Invia richiesta» (nessuna scrittura); il tocco manda la richiesta e risponde col testo fisso", async () => {
    const x = await booked(161);
    const to = slot(161, 22);
    const fake = fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { booking: x.b.code, date: ymd(to), time: "22:00" } }] }), () => ({ text: "Confermi?" })]);
    const r1 = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sposta la partita alle 22" } });
    expect(fake.remaining()).toBe(0);
    expect(await requestOf(x.b.id)).toBeUndefined();
    const send = find(r1, "Invia richiesta");
    const sc1 = scopeOf(await convOf("pwa", x.p.id));
    expect(Object.values(sc1.proposals).map((p) => (p as { kind: string }).kind)).toEqual(["move"]);
    expect(Object.values(sc1.pending).map((p) => p.command).sort()).toEqual(["p_move_send", "proposal_cancel"]);
    // il tocco: richiesta creata, prenotazione intatta, risposta fissa
    const r2 = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { actionId: send.id } });
    expect(r2.plainText).toContain("Richiesta inviata. Ti avviso appena risponde.");
    const req = (await requestOf(x.b.id))!;
    expect(req).toMatchObject({ status: "pending", requestedBy: "player", toStartAt: to });
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id));
    expect(b!.startAt.getTime()).toBe(x.start.getTime());
    expect(await outbox({ kind: "gestore.move_request", structureId: x.s.id })).toHaveLength(1);
    // la proposta è consumata: un secondo tocco non rimanda nulla
    const r3 = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { actionId: send.id } });
    expect(r3.plainText).toContain("non è più disponibile");
    expect(await outbox({ kind: "gestore.move_request", structureId: x.s.id })).toHaveLength(1);
  });

  it("giocatore: stati del tool (già in attesa, stesso orario, passato) e orario occupato al momento dell'invio", async () => {
    const x = await booked(162);
    const to = slot(162, 22);
    const res: unknown[] = [];
    const call = (args: Record<string, unknown>) =>
      fakeOpenAI([() => ({ calls: [{ name: "request_move", args }] }), (p) => (res.push(JSON.stringify(p.input)), { text: "ok" })]);
    // stesso orario / passato: nessuna proposta
    call({ booking: x.b.code, date: ymd(x.start), time: "20:00" });
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sposta" } });
    expect(String(res.at(-1))).toContain("same_slot");
    call({ booking: x.b.code, date: "2020-01-01", time: "20:00" });
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sposta" } });
    expect(String(res.at(-1))).toContain("start_in_past");
    // l'inizio e' alle :00 o alle :30 (Trello #123)
    call({ booking: x.b.code, date: ymd(to), time: "22:15" });
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sposta" } });
    expect(String(res.at(-1))).toContain("start_not_aligned");
    expect(await requestOf(x.b.id)).toBeUndefined();
    // l'inizio cade negli orari di apertura (14:00-23:00) (#146)
    call({ booking: x.b.code, date: ymd(to), time: "23:30" });
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sposta" } });
    expect(String(res.at(-1))).toContain("outside_hours");
    expect(await requestOf(x.b.id)).toBeUndefined();
    // proposta fatta, poi qualcuno occupa l'orario: «Quell'orario non è libero.»
    call({ booking: x.b.code, date: ymd(to), time: "22:00" });
    const r = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sposta alle 22" } });
    const send = find(r, "Invia richiesta");
    const { recordExternalEvent } = await import("../../src/domain");
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: to, to: plus(to, 90), actor: gestoreActor(x.s.gestoreId) });
    const r2 = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { actionId: send.id } });
    expect(r2.plainText).toContain("Quell'orario non è libero.");
    expect(await requestOf(x.b.id)).toBeUndefined();
  });

  it("giocatore: una richiesta già in attesa — il tool risponde request_pending, nessuna nuova proposta", async () => {
    const x = await booked(163);
    expect((await requestMove({ bookingId: x.b.id, startAt: slot(163, 22), actor: playerActor(x.p.id) })).status).toBe("requested");
    const seen: string[] = [];
    fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { booking: x.b.code, date: ymd(slot(164, 20)), time: "20:00" } }] }), (p) => (seen.push(JSON.stringify(p.input)), { text: "c'è già una richiesta" })]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sposta a domani" } });
    expect(seen[0]).toContain("request_pending");
    const sc = scopeOf(await convOf("pwa", x.p.id));
    expect(Object.keys(sc.proposals)).toHaveLength(0);
  });

  it("giocatore: nella PWA e con scelte vecchie (oltre 30 minuti) il «sì» scritto passa dal modello e porta move:<proposalId> nelle istruzioni", async () => {
    const run = async (channel: "pwa" | "whatsapp", day: number, ageMin: number) => {
      const x = await booked(day);
      const to = slot(day, 22);
      const phone = phoneNo();
      if (channel === "whatsapp") await db.insert(schema.channelLinks).values({ userId: x.p.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
      const key = channel === "pwa" ? x.p.id : phone;
      fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { booking: x.b.code, date: ymd(to), time: "22:00" } }] }), () => ({ text: "Confermi?" })]);
      await handleTurn({ userId: x.p.id, role: "player", channel, externalKey: key, input: { text: "sposta alle 22" } });
      const conv = (await convOf(channel, key))!;
      const proposalId = Object.keys(scopeOf(conv).proposals)[0]!;
      if (ageMin > 0) {
        const sc = conv.scope as { agent: { last?: { at?: string } } };
        sc.agent.last!.at = new Date(Date.now() - ageMin * 60_000).toISOString();
        await db.update(schema.conversations).set({ scope: sc }).where(eq(schema.conversations.id, conv.id));
      }
      let instructions = "";
      fakeOpenAI([
        (p) => ((instructions = String(p.instructions)), { calls: [{ name: "request_move", args: { proposal_id: proposalId } }] }),
        () => ({ text: "Inviata." }),
      ]);
      await handleTurn({ userId: x.p.id, role: "player", channel, externalKey: key, input: { text: "sì" } });
      expect(instructions).toContain(`move:${proposalId}`);
      expect((await requestOf(x.b.id))!.status).toBe("pending");
    };
    await run("pwa", 178, 0);
    await run("whatsapp", 179, 31);
  });

  it("giocatore: «sì» scritto dopo la proposta (stessa chat) autorizza move:<proposalId> e il modello invia la richiesta con proposal_id", async () => {
    const x = await booked(176);
    const to = slot(176, 22);
    const phone = phoneNo();
    await db.insert(schema.channelLinks).values({ userId: x.p.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { booking: x.b.code, date: ymd(to), time: "22:00" } }] }), () => ({ text: "Confermi?" })]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text: "sposta alle 22" } });
    const proposalId = Object.keys(scopeOf(await convOf("whatsapp", phone)).proposals)[0]!;
    expect(await requestOf(x.b.id)).toBeUndefined();
    // il «sì» è l'unica azione «sì» mostrata («Invia richiesta»): parte in codice, senza il modello
    const noModel = fakeOpenAI([]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text: "sì" } });
    expect(noModel.remaining()).toBe(0);
    expect((await requestOf(x.b.id))!.status).toBe("pending");
    // senza il «sì» la stessa chiamata non invia nulla (authorization_required)
    const y = await booked(177);
    const phone2 = phoneNo();
    await db.insert(schema.channelLinks).values({ userId: y.p.id, provider: "whatsapp", externalUserId: phone2, chatId: phone2, isPrimary: true });
    fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { booking: y.b.code, date: ymd(slot(177, 22)), time: "22:00" } }] }), () => ({ text: "Confermi?" })]);
    await handleTurn({ userId: y.p.id, role: "player", channel: "whatsapp", externalKey: phone2, input: { text: "sposta alle 22" } });
    const pid = Object.keys(scopeOf(await convOf("whatsapp", phone2)).proposals)[0]!;
    fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { proposal_id: pid } }] }), () => ({ text: "Mi serve la conferma." })]);
    await handleTurn({ userId: y.p.id, role: "player", channel: "whatsapp", externalKey: phone2, input: { text: "forse" } });
    expect(await requestOf(y.b.id)).toBeUndefined();
  });

  /** Un gestore su WhatsApp, con la richiesta del giocatore già arrivata in chat. */
  async function askedByPlayer(day: number) {
    const x = await booked(day);
    const phone = phoneNo();
    await db.insert(schema.channelLinks).values({ userId: x.s.gestoreId, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    const to = slot(day, 22);
    const r = await requestMove({ bookingId: x.b.id, startAt: to, note: "Posso un'ora dopo?", actor: playerActor(x.p.id) });
    expect(r.status).toBe("requested");
    const [row] = await outbox({ kind: "gestore.move_request", structureId: x.s.id });
    fakeOpenAI();
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    return { ...x, phone, to, requestId: (r as { requestId: string }).requestId };
  }

  it("gestore su WhatsApp: l'avviso arma un «sì»/«no» silenzioso, lastNotice con la richiesta, testo e nota per il modello", async () => {
    const x = await askedByPlayer(165);
    const conv = (await convOf("whatsapp", x.phone))!;
    const sc = scopeOf(conv);
    expect(sc.lastNotice).toMatchObject({ kind: "gestore.move_request", bookingId: x.b.id, requestId: x.requestId });
    expect(Object.values(sc.pending).map((p) => [p.command, p.args.answer]).sort()).toEqual([["g_move_answer", "accept"], ["g_move_answer", "decline"]]); // jsonb non conserva l'ordine
    expect(sc.last!.options.map((o) => [o.silent, o.yes, o.no])).toEqual([[true, true, undefined], [true, undefined, true]]);
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
    expect(msgs[0]!.text).toContain("Richiesta di spostamento");
    expect(msgs[0]!.text).toContain("Rispondimi sì o no");
    expect(sc.chatNotes.join(" ")).toContain("chiede di spostare la prenotazione");
    expect(sc.chatNotes.join(" ")).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("gestore: «sì» scritto autorizza SOLO l'accettazione di quella richiesta; il modello chiama answer_move_request e la prenotazione si sposta", async () => {
    const x = await askedByPlayer(166);
    let instructions = "";
    fakeOpenAI([
      (p) => ((instructions = String(p.instructions)), { calls: [{ name: "answer_move_request", args: { answer: "accept" } }] }),
      () => ({ text: "Fatto." }),
    ]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "sì" } });
    expect(instructions).toContain(`moveans:${x.requestId}:accept`);
    expect(instructions).toContain("richiesta del giocatore di spostare la partita");
    expect((await requestOf(x.b.id))!.status).toBe("accepted");
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id));
    expect(b!.startAt.getTime()).toBe(x.to.getTime());
    expect(b!.code).toBe(x.b.code);
    // il giocatore riceve l'esito
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(1);
    // le azioni della richiesta sono uscite dalla chat
    expect(Object.values(scopeOf(await convOf("whatsapp", x.phone)).pending).filter((p) => p.command === "g_move_answer")).toHaveLength(0);
  });

  it("gestore: senza il «sì» il modello non accetta (authorization_required → conferma «Accetta lo spostamento»); un «no» rifiuta e il giocatore è avvisato", async () => {
    const x = await askedByPlayer(167);
    // una frase non è una conferma: il tool mostra la conferma e non sposta nulla
    const seen: string[] = [];
    fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "accept", booking: x.b.code } }] }), (p) => (seen.push(JSON.stringify(p.input)), { text: "Confermi?" })]);
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "forse sì, ma con calma" } });
    expect(seen[0]).toContain("confirmation_requested");
    expect(find(r, "Accetta lo spostamento")).toBeTruthy();
    expect((await requestOf(x.b.id))!.status).toBe("pending");
    // «no»: rifiuto verificato dal dominio, nessuna conferma serve
    // un «no» chiaro sul «Rifiuta» mostrato rifiuta in codice, senza il modello (e senza un motivo)
    const noModel = fakeOpenAI([]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "no" } });
    expect(noModel.remaining()).toBe(0);
    expect(await requestOf(x.b.id)).toMatchObject({ status: "declined" });
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id));
    expect(b!.startAt.getTime()).toBe(x.start.getTime());
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(1);
  });

  it("gestore: il tocco su «Accetta lo spostamento» (azione salvata) accetta e risponde col testo fisso; poi il tocco non vale più", async () => {
    const x = await askedByPlayer(168);
    const conv = (await convOf("whatsapp", x.phone))!;
    const accept = Object.entries(scopeOf(conv).pending).find(([, p]) => p.args.answer === "accept")![0];
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { actionId: accept } });
    expect(r.plainText).toContain("Fatto: la prenotazione è spostata.");
    expect((await requestOf(x.b.id))!.status).toBe("accepted");
    const again = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { actionId: accept } });
    expect(again.plainText).toContain("non è più disponibile");
  });

  it("gestore: rifiuto dall'azione salvata: «Va bene, la prenotazione resta com'è.»", async () => {
    const x = await askedByPlayer(169);
    const conv = (await convOf("whatsapp", x.phone))!;
    const decline = Object.entries(scopeOf(conv).pending).find(([, p]) => p.args.answer === "decline")![0];
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { actionId: decline } });
    expect(r.plainText).toContain("Va bene, la prenotazione resta com'è.");
    expect((await requestOf(x.b.id))!.status).toBe("declined");
  });

  it("gestore: con più richieste in attesa e senza codice il tool chiede quale (anche oltre i 7 giorni); con l'ultimo avviso risolve quella", async () => {
    const x = await askedByPlayer(178);
    // una seconda richiesta nella stessa struttura, su un altro campo
    const f2 = await x.w.field(x.s.id);
    const start2 = slot(179, 20);
    await delegate(x.s, f2.id, start2);
    const p2 = await x.w.player({ order: [f2.id], auto: true });
    const b2 = (await bookingOfSearch((await search(p2.id, start2)).id))!;
    expect((await requestMove({ bookingId: b2.id, startAt: slot(179, 22), actor: playerActor(p2.id) })).status).toBe("requested");
    const seen: string[] = [];
    // senza ultimo avviso utile (si toglie dalla chat PWA): due candidate -> which_booking
    await db.execute(sql`update conversations set scope = scope #- '{agent,lastNotice}' where channel = 'pwa' and external_key = ${x.s.gestoreId}`);
    fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "decline" } }] }), (p) => (seen.push(JSON.stringify(p.input)), { text: "quale?" })]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { text: "rifiuta" } });
    expect(seen[0]).toContain("which_booking");
    expect((await requestOf(b2.id))!.status).toBe("pending");
    // nella chat WhatsApp l'ultimo avviso e' la richiesta della prima prenotazione: il rifiuto va a lei
    fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "decline" } }] }), () => ({ text: "ok" })]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "no" } });
    expect((await requestOf(x.b.id))!.status).toBe("declined");
    expect((await requestOf(b2.id))!.status).toBe("pending");
  });

  it("gestore: il comando external_release su un blocco di spostamento non lo libera (nessun evento rilasciato)", async () => {
    const x = await askedByPlayer(180);
    const holdId = (await requestOf(x.b.id))!.holdEventId!;
    const { removeExternalEvent } = await import("../../src/domain");
    expect(await removeExternalEvent(holdId, gestoreActor(x.s.gestoreId))).toMatchObject({ status: "rejected", reason: "held_by_move_request" });
    const [ev] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, holdId));
    expect(ev!.releasedAt).toBeNull();
  });

  it("S4 «waiting»: con una proposta fresca in attesa l'avviso non arma il «sì» silenzioso e lo dice al modello", async () => {
    const x = await booked(181);
    const phone = phoneNo();
    await db.insert(schema.channelLinks).values({ userId: x.s.gestoreId, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    // proposta in attesa nella chat del gestore (avviso al giocatore non ancora inviato)
    fakeOpenAI([() => ({ calls: [{ name: "add_booking_note", args: { booking: x.b.code, text: "Le docce non funzionano" } }] }), () => ({ text: "Confermi?" })]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "avvisa che le docce non funzionano" } });
    const r = await requestMove({ bookingId: x.b.id, startAt: slot(181, 22), actor: playerActor(x.p.id) });
    expect(r.status).toBe("requested");
    const [row] = await outbox({ kind: "gestore.move_request", structureId: x.s.id });
    fakeOpenAI();
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    const sc = scopeOf(await convOf("whatsapp", phone));
    expect(Object.values(sc.pending).filter((p) => p.command === "g_move_answer")).toHaveLength(0);
    expect(sc.chatNotes.join(" ")).toContain("c'era in sospeso");
  });

  it("gestore: accettare una richiesta ritirata o di un'altra struttura non fa nulla (stale)", async () => {
    const x = await askedByPlayer(170);
    expect((await cancelMoveRequest({ requestId: x.requestId, actor: playerActor(x.p.id) })).status).toBe("cancelled");
    const conv = (await convOf("whatsapp", x.phone))!;
    const accept = Object.entries(scopeOf(conv).pending).find(([, p]) => p.args.answer === "accept")![0];
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { actionId: accept } });
    expect(r.plainText).toContain("non è più disponibile");
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id));
    expect(b!.startAt.getTime()).toBe(x.start.getTime());
    // un altro gestore non risponde alla richiesta (forbidden dal dominio)
    const y = await booked(171);
    const rr = await requestMove({ bookingId: y.b.id, startAt: slot(171, 22), actor: playerActor(y.p.id) });
    expect(await answerMoveRequest({ requestId: (rr as { requestId: string }).requestId, answer: "accept", actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "forbidden" });
  });

  it("prompt: giocatore e gestore vedono la richiesta in attesa; le regole ci sono solo col flag acceso", async () => {
    const x = await askedByPlayer(172);
    // gestore: contesto con la richiesta e l'ultimo avviso ancora da decidere
    const g: string[] = [];
    fakeOpenAI([(p) => (g.push(String(p.instructions)), { text: "ok" })]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { text: "ci sono richieste?" } });
    expect(g[0]).toContain("chiede di spostare a");
    expect(g[0]).toContain("Richieste di spostamento del giocatore in attesa di risposta");
    expect(g[0]).toContain("answer_move_request");
    // player
    const pl: string[] = [];
    fakeOpenAI([(p) => (pl.push(String(p.instructions)), { text: "ok" })]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "a che punto sono?" } });
    expect(pl[0]).toContain("richiesta di spostamento in attesa della struttura");
    expect(pl[0]).toContain("request_move");
    // flag spento: regole e strumenti nascosti
    setDomainConfig({ moveRequests: false });
    const off: string[] = [];
    fakeOpenAI([(p) => (off.push(String(p.instructions)), { text: "ok" })]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "ciao" } });
    expect(off[0]).not.toContain("request_move");
  });

  it("l'ultimo avviso «richiesta di spostamento» sparisce dal contesto del gestore quando la richiesta non è più in attesa", async () => {
    const x = await askedByPlayer(173);
    await answerMoveRequest({ requestId: x.requestId, answer: "decline", actor: gestoreActor(x.s.gestoreId) });
    const seen: string[] = [];
    fakeOpenAI([(p) => (seen.push(String(p.instructions)), { text: "ok" })]);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { text: "ok grazie" } });
    expect(seen[0]).not.toContain("Ultimo avviso in questa chat: richiesta del giocatore di spostare");
  });

  it("player.move_result: nella PWA del giocatore la scheda e il testo; su WhatsApp il testo registrato, lastNotice con la richiesta", async () => {
    const x = await askedByPlayer(174);
    await answerMoveRequest({ requestId: x.requestId, answer: "accept", actor: gestoreActor(x.s.gestoreId) });
    const [row] = await outbox({ kind: "player.move_result", userId: x.p.id });
    fakeOpenAI();
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    const pwa = (await convOf("pwa", x.p.id))!;
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, pwa.id));
    expect(msgs.at(-1)!.text).toContain("La struttura ha detto sì: partita");
    expect(scopeOf(pwa).lastNotice).toMatchObject({ kind: "player.move_result", bookingId: x.b.id, requestId: x.requestId });
  });

  it("purgeScopeFor: le azioni, l'ultimo avviso e le note della richiesta escono; quelle di un'altra richiesta restano", () => {
    const scope: AgentScope = {
      proposals: {},
      pending: {
        a1: { command: "g_move_answer", args: { requestId: "r1", bookingId: "b1", answer: "accept" }, createdAt: new Date().toISOString() },
        a2: { command: "g_move_answer", args: { requestId: "r2", bookingId: "b2", answer: "accept" }, createdAt: new Date().toISOString() },
      },
      notes: [],
      chatNotes: [],
      lastNotice: { kind: "gestore.move_request", requestId: "r1", at: new Date().toISOString() },
    };
    expect(purgeScopeFor(scope, { requestIds: ["r1"], bookingId: "b1" })).toBe(true);
    expect(Object.keys(scope.pending)).toEqual(["a2"]);
    expect(scope.lastNotice).toBeUndefined();
  });

  it("hasLiveItems: una richiesta in attesa tiene viva la chat di entrambi", async () => {
    const x = await booked(175);
    const now = new Date();
    const r = await requestMove({ bookingId: x.b.id, startAt: slot(175, 22), actor: playerActor(x.p.id) });
    expect(r.status).toBe("requested");
    expect(await hasLiveItems(x.p.id, "player", now)).toBe(true);
    expect(await hasLiveItems(x.s.gestoreId, "gestore", now)).toBe(true);
    // senza prenotazione futura né richiesta (chiusa nel futuro remoto) la risposta dipende solo dal resto: qui la prenotazione è futura
    expect(await cancelBookingByPlayer({ bookingId: x.b.id, userId: x.p.id, actor: playerActor(x.p.id) })).toEqual({ status: "cancelled" });
  });
});
