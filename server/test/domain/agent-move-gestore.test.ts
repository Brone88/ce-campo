/**
 * S7 (Trello #79/#80): L'agente e lo spostamento chiesto dal GESTORE. Il gestore propone («Invia richiesta», `move:<proposalId>`, anche un
 * altro campo con il suo prezzo), il giocatore risponde con `answer_move_request` (accettare solo con la conferma `moveans:<id>:accept`,
 * rifiutare no): un «sì» scritto dopo l'avviso passa dall'azione silenziosa di S4 e dalla regola «waiting».
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agentForms, type ChatAction, type ChatWidget } from "@cecampo/shared";
import { World, bookingOfSearch, closeDb, db, delegate, hasDb, migrateOnce, outbox, resetConfig, schema, search, slot } from "./helpers";
import { handleTurn, type TurnResult } from "../../src/agent";
import { toolsForRole, openaiTools } from "../../src/agent/tools";
import { buildInstructions, formatGestoreMoveRequests, formatPlayerBookings } from "../../src/agent/prompt";
import { gestoreMoveRequestsContext, playerBookingsContext } from "../../src/agent/queries";
import { flushNotices, processRow } from "../../src/channels/dispatcher";
import { cancelMoveRequest, requestMove, setDomainConfig } from "../../src/domain";
import { sent } from "../fakes/providers";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import type { AgentScope } from "../../src/agent/state";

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
const hhmm = (d: Date) => new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" }).format(d);
const romeYmd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

describe.skipIf(!hasDb)("S7: L'agente e lo spostamento chiesto dal gestore", () => {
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

  const gestoreActor = (id: string) => ({ userId: id, role: "gestore" as const, channel: "pwa" as const });
  const requestOf = async (bookingId: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, bookingId)))[0];
  const convOf = async (channel: string, key: string) => (await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, key))))[0];
  const scopeOf = (c: { scope: unknown } | undefined) => (c!.scope as { agent: AgentScope }).agent;
  const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;

  async function booked(day: number) {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const f2 = await w.field(s.id, { priceCents: 9500, name: `Arena-${w.tag}` });
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.bookingId, b.id));
    return { w, s, f, f2, p, b, start };
  }
  type X = Awaited<ReturnType<typeof booked>>;

  /** Il gestore ha proposto lo spostamento (campo 2 alle 22:00) e l'avviso e' arrivato al giocatore su WhatsApp. */
  async function askedByGestore(day: number, opts: { whatsapp?: boolean; onDecline?: "keep" | "cancel" } = {}) {
    const x = await booked(day);
    const phone = phoneNo();
    if (opts.whatsapp !== false) await db.insert(schema.channelLinks).values({ userId: x.p.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    const to = slot(day, 22);
    const r = await requestMove({ bookingId: x.b.id, startAt: to, fieldId: x.f2.id, note: "Serve il campo", oldSlot: { outcome: "open" }, onDecline: opts.onDecline, actor: gestoreActor(x.s.gestoreId) });
    expect(r.status).toBe("requested");
    const [row] = await outbox({ kind: "player.move_request", userId: x.p.id });
    fakeOpenAI();
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    return { ...x, phone, to, requestId: (r as { requestId: string }).requestId };
  }

  it("flag spento: request_move (gestore) e answer_move_request (giocatore) non sono esposti; acceso, ci sono", () => {
    const names = (role: "player" | "gestore") => toolsForRole(role).map((t) => t.name);
    expect(names("gestore")).toContain("request_move");
    expect(names("player")).toContain("answer_move_request");
    setDomainConfig({ moveRequests: false });
    expect(names("gestore")).not.toContain("request_move");
    expect(names("player")).not.toContain("answer_move_request");
    expect(openaiTools("gestore").map((t) => t.name)).not.toContain("request_move");
  });

  it("gestore: request_move propone «Invia richiesta» con codice, campo, orari e prezzo (nessuna scrittura); il tocco manda la richiesta al giocatore", async () => {
    const x = await booked(190);
    const to = slot(190, 22);
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "request_move", args: { booking: x.b.code, date: romeYmd(to), time: hhmm(to), field_id: x.f2.id, note: "Serve il campo", on_decline: "keep", old_slot_outcome: "open" } }] }),
      () => ({ text: "Confermi?" }),
    ]);
    const r1 = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { text: "sposta la partita sull'altro campo alle 22" } });
    expect(fake.remaining()).toBe(0);
    expect(await requestOf(x.b.id)).toBeUndefined();
    const info = r1.messages.flatMap((m) => m.widgets).find((w) => w.type === "info") as { text: string };
    expect(info.text).toContain(`#${x.b.code}`);
    expect(info.text).toContain(x.f2.name);
    expect(info.text).toContain("€ 95");
    expect(info.text).toContain("Serve il campo");
    const send = find(r1, "Invia richiesta");
    const sc1 = scopeOf(await convOf("pwa", x.s.gestoreId));
    expect(Object.values(sc1.proposals).map((p) => [(p as { kind: string }).kind, (p as { fieldId?: string }).fieldId])).toEqual([["move", x.f2.id]]);
    expect(Object.values(sc1.pending).map((p) => p.command).sort()).toEqual(["g_move_send", "proposal_cancel"]);
    const r2 = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { actionId: send.id } });
    expect(r2.plainText).toContain("Richiesta inviata. Ti avviso appena risponde.");
    const req = (await requestOf(x.b.id))!;
    expect(req).toMatchObject({ status: "pending", requestedBy: "gestore", requestedByUserId: x.s.gestoreId, toFieldId: x.f2.id, toPriceCents: 9500 });
    expect((await bookingRow(x.b.id)).fieldId).toBe(x.f.id);
    expect(await outbox({ kind: "player.move_request", userId: x.p.id })).toHaveLength(1);
    // la proposta e' consumata
    const r3 = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { actionId: send.id } });
    expect(r3.plainText).toContain("non è più disponibile");
    expect(await outbox({ kind: "player.move_request", userId: x.p.id })).toHaveLength(1);
  });

  it("gestore su WhatsApp: una richiesta esplicita va dritta alla scheda («La mando? Dimmi sì o no.») e un solo «sì» la manda, senza il modello", async () => {
    const x = await booked(197);
    const to = slot(197, 22);
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "request_move", args: { booking: x.b.code, date: romeYmd(to), time: hhmm(to), on_decline: "keep", old_slot_outcome: "open" } }] }),
      () => ({ text: "" }),
    ]);
    const r1 = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "proponiglielo alle 22" } });
    expect(r1.plainText).toContain("La mando? Dimmi sì o no.");
    expect(r1.plainText).not.toMatch(/^\d+\) /m);
    expect(await requestOf(x.b.id)).toBeUndefined();
    const noModel = fakeOpenAI([]);
    const r2 = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: phone, input: { text: "Sì" } });
    expect(noModel.remaining()).toBe(0);
    expect(r2.plainText).toContain("Richiesta inviata.");
    expect((await requestOf(x.b.id))!.status).toBe("pending");
  });

  it("gestore: stati del tool (campo non valido, stesso orario, già in attesa, orario passato) senza proposte", async () => {
    const x = await booked(191);
    const other = await booked(192);
    const seen: string[] = [];
    const run = async (args: Record<string, unknown>) => {
      fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { on_decline: "keep", old_slot_outcome: "open", ...args } }] }), (p) => (seen.push(JSON.stringify(p.input)), { text: "ok" })]);
      await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { text: "sposta" } });
    };
    await run({ booking: x.b.code, date: romeYmd(slot(191, 22)), time: "22:00", field_id: other.f.id }); // campo di un'altra struttura
    expect(seen.pop()).toContain("invalid_field");
    await run({ booking: x.b.code, date: romeYmd(x.start), time: hhmm(x.start) }); // stesso orario e campo
    expect(seen.pop()).toContain("same_slot");
    await run({ booking: x.b.code, date: "2020-01-01", time: "20:00" });
    expect(seen.pop()).toContain("start_in_past");
    await run({ booking: x.b.code, date: romeYmd(slot(191, 22)), time: "22:15" }); // non alla mezz'ora (Trello #123)
    expect(seen.pop()).toContain("start_not_aligned");
    await run({ booking: x.b.code, date: romeYmd(slot(191, 22)), time: "22:00" }); // una proposta valida, poi una richiesta gia' in attesa
    expect(seen.pop()).toContain("confirmation_requested");
    expect((await requestMove({ bookingId: x.b.id, startAt: slot(191, 22, 30), oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) })).status).toBe("requested");
    await run({ booking: x.b.code, date: romeYmd(slot(191, 21)), time: "21:00" });
    expect(seen.pop()).toContain("request_pending");
    expect(Object.values(scopeOf(await convOf("pwa", x.s.gestoreId)).proposals).length).toBe(1); // solo la proposta valida di prima
  });

  it("gestore (#103): senza l'esito dell'orario attuale chiede C14 (solo per una proposta valida), «chiuso» senza nota chiede C15; con ogni esito la proposta lo mostra e «Invia richiesta» lo manda", async () => {
    const x = await booked(205);
    const to = slot(205, 22);
    const textsOf = (r: TurnResult) => r.messages.flatMap((m) => m.widgets).map((w) => (w as { text?: string }).text).filter((t): t is string => !!t);
    const seen: Array<Record<string, unknown> | undefined> = [];
    const run = async (args: Record<string, unknown>, text = "sposta") => {
      fakeOpenAI([
        () => ({ calls: [{ name: "request_move", args }] }),
        (p) => {
          const items = (p.input as Array<{ type?: string; output?: string }>).filter((i) => i.type === "function_call_output");
          seen.push(items.length ? JSON.parse(items[items.length - 1]!.output!) : undefined);
          return { text: "ok" };
        },
      ]);
      return handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { text } });
    };
    const base = { booking: x.b.code, date: romeYmd(to), time: hhmm(to), on_decline: "keep" };
    // prenotazione sconosciuta: non_found, la domanda non c'è
    const unknown = await run({ ...base, booking: "CC-ZZZZ" });
    expect(seen.pop()).toMatchObject({ status: "not_found" });
    expect(textsOf(unknown).join("\n")).not.toContain("cosa succede all'orario attuale");
    const noNote = await run({ ...base, old_slot_outcome: "closed" });
    expect(seen.pop()).toMatchObject({ status: "old_slot_note_required" });
    expect(textsOf(noNote)).toContain("Scrivi un motivo. Può comparire come motivo ai giocatori che cercano questo orario.");
    expect(await requestOf(x.b.id)).toBeUndefined();
    for (const [outcome, note, line] of [
      ["busy", undefined, "Orario attuale, se il giocatore accetta: Occupato da terzi"],
      ["closed", "Manutenzione", "Orario attuale, se il giocatore accetta: Chiuso · Manutenzione"],
      ["open", undefined, "Orario attuale, se il giocatore accetta: Torna disponibile"],
    ] as const) {
      const r = await run({ ...base, old_slot_outcome: outcome, ...(note ? { old_slot_note: note } : {}) });
      expect(seen.pop()).toMatchObject({ status: "confirmation_requested" });
      const texts = textsOf(r);
      expect(texts).toContain(line);
      expect(texts.some((t) => t.endsWith("potrà prenotare l'orario attuale subito dopo lo spostamento."))).toBe(outcome === "open");
      if (outcome === "open") {
        await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { actionId: find(r, "Invia richiesta").id } });
        expect(await requestOf(x.b.id)).toMatchObject({ status: "pending", oldSlotOutcome: "open" });
      }
    }
  });

  it("#103: il contesto del giocatore (e le sue istruzioni) non portano l'esito del vecchio orario né la sua nota; quello del gestore sì", async () => {
    const x = await booked(206);
    const to = slot(206, 22);
    const r = await requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "closed", note: "Torneo interno" }, actor: gestoreActor(x.s.gestoreId) });
    expect(r.status).toBe("requested");
    const ctxP = await playerBookingsContext(x.p.id, new Date());
    expect(JSON.stringify(ctxP)).not.toContain("oldSlot");
    expect(JSON.stringify(ctxP)).not.toContain("Torneo interno");
    expect(ctxP[0]!.pendingMove).toMatchObject({ requestedBy: "gestore" });
    expect(formatPlayerBookings(ctxP).join("\n")).not.toContain("Torneo interno");
    const ctxG = await gestoreMoveRequestsContext([x.s.id]);
    expect(ctxG[0]).toMatchObject({ oldSlot: "closed" });
    const line = formatGestoreMoveRequests(ctxG).join("\n");
    expect(line).toContain("orario attuale se accetta: chiuso");
    expect(line).not.toContain("Torneo interno");
  });

  it("giocatore su WhatsApp: l'avviso arma un «sì»/«no» silenzioso (p_move_answer), lastNotice con la richiesta, testo con il prezzo e nota per il modello", async () => {
    const x = await askedByGestore(193);
    const conv = (await convOf("whatsapp", x.phone))!;
    const sc = scopeOf(conv);
    expect(sc.lastNotice).toMatchObject({ kind: "player.move_request", bookingId: x.b.id, requestId: x.requestId });
    expect(Object.values(sc.pending).map((p) => [p.command, p.args.answer]).sort()).toEqual([["p_move_answer", "accept"], ["p_move_answer", "decline"]]);
    expect(sc.last!.options.map((o) => [o.silent, o.yes, o.no])).toEqual([[true, true, undefined], [true, undefined, true]]);
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
    expect(msgs[0]!.text).toContain("chiede di spostare la tua partita");
    expect(msgs[0]!.text).toContain("Il prezzo diventa € 95.");
    expect(msgs[0]!.text).toContain("Ti va bene? Dimmi sì o no.");
    expect(sc.chatNotes.join(" ")).toContain("chiede di spostare la prenotazione");
    expect(sc.chatNotes.join(" ")).toContain("Il prezzo diventa");
    expect(sc.chatNotes.join(" ")).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("giocatore: «sì» scritto autorizza SOLO l'accettazione di quella richiesta; il modello chiama answer_move_request e la prenotazione passa al campo nuovo con il prezzo nuovo", async () => {
    const x = await askedByGestore(194);
    let instructions = "";
    fakeOpenAI([
      (p) => ((instructions = String(p.instructions)), { calls: [{ name: "answer_move_request", args: { answer: "accept" } }] }),
      () => ({ text: "Fatto." }),
    ]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: x.phone, input: { text: "sì" } });
    expect(instructions).toContain(`moveans:${x.requestId}:accept`);
    expect(instructions).toContain("richiesta della struttura di spostare la partita");
    expect((await requestOf(x.b.id))!.status).toBe("accepted");
    const b = await bookingRow(x.b.id);
    expect(b).toMatchObject({ fieldId: x.f2.id, priceCents: 9500, code: x.b.code });
    expect(b.startAt.getTime()).toBe(x.to.getTime());
    // il gestore riceve l'esito
    const res = await outbox({ kind: "gestore.move_result", structureId: x.s.id });
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["accepted"]);
    expect(Object.values(scopeOf(await convOf("whatsapp", x.phone)).pending).filter((p) => p.command === "p_move_answer")).toHaveLength(0);
  });

  it("giocatore: senza il «sì» il modello non accetta (conferma «Accetta lo spostamento» col campo e il prezzo); un «no» rifiuta e il gestore e' avvisato", async () => {
    const x = await askedByGestore(195);
    const seen: string[] = [];
    fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "accept", booking: x.b.code } }] }), (p) => (seen.push(JSON.stringify(p.input)), { text: "Confermi?" })]);
    const r = await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: x.phone, input: { text: "forse sì, ma con calma" } });
    expect(seen[0]).toContain("confirmation_requested");
    expect(seen[0]).toContain("€ 95");
    expect(find(r, "Accetta lo spostamento")).toBeTruthy();
    const info = r.messages.flatMap((m) => m.widgets).find((w) => w.type === "info") as { text: string };
    expect(info.text).toContain(x.f2.name);
    expect(info.text).toContain("€ 95");
    expect((await requestOf(x.b.id))!.status).toBe("pending");
    // una risposta piu lunga di un «no» secco va al modello, che rifiuta col motivo
    fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "decline", reason: "Non posso" } }] }), () => ({ text: "Va bene." })]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: x.phone, input: { text: "no, non posso" } });
    expect(await requestOf(x.b.id)).toMatchObject({ status: "declined", declineReason: "Non posso" });
    expect(await bookingRow(x.b.id)).toMatchObject({ fieldId: x.f.id, priceCents: 8000, status: "BOOKED" });
    const res = await outbox({ kind: "gestore.move_result", structureId: x.s.id });
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["declined"]);
  });

  it("giocatore: il tocco sulle azioni salvate (accetta / rifiuta) esegue e risponde col testo fisso; poi il tocco non vale piu'", async () => {
    const x = await askedByGestore(196);
    const conv = (await convOf("whatsapp", x.phone))!;
    const accept = Object.entries(scopeOf(conv).pending).find(([, p]) => p.args.answer === "accept")![0];
    const r = await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: x.phone, input: { actionId: accept } });
    expect(r.plainText).toContain("Fatto: la prenotazione è spostata.");
    expect((await requestOf(x.b.id))!.status).toBe("accepted");
    const again = await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: x.phone, input: { actionId: accept } });
    expect(again.plainText).toContain("non è più disponibile");

    const y = await askedByGestore(197);
    const dec = Object.entries(scopeOf((await convOf("whatsapp", y.phone))!).pending).find(([, p]) => p.args.answer === "decline")![0];
    const r2 = await handleTurn({ userId: y.p.id, role: "player", channel: "whatsapp", externalKey: y.phone, input: { actionId: dec } });
    expect(r2.plainText).toContain("Va bene, la prenotazione resta com'è.");
    expect((await requestOf(y.b.id))!.status).toBe("declined");
  });

  it("giocatore nella PWA: l'avviso porta la scheda e i pulsanti «Accetta lo spostamento» / «Rifiuta»; il pulsante accetta", async () => {
    const x = await askedByGestore(198, { whatsapp: false });
    const conv = (await convOf("pwa", x.p.id))!;
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
    const actions = (msgs.at(-1)!.widgets as ChatWidget[]).flatMap(actionsOf);
    expect(actions.map((a) => a.label)).toEqual(expect.arrayContaining(["Accetta lo spostamento", "Rifiuta"]));
    const accept = actions.find((a) => a.label === "Accetta lo spostamento")!;
    const r = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { actionId: accept.id } });
    expect(r.plainText).toContain("Fatto: la prenotazione è spostata.");
    expect((await requestOf(x.b.id))!.status).toBe("accepted");
  });

  it("giocatore nella PWA: la proposta ritirata dalla struttura toglie i pulsanti da `pending` e dalle opzioni e lo dice al modello", async () => {
    const x = await askedByGestore(201, { whatsapp: false });
    const conv = (await convOf("pwa", x.p.id))!;
    expect(Object.values(scopeOf(conv).pending).filter((p) => p.command === "p_move_answer")).toHaveLength(2);
    expect(await cancelMoveRequest({ requestId: x.requestId, actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "cancelled" });
    const results = (await outbox({ kind: "player.move_result", userId: x.p.id })).filter((o) => (o.payload as { requestId?: string }).requestId === x.requestId);
    expect(results).toHaveLength(1);
    await processRow({ ...results[0]!, attempts: 1 });
    await flushNotices();
    const after = scopeOf((await convOf("pwa", x.p.id))!);
    expect(Object.values(after.pending).filter((p) => p.command === "p_move_answer")).toHaveLength(0);
    expect(after.last?.options ?? []).toHaveLength(0);
    expect(after.notes.join(" ")).toContain(`la proposta della struttura di spostare la prenotazione #${x.b.code.replace(/^#/, "")} è stata ritirata`);
    // l'ultimo messaggio e' l'esito, senza pulsanti
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
    const last = msgs.at(-1)!;
    expect(last.text).toContain("La struttura ha ritirato la proposta di spostamento");
    expect(((last.widgets ?? []) as ChatWidget[]).flatMap(actionsOf).filter((a) => a.label === "Accetta lo spostamento")).toHaveLength(0);
  });

  it("giocatore su WhatsApp: la proposta ritirata dalla struttura toglie le azioni p_move_answer da `pending`", async () => {
    const x = await askedByGestore(202);
    expect(Object.values(scopeOf((await convOf("whatsapp", x.phone))!).pending).filter((p) => p.command === "p_move_answer").length).toBeGreaterThan(0);
    expect(await cancelMoveRequest({ requestId: x.requestId, actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "cancelled" });
    const results = (await outbox({ kind: "player.move_result", userId: x.p.id })).filter((o) => (o.payload as { requestId?: string }).requestId === x.requestId);
    expect(results).toHaveLength(1);
    fakeOpenAI();
    await processRow({ ...results[0]!, attempts: 1 });
    await flushNotices();
    const after = scopeOf((await convOf("whatsapp", x.phone))!);
    expect(Object.values(after.pending).filter((p) => p.command === "p_move_answer")).toHaveLength(0);
    expect(after.last?.options ?? []).toHaveLength(0);
  });

  it("S4 «waiting»: con una proposta fresca in attesa l'avviso non arma il «sì» silenzioso e lo dice al modello", async () => {
    const x = await booked(199);
    const phone = phoneNo();
    await db.insert(schema.channelLinks).values({ userId: x.p.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    // una conferma gia' mostrata e ancora fresca nella chat del giocatore
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: { booking: x.b.code } }] }), () => ({ text: "Confermi di annullare?" })]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: phone, input: { text: "annulla la partita" } });
    const r = await requestMove({ bookingId: x.b.id, startAt: slot(199, 22), oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) });
    expect(r.status).toBe("requested");
    const [row] = await outbox({ kind: "player.move_request", userId: x.p.id });
    fakeOpenAI();
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    const sc = scopeOf(await convOf("whatsapp", phone));
    expect(Object.values(sc.pending).filter((p) => p.command === "p_move_answer")).toHaveLength(0);
    expect(sc.chatNotes.join(" ")).toContain("c'era in sospeso");
  });

  it("prompt: giocatore e gestore vedono la richiesta in attesa; l'ultimo avviso sparisce quando non e' piu' in attesa; le regole ci sono solo col flag", async () => {
    const x = await askedByGestore(200);
    const tp = { user: { id: x.p.id, role: "player", structureIds: [], name: "x" }, conv: { scope: scopeOf((await convOf("whatsapp", x.phone))!) }, now: new Date(), brand: { ...agentForms("Gaia"), serviceName: "Campo Test" }, authorized: new Set<string>(), channel: "whatsapp" } as never;
    const pText = await buildInstructions(tp);
    expect(pText).toContain("la struttura chiede di spostare a");
    expect(pText).toContain("answer_move_request");
    expect(pText).toContain("Ultimo avviso in questa chat: richiesta della struttura di spostare la partita");
    expect(pText).not.toContain("Non puoi telefonare al giocatore");
    const gConv = { scope: { agent: { proposals: {}, pending: {}, notes: [], chatNotes: [], noticeKeys: [] } } };
    const tg = { user: { id: x.s.gestoreId, role: "gestore", structureIds: [x.s.id], name: "G" }, conv: { scope: (gConv.scope as { agent: AgentScope }).agent }, now: new Date(), brand: { ...agentForms("Gaia"), serviceName: "Campo Test" }, authorized: new Set<string>(), channel: "pwa" } as never;
    const gText = await buildInstructions(tg);
    expect(gText).toContain("Spostamenti proposti dal gestore, in attesa della risposta del giocatore");
    expect(gText).toContain("request_move");
    setDomainConfig({ moveRequests: false });
    expect(await buildInstructions(tg)).not.toContain("Il gestore può chiedere al giocatore di spostare una partita");
    setDomainConfig({ moveRequests: true });
    // richiesta chiusa: l'ultimo avviso non e' piu' nel contesto del giocatore
    await handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: x.phone, input: { actionId: Object.entries(scopeOf((await convOf("whatsapp", x.phone))!).pending).find(([, p]) => p.args.answer === "decline")![0] } });
    expect(await buildInstructions(tp)).not.toContain("Ultimo avviso in questa chat: richiesta della struttura");
  });

  it("gestore.move_result: nella chat WhatsApp del gestore il testo registrato e la nota per il modello (rifiutato: puo' annullare scrivendolo)", async () => {
    const x = await booked(201);
    const phone = phoneNo();
    await db.insert(schema.channelLinks).values({ userId: x.s.gestoreId, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    const r = await requestMove({ bookingId: x.b.id, startAt: slot(201, 22), oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) });
    const { answerMoveRequest } = await import("../../src/domain");
    await answerMoveRequest({ requestId: (r as { requestId: string }).requestId, answer: "decline", actor: { userId: x.p.id, role: "player", channel: "pwa" } });
    const [row] = await outbox({ kind: "gestore.move_result", structureId: x.s.id });
    fakeOpenAI();
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    const conv = (await convOf("whatsapp", phone))!;
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
    expect(msgs[0]!.text).toMatch(/^Il giocatore non ha accettato lo spostamento #/);
    expect(msgs[0]!.text).toContain("Se devi annullarla scrivimelo.");
    const sc = scopeOf(conv);
    expect(sc.lastNotice).toMatchObject({ kind: "gestore.move_result", bookingId: x.b.id });
    // testo uguale sui due canali: una sola nota, nella chat dell'app (D76)
    expect(sc.notes).toEqual([]);
    const app = scopeOf(await convOf("pwa", x.s.gestoreId)).notes.join(" ");
    expect(app).toContain("rifiutato dal giocatore");
    expect(app).toContain("cancel_booking");
  });
  it("S8 Telegram: la richiesta di spostamento arriva senza tastiera e un «sì» scritto accetta", async () => {
    const x = await booked(201);
    const chat = String(Math.floor(1e9 + Math.random() * 8e9));
    await db.insert(schema.channelLinks).values({ userId: x.p.id, provider: "telegram", externalUserId: chat, chatId: chat, isPrimary: true });
    const r = await requestMove({ bookingId: x.b.id, startAt: slot(201, 22), fieldId: x.f2.id, oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) });
    expect(r.status).toBe("requested");
    const [row] = await outbox({ kind: "player.move_request", userId: x.p.id });
    fakeOpenAI();
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    const msg = sent.telegram.filter((m) => m.chatId === chat).at(-1)!;
    expect(msg.keyboard).toBeUndefined();
    expect(msg.text).toContain("Ti va bene? Dimmi sì o no.");
    fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "accept" } }] }), () => ({ text: "Fatto." })]);
    await handleTurn({ userId: x.p.id, role: "player", channel: "telegram", externalKey: chat, input: { text: "sì" } });
    expect((await requestOf(x.b.id))!.status).toBe("accepted");
  });

  /* ───────── Trello #111: il rifiuto che annulla ───────── */

  const textsOf = (r: TurnResult) => r.messages.flatMap((m) => m.widgets).map((w) => (w as { text?: string }).text).filter((t): t is string => !!t);

  it("#111 gestore: request_move senza on_decline chiede prima il rifiuto (poi il vecchio orario); la scheda mostra la scelta e «Invia richiesta» la manda", async () => {
    const x = await booked(210);
    const to = slot(210, 22);
    const seen: Array<Record<string, unknown> | undefined> = [];
    const run = async (args: Record<string, unknown>) => {
      fakeOpenAI([
        () => ({ calls: [{ name: "request_move", args }] }),
        (p) => {
          const items = (p.input as Array<{ type?: string; output?: string }>).filter((i) => i.type === "function_call_output");
          seen.push(items.length ? JSON.parse(items[items.length - 1]!.output!) : undefined);
          return { text: "ok" };
        },
      ]);
      return handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { text: "sposta" } });
    };
    const base = { booking: x.b.code, date: romeYmd(to), time: hhmm(to) };
    const noDecline = await run({ ...base, old_slot_outcome: "open" });
    expect(seen.pop()).toMatchObject({ status: "on_decline_required" });
    expect(textsOf(noDecline)).toEqual(["Se il giocatore rifiuta, annullo la prenotazione o la lascio com'è?"]);
    expect(Object.values(scopeOf(await convOf("pwa", x.s.gestoreId)).proposals)).toHaveLength(0);
    // l'ordine come nel form: prima il rifiuto, poi il vecchio orario (con cancel vale anche per il rifiuto)
    // senza old_slot_outcome (facoltativo, mai chiesto): scheda senza la riga dell'orario attuale e nessuna domanda
    const noOld = await run({ ...base, on_decline: "cancel" });
    expect(seen.pop()).toMatchObject({ status: "confirmation_requested" });
    expect(textsOf(noOld)).toContain("Se il giocatore rifiuta: la prenotazione viene annullata");
    expect(textsOf(noOld).join(" ")).not.toContain("rario attuale");
    const lastProposal = Object.values(scopeOf(await convOf("pwa", x.s.gestoreId)).proposals).pop() as { oldSlot?: unknown };
    expect(lastProposal.oldSlot).toBeUndefined();
    // cancel: la scheda lo dice, il vecchio orario vale anche per il rifiuto
    const cancel = await run({ ...base, on_decline: "cancel", old_slot_outcome: "closed", old_slot_note: "Manutenzione" });
    expect(seen.pop()).toMatchObject({ status: "confirmation_requested" });
    expect(textsOf(cancel)).toEqual(expect.arrayContaining(["Se il giocatore rifiuta: la prenotazione viene annullata", "Orario attuale, se il giocatore accetta o rifiuta: Chiuso · Manutenzione"]));
    const open = await run({ ...base, on_decline: "cancel", old_slot_outcome: "open" });
    seen.pop();
    expect(textsOf(open).some((t) => t.endsWith("potrà prenotare l'orario attuale subito dopo lo spostamento o l'annullamento."))).toBe(true);
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { actionId: find(open, "Invia richiesta").id } });
    expect(await requestOf(x.b.id)).toMatchObject({ status: "pending", onDecline: "cancel", oldSlotOutcome: "open" });
    const [row] = await outbox({ kind: "player.move_request", userId: x.p.id });
    expect(row!.payload).toMatchObject({ onDecline: "cancel" });
  });

  it("#111 gestore: con keep la scheda dice che la prenotazione resta e la richiesta parte keep", async () => {
    const x = await booked(211);
    const to = slot(211, 22);
    fakeOpenAI([() => ({ calls: [{ name: "request_move", args: { booking: x.b.code, date: romeYmd(to), time: hhmm(to), on_decline: "keep", old_slot_outcome: "busy" } }] }), () => ({ text: "ok" })]);
    const r = await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { text: "sposta" } });
    expect(textsOf(r)).toEqual(expect.arrayContaining(["Se il giocatore rifiuta: la prenotazione resta com'è", "Orario attuale, se il giocatore accetta: Occupato da terzi"]));
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: x.s.gestoreId, input: { actionId: find(r, "Invia richiesta").id } });
    expect(await requestOf(x.b.id)).toMatchObject({ status: "pending", onDecline: "keep" });
  });

  it("#111 gestore: il contesto dice se un rifiuto annulla", async () => {
    const x = await askedByGestore(212, { onDecline: "cancel" });
    const ctx = await gestoreMoveRequestsContext([x.s.id]);
    const lines = formatGestoreMoveRequests(ctx).join("\n");
    expect(lines).toContain("se il giocatore rifiuta la prenotazione viene annullata");
    expect(lines).toContain("orario attuale se accetta o rifiuta");
    const y = await askedByGestore(213, { onDecline: "keep" });
    expect(formatGestoreMoveRequests(await gestoreMoveRequestsContext([y.s.id])).join("\n")).toContain("se rifiuta resta com'è");
  });

  describe("giocatore: proposta che annulla se rifiuta (#111)", () => {
    const wa = (x: { p: { id: string }; phone: string }, input: Parameters<typeof handleTurn>[0]["input"]) => handleTurn({ userId: x.p.id, role: "player", channel: "whatsapp", externalKey: x.phone, input });
    const confirmWidgetOf = (r: TurnResult) => find(r, "Sì, annulla");

    it("l'avviso: «No, annulla» silenzioso, testo e nota per il modello dicono che un «no» va confermato", async () => {
      const x = await askedByGestore(214, { onDecline: "cancel" });
      const conv = (await convOf("whatsapp", x.phone))!;
      const sc = scopeOf(conv);
      const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
      expect(msgs[0]!.text).toContain("Se non accetti, la prenotazione viene annullata. Dimmi sì o no. Finché non rispondi resta tutto com'è.");
      expect(msgs[0]!.text).not.toContain("Ti va bene?");
      expect(sc.last!.options.map((o) => o.label)).toEqual(["Sì, va bene", "No, annulla"]);
      expect(sc.chatNotes.join(" ")).toContain("un «no» va confermato");
      expect(sc.chatNotes.join(" ")).not.toContain("un «no» rifiuta");
      // con keep tutto come prima
      const y = await askedByGestore(215, { onDecline: "keep" });
      const sy = scopeOf((await convOf("whatsapp", y.phone))!);
      expect(sy.last!.options.map((o) => o.label)).toEqual(["Accetta lo spostamento", "Rifiuta"]);
      expect(sy.chatNotes.join(" ")).toContain("un «no» rifiuta");
    });

    it.each([["sì"], ["sì, annulla"], ["confermo"]])("«no» scritto: il tool chiede conferma e non annulla; «%s» annulla e risponde col testo fisso", async (yes) => {
      const x = await askedByGestore(216 + ["sì", "sì, annulla", "confermo"].indexOf(yes), { onDecline: "cancel" });
      const outputs: string[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "answer_move_request", args: { answer: "decline" } }] }),
        (p) => {
          const items = (p.input as Array<{ type?: string; output?: string }>).filter((i) => i.type === "function_call_output");
          outputs.push(items.at(-1)!.output!);
          return { text: "Se rifiuti, la prenotazione viene annullata. Confermi?" };
        },
      ]);
      const r = await wa(x, { text: "no" });
      expect(JSON.parse(outputs[0]!)).toMatchObject({ status: "confirmation_required", question: expect.stringContaining("viene annullata. Confermi?") });
      expect(await requestOf(x.b.id)).toMatchObject({ status: "pending" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED" });
      expect(confirmWidgetOf(r)).toBeTruthy();
      fakeOpenAI();
      const r2 = await wa(x, { text: yes });
      expect(r2.plainText).toMatch(/Ok, la prenotazione di .+ è annullata\./);
      expect(await requestOf(x.b.id)).toMatchObject({ status: "declined" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore" });
      const res = await outbox({ kind: "gestore.move_result", structureId: x.s.id });
      expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["declined_cancelled"]);
      expect(res[0]!.payload).toMatchObject({ oldSlotOutcome: "open" });
    });

    it("«no aspetta» dopo la domanda non annulla", async () => {
      const x = await askedByGestore(219, { onDecline: "cancel" });
      fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "decline" } }] }), () => ({ text: "Se rifiuti, la prenotazione viene annullata. Confermi?" })]);
      await wa(x, { text: "no" });
      fakeOpenAI([() => ({ text: "Ok, aspetto." })]);
      await wa(x, { text: "no aspetta" });
      expect(await requestOf(x.b.id)).toMatchObject({ status: "pending" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED" });
    });

    it("un «sì» scritto oltre 10 minuti dopo la domanda non annulla e lo dice", async () => {
      const x = await askedByGestore(224, { onDecline: "cancel" });
      fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "decline" } }] }), () => ({ text: "Se rifiuti, la prenotazione viene annullata. Confermi?" })]);
      await wa(x, { text: "no" });
      // la conferma di 11 minuti fa
      const conv = (await convOf("whatsapp", x.phone))!;
      const scope = conv.scope as { agent: AgentScope };
      for (const a of Object.values(scope.agent.pending)) if (a.args.confirmedAt) a.args.confirmedAt = new Date(Date.now() - 11 * 60_000).toISOString();
      await db.update(schema.conversations).set({ scope }).where(eq(schema.conversations.id, conv.id));
      fakeOpenAI();
      const r = await wa(x, { text: "sì" });
      expect(r.plainText).toContain("La conferma è scaduta");
      // «Accetta lo spostamento» resta: la richiesta e' ancora in attesa
      const sc = scopeOf((await convOf("whatsapp", x.phone))!);
      expect(Object.values(sc.pending).some((a) => a.command === "p_move_answer" && a.args.answer === "accept")).toBe(true);
      expect(await requestOf(x.b.id)).toMatchObject({ status: "pending" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED" });
    });

    it.each([["no"], ["no annulla"]])("dopo la conferma «Accetta lo spostamento» un «%s» scritto non annulla: chiede «Confermi?»; poi «sì» annulla", async (typed) => {
      const x = await askedByGestore(225 + (typed === "no" ? 0 : 1), { onDecline: "cancel" });
      fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "accept", booking: x.b.code } }] }), () => ({ text: "Confermi?" })]);
      const r0 = await wa(x, { text: "forse sì, ma con calma" });
      expect(find(r0, "No, annulla")).toBeTruthy();
      expect(find(r0, "Sì, va bene")).toBeTruthy();
      fakeOpenAI();
      const r = await wa(x, { text: typed });
      expect(r.plainText).toMatch(/Se rifiuti, la prenotazione di .+ viene annullata. Confermi?/);
      expect(r.plainText).not.toContain("Dimmi sì per confermare");
      expect(await requestOf(x.b.id)).toMatchObject({ status: "pending" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED" });
      const r2 = await wa(x, { text: "sì" });
      expect(r2.plainText).toMatch(/Ok, la prenotazione di .+ è annullata./);
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED" });
    });

    it("proposta che annulla: un «sì, va bene» scritto autorizza l'accettazione (etichetta «Sì, va bene»)", async () => {
      const x = await askedByGestore(227, { onDecline: "cancel" });
      fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "accept" } }] }), () => ({ text: "Fatto." })]);
      await wa(x, { text: "sì, va bene" });
      expect((await requestOf(x.b.id))!.status).toBe("accepted");
    });

    it("il tocco WhatsApp su «No» non annulla: risponde «Confermi?» e un «sì» scritto annulla", async () => {
      const x = await askedByGestore(220, { onDecline: "cancel" });
      fakeOpenAI();
      const args = { requestId: x.requestId, bookingId: x.b.id, answer: "decline" };
      const r = await wa(x, { tap: { label: "No, annulla", command: "p_move_answer", args, idempotencyKey: "wa:btn:t111" } });
      expect(r.plainText).toMatch(/Se rifiuti, la prenotazione di .+ viene annullata\. Confermi\?/);
      expect(await requestOf(x.b.id)).toMatchObject({ status: "pending" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED" });
      const r2 = await wa(x, { text: "sì" });
      expect(r2.plainText).toMatch(/Ok, la prenotazione di .+ è annullata\./);
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED" });
    });

    it("il tocco su «No» di una proposta keep rifiuta subito, come prima", async () => {
      const x = await askedByGestore(221, { onDecline: "keep" });
      fakeOpenAI();
      const r = await wa(x, { tap: { label: "No, resta così", command: "p_move_answer", args: { requestId: x.requestId, bookingId: x.b.id, answer: "decline" }, idempotencyKey: "wa:btn:t112" } });
      expect(r.plainText).toContain("Va bene, la prenotazione resta com'è.");
      expect(await requestOf(x.b.id)).toMatchObject({ status: "declined" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED" });
    });

    it("PWA: il pulsante «No, annulla» della scheda esegue subito e risponde «Ok, la prenotazione di … è annullata.»", async () => {
      const x = await askedByGestore(222, { whatsapp: false, onDecline: "cancel" });
      const conv = (await convOf("pwa", x.p.id))!;
      const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
      const actions = (msgs.at(-1)!.widgets as ChatWidget[]).flatMap(actionsOf);
      expect(actions.map((a) => a.label)).toEqual(expect.arrayContaining(["Sì, va bene", "No, annulla"]));
      expect(actions.map((a) => a.label)).not.toContain("Rifiuta");
      const no = actions.find((a) => a.label === "No, annulla")!;
      const r = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { actionId: no.id } });
      expect(r.plainText).toMatch(/Ok, la prenotazione di .+ è annullata\./);
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore" });
    });

    it("PWA: un «no» scritto chiede conferma; il «sì» scritto la conferma (il modello richiama il tool con l'autorizzazione)", async () => {
      const x = await askedByGestore(223, { whatsapp: false, onDecline: "cancel" });
      fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "decline" } }] }), () => ({ text: "Se rifiuti, la prenotazione viene annullata. Confermi?" })]);
      const r = await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "no" } });
      expect(confirmWidgetOf(r)).toBeTruthy();
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED" });
      fakeOpenAI([() => ({ calls: [{ name: "answer_move_request", args: { answer: "decline" } }] }), () => ({ text: "Fatto." })]);
      await handleTurn({ userId: x.p.id, role: "player", channel: "pwa", externalKey: x.p.id, input: { text: "sì, annulla" } });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED" });
    });
  });

});
