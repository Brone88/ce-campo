import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { World, bookedSlot, bookingOfSearch, closeDb, db, delegate, hasDb, migrateOnce, outbox, resetConfig, schema, search, slot } from "./helpers";
import { closeStructure, dayRange, domainCommands, getActiveSearch } from "../../src/domain";
import { handleTurn, type TurnResult } from "../../src/agent";
import { legacyReportConflict } from "./legacy-conflict";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import type { ChatAction, ChatWidget } from "@cecampo/shared";

type Step = (params: { input: unknown }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };
interface Item {
  type?: string;
  role: string;
  content: string;
}

/**
 * Client OpenAI finto: `conversations.items.create` REGISTRA le chiamate, cosi le asserzioni sono sul contenuto
 * e non su un errore inghiottito. Con `items: false` manca del tutto (come un SDK/provider che fallisce).
 */
function fakeOpenAI(script: Step[] = [], opts: { items?: boolean } = {}) {
  const itemCalls: Array<{ conversationId: string; items: Item[] }> = [];
  const modelInputs: unknown[] = [];
  let n = 0;
  const conversations: Record<string, unknown> = { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }) };
  if (opts.items !== false) {
    conversations.items = {
      create: async (conversationId: string, params: { items: Item[] }) => {
        itemCalls.push({ conversationId, items: params.items });
        return { data: [], first_id: `item_${++n}` };
      },
    };
  } else {
    conversations.items = {
      create: async () => {
        throw new Error("items down");
      },
    };
  }
  setOpenAIClient({
    conversations,
    responses: {
      create: async (params: { input: unknown }) => {
        modelInputs.push(params.input);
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
  return { itemCalls, modelInputs, remaining: () => script.length };
}

const actionsOf = (w: ChatWidget): ChatAction[] => {
  switch (w.type) {
    case "actions":
    case "transcript":
    case "interval_picker":
      return w.actions;
    case "result_card":
      return w.actions ?? [];
    case "structure_picker":
    case "search_confirm":
      return [w.action];
    default:
      return [];
  }
};
const allActions = (r: TurnResult) => r.messages.flatMap((m) => m.widgets.flatMap(actionsOf));
const find = (r: TurnResult, label: string) => {
  const a = allActions(r).find((x) => x.label === label);
  if (!a) throw new Error(`action "${label}" not found in ${JSON.stringify(allActions(r).map((x) => x.label))}`);
  return a;
};
const assistant = (r: TurnResult) => r.messages.find((m) => m.role === "assistant")!;

describe.skipIf(!hasDb)("deterministic turns: outcome told to the model, executed actions leave scope.pending", () => {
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

  const say = (userId: string, text: string, role: "player" | "gestore", channel: "pwa" | "telegram" | "whatsapp" = "pwa", key = userId) =>
    handleTurn({ userId, role, channel, externalKey: key, input: { text } });
  const click = (userId: string, actionId: string, role: "player" | "gestore") =>
    handleTurn({ userId, role, channel: "pwa", externalKey: userId, input: { actionId } });
  const pendingOf = async (userId: string, key = userId, channel = "pwa") => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    expect(c!.channel).toBe(channel);
    return (c!.scope as { agent: { pending: Record<string, { command: string }> } }).agent.pending;
  };

  const scopeOf = async (key: string) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    type Agent = { pending: Record<string, { command: string }>; proposals: Record<string, unknown>; last?: { options: Array<{ n: number; actionId: string }>; carried?: boolean } };
    return { id: c!.id, agent: (c!.scope as { agent: Agent }).agent };
  };

  async function bookedGestore() {
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(5, 20);
    await delegate(s, f.id, start);
    // un'alternativa in un'altra struttura: la segnalazione lascia il conflitto aperto (senza, la prenotazione si chiude)
    const s2 = await w.structure();
    const f2 = await w.field(s2.id);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [s.id, s2.id], auto: true, radiusKm: 48 });
    const b = await bookingOfSearch((await search(p.id, start)).id);
    expect(b!.structureId).toBe(s.id);
    // il gestore ha già ricevuto l'avviso di prenotazione
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.bookingId, b!.id));
    return { s, b: b! };
  }

  it("a plain «sì» on «Annulla la prenotazione» tells the model label+outcome, drops the action and a later «sì» authorizes nothing", async () => {
    const { s, b } = await bookedGestore();
    const key = `wa-${s.gestoreId}`;
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "already_busy" } }] }),
      () => ({ text: "Ho preparato la segnalazione: confermi?" }),
    ]);
    const r1 = await say(s.gestoreId, "il campo risulta occupato", "gestore", "whatsapp", key);
    const send = find(r1, "Annulla la prenotazione");
    expect(r1.plainText).toContain("Dimmi sì per confermare.");
    expect(r1.plainText).not.toMatch(/^\d+\) /m);
    expect((await pendingOf(s.gestoreId, key, "whatsapp"))[send.id]?.command).toBe("conflict_report");
    expect(fake.itemCalls).toHaveLength(0);

    const r2 = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(fake.remaining()).toBe(0);
    expect(r2.plainText).toContain("Prenotazione annullata. Il giocatore riceve il motivo.");
    const [booking] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(booking!.status).toBe("CANCELLED");

    // l'azione eseguita non e piu in pending
    expect((await pendingOf(s.gestoreId, key, "whatsapp"))[send.id]).toBeUndefined();

    // l'esito e entrato nella conversazione OpenAI: utente = etichetta (non «1»), assistente = esito
    expect(fake.itemCalls).toHaveLength(1);
    const [call] = fake.itemCalls;
    expect(call!.items).toHaveLength(2);
    expect(call!.items[0]).toMatchObject({ type: "message", role: "user", content: "Annulla la prenotazione" });
    expect(call!.items[1]).toMatchObject({ type: "message", role: "assistant" });
    expect(call!.items[1]!.content).toContain("Prenotazione annullata. Il giocatore riceve il motivo.");

    // un «sì» successivo non riesegue nulla: il modello vede la richiesta di conferma, non «done»
    const fake2 = fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "already_busy" } }] }),
      () => ({ text: "Serve la tua conferma." }),
    ]);
    const r3 = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(fake2.remaining()).toBe(0);
    expect(JSON.stringify(fake2.modelInputs[1])).toContain("confirmation_requested");
    expect(JSON.stringify(fake2.modelInputs[1])).not.toContain('\\"done\\"');
    expect(r3.plainText).not.toContain("Prenotazione annullata. Il giocatore riceve il motivo.");
    expect(fake2.itemCalls).toHaveLength(0); // turno col modello: nessun item aggiunto a mano
    // nessuna seconda segnalazione
    expect((await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b.id)))).toHaveLength(1);
  });

  it("siblings: answering one verification row drops its yes/no but keeps the other row's", async () => {
    const s = await w.structure();
    const s2 = await w.structure();
    await db.update(schema.structures).set({ managerUserId: s.gestoreId }).where(eq(schema.structures.id, s2.id));
    const f1 = await w.field(s.id, { name: `Campo 1 ${w.tag}` });
    const f2 = await w.field(s2.id, { name: `Campo 2 ${w.tag}` });
    const { createSearch } = await import("../../src/domain");
    const p1 = await w.player({ order: [f1.id], excluded: [f2.id] });
    const p2 = await w.player({ order: [f2.id], excluded: [f1.id] });
    expect((await createSearch(p1.id, { startAt: new Date("2037-06-10T18:00:00.000Z"), footballType: 5 })).ok).toBe(true);
    expect((await createSearch(p2.id, { startAt: new Date("2037-06-11T18:00:00.000Z"), footballType: 5 })).ok).toBe(true);
    fakeOpenAI([() => ({ calls: [{ name: "list_pending_checks", args: {} }] }), () => ({ text: "Hai due verifiche." })]);
    const r1 = await say(s.gestoreId, "ci sono verifiche?", "gestore");
    // una verifica per campo e per ricerca: piu righe, ognuna col proprio sì/no
    const cards = assistant(r1).widgets.filter((x) => x.type === "result_card");
    expect(cards.length).toBeGreaterThanOrEqual(2);
    const firstIds = actionsOf(cards[0]!).map((a) => a.id);
    const secondIds = actionsOf(cards[1]!).map((a) => a.id);
    expect(firstIds).toHaveLength(2);
    expect(secondIds).toHaveLength(2);

    const fake = fakeOpenAI([]);
    await click(s.gestoreId, firstIds[0]!, "gestore");
    const pending = await pendingOf(s.gestoreId);
    for (const id of firstIds) expect(pending[id]).toBeUndefined();
    for (const id of secondIds) expect(pending[id]).toBeTruthy();
    expect(fake.itemCalls).toHaveLength(1);
    expect(fake.itemCalls[0]!.items[0]!.content).toBe("Sì, libero");
  });

  it("an old «Salva come predefinito» action replies stale, saves nothing and leaves «Autorizza» pending", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: "2037-06-03", time: "21:00", football_type: 5, near_me: true } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ecco il riepilogo." }),
    ]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me", "player");
    const authorize = find(r1, "Avvia ricerca disponibilità");
    // il nuovo riepilogo non offre più l'azione: ne resta una vecchia nei messaggi salvati
    expect(allActions(r1).map((a) => a.label)).not.toContain("Salva come predefinito");
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, p.id));
    const scope = (c!.scope as { agent: { pending: Record<string, Record<string, unknown>> } }).agent;
    const old = scope.pending[authorize.id]!;
    await db
      .update(schema.conversations)
      .set({ scope: { agent: { ...scope, pending: { ...scope.pending, "legacy-save": { ...old, command: "save_search_default", label: "Salva come predefinito", yes: false } } } } })
      .where(eq(schema.conversations.id, c!.id));
    const fake = fakeOpenAI([]);
    const r2 = await click(p.id, "legacy-save", "player");
    expect(assistant(r2).text).toBe("Questa azione non è più disponibile.");
    const pending = await pendingOf(p.id);
    expect(pending[authorize.id]?.command).toBe("authorize_search");
    expect(fake.itemCalls).toHaveLength(1);
    const [prefs] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect(prefs!.automaticBookingDefault).toBe(true); // il predefinito non si tocca da qui
  });

  it("a refused command (stale) keeps the action pending and tells the model", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: "2037-06-03", time: "21:00", football_type: 5, near_me: true } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ecco il riepilogo." }),
    ]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me", "player");
    const authorize = find(r1, "Avvia ricerca disponibilità");
    // il riepilogo salvato non corrisponde piu: il comando e rifiutato (stale)
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, p.id));
    const scope = (c!.scope as { agent: Record<string, unknown> }).agent;
    await db
      .update(schema.conversations)
      .set({ scope: { agent: { ...scope, recap: undefined } } })
      .where(eq(schema.conversations.id, c!.id));
    const fake = fakeOpenAI([]);
    const r2 = await click(p.id, authorize.id, "player");
    expect(assistant(r2).text).toBe("Questa azione non è più disponibile.");
    expect((await pendingOf(p.id))[authorize.id]?.command).toBe("authorize_search");
    expect(fake.itemCalls).toHaveLength(1);
    expect(fake.itemCalls[0]!.items[1]!.content).toBe("Questa azione non è più disponibile.");
  });

  it("an unknown action id (stale branch) tells the model nothing", async () => {
    const { s } = await bookedGestore();
    const fake = fakeOpenAI([]);
    const r = await click(s.gestoreId, "inesistente", "gestore");
    expect(assistant(r).text).toBe("Questa azione non è più disponibile.");
    expect(fake.itemCalls).toHaveLength(0);
  });

  it("a failing items.create does not change the reply (action still runs, notes remain)", async () => {
    const { s, b } = await bookedGestore();
    const key = `wa-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "closure" } }] }),
      () => ({ text: "Confermi?" }),
    ]);
    await say(s.gestoreId, "il campo e chiuso", "gestore", "whatsapp", key);
    fakeOpenAI([], { items: false });
    const r = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(r.plainText).toContain("Prenotazione annullata. Il giocatore riceve il motivo.");
    const [booking] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(booking!.status).toBe("CANCELLED");
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    const notes = (c!.scope as { agent: { notes: string[] } }).agent.notes;
    expect(notes.some((n) => n.includes("ha annullato la prenotazione"))).toBe(true);
  });

  it("two «Annulla la prenotazione» in one message: «sì <codice>» runs one, the other stays by name only, a later «sì» goes to the model and runs nothing", async () => {
    const { s, b } = await bookedGestore();
    const [fieldRow] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    const fieldId = fieldRow!.fieldId;
    const start2 = slot(6, 20);
    await delegate(s, fieldId, start2);
    const p2 = await w.player({ order: [fieldId], auto: true });
    const b2 = (await bookingOfSearch((await search(p2.id, start2)).id))!;
    const key = `wa-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "already_busy" } }] }),
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b2.id, reason: "already_busy" } }] }),
      () => ({ text: "Due segnalazioni pronte." }),
    ]);
    const r1 = await say(s.gestoreId, "due campi occupati", "gestore", "whatsapp", key);
    const sends = allActions(r1).filter((a) => a.label === "Annulla la prenotazione");
    expect(sends).toHaveLength(2);
    const [first, second] = sends;
    expect((await scopeOf(key)).agent.last!.options.map((o) => o.actionId)).toEqual([first!.id, second!.id]);

    fakeOpenAI([]);
    await say(s.gestoreId, `sì ${b.code}`, "gestore", "whatsapp", key);
    const after = await scopeOf(key);
    expect(after.agent.pending[first!.id]).toBeUndefined();
    expect(after.agent.pending[second!.id]?.command).toBe("conflict_report"); // altro widget: resta
    expect(after.agent.last!.options.map((o) => o.actionId)).toEqual([second!.id]); // il turno non azzera le opzioni
    expect(after.agent.last!.carried).toBe(true); // ma restano «portate avanti»: un sì all'esito non le esegue

    // un «sì» (o «ok») all'esito NON annulla la seconda: va al modello, che qui risponde solo a parole
    const fake = fakeOpenAI([() => ({ text: "ok" })]);
    await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(fake.remaining()).toBe(0);
    const [b1] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    const [b2after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b2.id));
    expect(b1!.status).toBe("CANCELLED"); // la prima, annullata dal «sì <codice>»
    expect(b2after!.status).toBe("BOOKED"); // la seconda resta
    expect((await scopeOf(key)).agent.pending[second!.id]?.command).toBe("conflict_report");
  });

  it("«sì» through the model: a successful gated tool drops the executed action from pending and from scope.last", async () => {
    const { s, b } = await bookedGestore();
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "other", details: "Campo allagato" } }] }),
      () => ({ text: "Confermi l'invio?" }),
    ]);
    const r1 = await say(s.gestoreId, "segnala", "gestore");
    const send = find(r1, "Annulla la prenotazione");
    expect((await scopeOf(s.gestoreId)).agent.pending[send.id]).toBeTruthy();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "other", details: "Campo allagato" } }] }),
      () => ({ text: "Inviata." }),
    ]);
    await say(s.gestoreId, "sì", "gestore");
    expect(JSON.stringify(fake.modelInputs[1])).toContain("done");
    const [booking] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(booking!.status).toBe("CANCELLED");
    const sc = await scopeOf(s.gestoreId);
    expect(sc.agent.pending[send.id]).toBeUndefined();
    expect((sc.agent.last?.options ?? []).some((o) => o.actionId === send.id)).toBe(false);
  });

  it("«Altro» without a reason: the tool answers details_required (no gate, no write); the chat button asks the reason and stays pending", async () => {
    const { s, b } = await bookedGestore();
    // tool: the model must ask; nothing to confirm yet
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "other" } }] }),
      () => ({ text: "Qual è il motivo?" }),
    ]);
    const r1 = await say(s.gestoreId, "annulla, altro", "gestore");
    expect(JSON.stringify(fake.modelInputs[1])).toContain("details_required");
    expect(allActions(r1).some((a) => a.label === "Annulla la prenotazione")).toBe(false);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");

    // button «Altro» of the reason picker: fixed question, done:false (the action stays), note for the model
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id } }] }),
      () => ({ text: "Scegli." }),
    ]);
    const r2 = await say(s.gestoreId, "segnala", "gestore");
    const other = find(r2, "Altro");
    fakeOpenAI([]);
    const r3 = await click(s.gestoreId, other.id, "gestore");
    expect(r3.plainText).toContain("Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore.");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");
    expect(await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b.id))).toHaveLength(0);
    expect((await pendingOf(s.gestoreId))[other.id]?.command).toBe("conflict_report");
    // the picker labels the external reason as the gestore reads it
    expect(find(r2, "Prenotazione esterna")).toBeTruthy();
  });

  it("«Altro» end to end: button asks, the note reaches the model, the written reason is confirmed and ends in the conflict", async () => {
    const { s, b } = await bookedGestore();
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: { booking: b.id } }] }), () => ({ text: "Scegli." })]);
    const other = find(await say(s.gestoreId, "segnala", "gestore"), "Altro");
    fakeOpenAI([]);
    const r1 = await click(s.gestoreId, other.id, "gestore");
    expect(r1.plainText).toContain("Qual è il motivo?");
    expect(((await scopeOf(s.gestoreId)).agent as unknown as { notes: string[] }).notes.join(" ")).toContain(`prenotazione #${b.code} e gli è stato chiesto il motivo e se si può giocare lo stesso`);

    // the gestore writes the reason: the model sees the note with the booking code and proposes the confirmation
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "other", details: "Campo allagato" } }] }),
      () => ({ text: "Confermi?" }),
    ]);
    const r2 = await say(s.gestoreId, "Campo allagato", "gestore");
    expect(fake.remaining()).toBe(0);
    expect(JSON.stringify(r2.messages.flatMap((m) => m.widgets))).toContain("Motivo per il giocatore: «Campo allagato»");
    const send = find(r2, "Annulla la prenotazione");
    expect(await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b.id))).toHaveLength(0);

    fakeOpenAI([]);
    await click(s.gestoreId, send.id, "gestore");
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b.id));
    expect(cf).toMatchObject({ reasonCode: "other", details: "Campo allagato" });
  });

  it("i pulsanti dei motivi non annullano al tocco: conferma col motivo e solo il pulsante di conferma annulla; «Altro» non porta il testo già scritto", async () => {
    const { s, b } = await bookedGestore();
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, details: "Campo allagato" } }] }),
      () => ({ text: "Scegli." }),
    ]);
    const r1 = await say(s.gestoreId, "segnala, campo allagato", "gestore");
    fakeOpenAI([]);
    // «Altro» passa sempre dalla domanda, anche se il testo c'era già
    const o = await click(s.gestoreId, find(r1, "Altro").id, "gestore");
    expect(o.plainText).toContain("Qual è il motivo? E si può giocare lo stesso?");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");

    const r2 = await click(s.gestoreId, find(r1, "Chiusura").id, "gestore");
    expect(r2.plainText).toContain(`Annullo la prenotazione #${b.code}. Motivo per il giocatore: «Campo allagato»`);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");
    expect(await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b.id))).toHaveLength(0);
    await click(s.gestoreId, find(r2, "Annulla la prenotazione").id, "gestore");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("CANCELLED");
  });

  it("an exception during the command leaves the action pending", async () => {
    const { s, b } = await bookedGestore();
    const key = `wa-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.id, reason: "closure" } }] }),
      () => ({ text: "Confermi?" }),
    ]);
    const r1 = await say(s.gestoreId, "chiuso", "gestore", "whatsapp", key);
    const send = find(r1, "Annulla la prenotazione");
    fakeOpenAI([]);
    const spy = vi.spyOn(domainCommands, "reportConflict").mockRejectedValueOnce(new Error("boom"));
    try {
      const r2 = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
      expect(r2.plainText).not.toContain("Prenotazione annullata. Il giocatore riceve il motivo.");
    } finally {
      spy.mockRestore();
    }
    const sc = await scopeOf(key);
    expect(sc.agent.pending[send.id]?.command).toBe("conflict_report");
    expect(sc.agent.last!.options.some((o) => o.actionId === send.id)).toBe(true);
  });

  it("record_external_event con to_time 00:00 (Trello #122): l'occupazione finisce a mezzanotte del giorno dopo", async () => {
    const s = await w.structure();
    const f = await w.field(s.id, { name: `Campo M ${w.tag}` });
    fakeOpenAI([
      () => ({ calls: [{ name: "record_external_event", args: { field_id: f.id, date: "2037-06-03", from_time: "22:00", to_time: "00:00" } }] }),
      () => ({ text: "Registro?" }),
    ]);
    const r1 = await say(s.gestoreId, "campo occupato la sera", "gestore");
    fakeOpenAI([]);
    await click(s.gestoreId, find(r1, "Conferma occupazione esterna").id, "gestore");
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id));
    expect(evs).toHaveLength(1);
    expect(+evs[0]!.startAt).toBe(+slot(2, 22));
    expect(+evs[0]!.endAt).toBe(+slot(3, 0));
  });

  it("external_confirm clears the proposal and the whole widget's actions", async () => {
    const s = await w.structure();
    const f = await w.field(s.id, { name: `Campo X ${w.tag}` });
    fakeOpenAI([
      () => ({ calls: [{ name: "record_external_event", args: { field_id: f.id, date: "2037-06-03", from_time: "19:00", to_time: "22:00" } }] }),
      () => ({ text: "Registro?" }),
    ]);
    const r1 = await say(s.gestoreId, "campo occupato", "gestore");
    expect(Object.keys((await scopeOf(s.gestoreId)).agent.proposals)).toHaveLength(1);
    const ids = allActions(r1).map((a) => a.id);
    expect(ids).toHaveLength(3);
    fakeOpenAI([]);
    await click(s.gestoreId, find(r1, "Conferma occupazione esterna").id, "gestore");
    const sc = await scopeOf(s.gestoreId);
    expect(Object.keys(sc.agent.proposals)).toHaveLength(0);
    for (const id of ids) expect(sc.agent.pending[id]).toBeUndefined();
  });

  const textsOf = (r: TurnResult) => r.messages.flatMap((m) => m.widgets.flatMap((x) => [(x as { title?: string }).title, (x as { subtitle?: string }).subtitle, (x as { text?: string }).text, ...(((x as { details?: string[] }).details) ?? [])])).filter((t): t is string => !!t);

  it("close_structure: propone (giorni, motivo, prenotazioni da annullare), conferma col pulsante, nulla prima", async () => {
    // un mondo a parte: la chiusura non deve toccare il catalogo degli altri test
    const cw = new World();
    const s = await cw.structure();
    const f = await cw.field(s.id);
    const start = slot(25, 20);
    await delegate(s, f.id, start);
    const p = await cw.player({ order: [s.id], auto: true, radiusKm: 48 });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    const f2 = await cw.field(s.id);
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.bookingId, b.id));
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-26" }, { date: "2037-06-27" }], note: "Ferie", scope: "structure" } }] }),
      () => ({ text: "Chiudo?" }),
    ]);
    const r1 = await say(s.gestoreId, "chiudiamo il 6 e il 7 per ferie", "gestore");
    const texts = textsOf(r1);
    expect(texts).toEqual(expect.arrayContaining(["Chiusura della struttura", "Vale per tutti i campi.", "Motivo per il giocatore: «Ferie»"]));
    // T2: l'elenco con codice, campo e orario
    expect(texts.some((t) => t.startsWith(`In questi orari c'è una prenotazione:\n#${b.code} · `) && t.includes("Se confermi la annullo e avviso il giocatore."))).toBe(true);
    expect(texts.some((t) => t.startsWith("Da venerdì 26 giugno 2037 a sabato 27 giugno 2037 · tutto il giorno"))).toBe(true);
    const proposals = Object.values((await scopeOf(s.gestoreId)).agent.proposals) as Array<{ kind: string }>;
    expect(proposals.map((x) => x.kind)).toEqual(["closure"]);
    // nulla scritto prima della conferma
    expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id))).toHaveLength(0);
    expect(allActions(r1).map((a) => a.label)).toEqual(["Chiudi la struttura", "Annulla"]);
    fakeOpenAI([]);
    const r2 = await click(s.gestoreId, find(r1, "Chiudi la struttura").id, "gestore");
    const done = textsOf(r2);
    expect(done).toEqual(expect.arrayContaining(["Struttura chiusa", "C'era una prenotazione in questi orari: l'ho annullata e ho avvisato il giocatore."]));
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id));
    // due giorni consecutivi: un solo evento per campo
    expect(evs).toHaveLength(2);
    expect(evs.every((e) => e.kind === "closed" && e.note === "Ferie")).toBe(true);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("CANCELLED");
    expect(Object.keys((await scopeOf(s.gestoreId)).agent.proposals)).toHaveLength(0);
    expect(new Set(evs.map((e) => e.fieldId))).toEqual(new Set([f.id, f2.id]));
    await cw.cleanup();
  });

  it("close_structure senza motivo: la scheda dice «Chiusura»; con orari la fascia; orari da soli no", async () => {
    const s = await w.structure();
    await w.field(s.id);
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-10", from_time: "18:00", to_time: "23:00" }] } }] }),
      () => ({ text: "Chiudo?" }),
    ]);
    const r1 = await say(s.gestoreId, "domani chiudiamo dalle 18", "gestore");
    const texts = textsOf(r1);
    expect(texts).toEqual(expect.arrayContaining(["Motivo per il giocatore: «Chiusura»", "Nessuna prenotazione in questi orari.", "Mercoledì 10 giugno 2037 · 18:00–23:00"]));
    fakeOpenAI([]);
    await click(s.gestoreId, find(r1, "Chiudi la struttura").id, "gestore");
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id));
    expect(evs.map((e) => [e.kind, e.note])).toEqual([["closed", null]]);
    // un solo orario: non ammesso
    const outputs: unknown[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-11", from_time: "18:00" }] } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    await say(s.gestoreId, "chiudiamo dalle 18", "gestore", "pwa", `x-${s.gestoreId}`);
    expect(outputs[0]).toMatchObject({ status: "invalid_interval" });
  });

  const toolOutput = (input: unknown) => {
    const item = (input as Array<{ type?: string; output?: string }>).find((i) => i.type === "function_call_output");
    return item?.output ? JSON.parse(item.output) : undefined;
  };

  it("close_structure su un giorno gia chiuso: nessuna proposta, «È già chiusa in questi orari.» e esito already_closed; se si chiude fra proposta e conferma, la conferma dice lo stesso", async () => {
    const cw = new World();
    const s = await cw.structure();
    await cw.field(s.id);
    await cw.field(s.id);
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    const outputs: unknown[] = [];
    // proposta mentre e' aperto, poi qualcuno chiude, poi la conferma
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-30" }], scope: "structure" } }] }),
      () => ({ text: "Chiudo?" }),
    ]);
    const r1 = await say(s.gestoreId, "domani chiusi", "gestore");
    const confirmAct = find(r1, "Chiudi la struttura");
    await closeStructure({ structureId: s.id, ranges: [{ from: slot(29, 14), to: slot(29, 23) }], actor });
    fakeOpenAI([]);
    const r2 = await click(s.gestoreId, confirmAct.id, "gestore");
    const said = r2.messages.map((m) => m.text ?? "").join(" ");
    expect(said).toContain("È già chiusa in questi orari.");
    expect(said).not.toContain("Questa azione non è più disponibile.");
    // ora e' gia chiuso: nessuna proposta nuova
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-30" }], scope: "structure" } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    const r3 = await say(s.gestoreId, "chiudi anche domani", "gestore");
    expect(outputs[0]).toMatchObject({ status: "already_closed" });
    expect(textsOf(r3)).toContain("È già chiusa in questi orari.");
    expect(allActions(r3)).toHaveLength(0);
    expect(Object.keys((await scopeOf(s.gestoreId)).agent.proposals)).toHaveLength(0);
    // una fascia dentro il giorno chiuso e' lo stesso
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-30", from_time: "16:00", to_time: "18:00" }], scope: "structure" } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    await say(s.gestoreId, "chiudi dalle 16 alle 18", "gestore");
    expect(outputs[1]).toMatchObject({ status: "already_closed" });
    await cw.cleanup();
  });

  /* ───────── Trello #103 fase 1: la conferma porta il token dell'anteprima ───────── */

  const CHANGED = "Le prenotazioni sono cambiate. Controlla l'elenco e conferma di nuovo.";
  const closureProposals = async (key: string) => Object.values((await scopeOf(key)).agent.proposals) as Array<{ id: string; kind: string; previewToken?: string }>;
  const stripToken = async (key: string) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    const scope = c!.scope as { agent: { proposals: Record<string, { previewToken?: string }> } };
    for (const p of Object.values(scope.agent.proposals)) delete p.previewToken;
    await db.update(schema.conversations).set({ scope: scope as never }).where(eq(schema.conversations.id, c!.id));
  };
  const proposeClosureOn = async (s: { gestoreId: string }, date: string, key = s.gestoreId, channel: "pwa" | "whatsapp" = "pwa") => {
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date }] } }] }),
      () => ({ text: "Chiudo?" }),
    ]);
    return say(s.gestoreId, "chiudiamo", "gestore", channel, key);
  };
  const liveEvents = (structureId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, structureId));

  it("closure proposal: the saved proposal carries the preview token", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f = await cw.field(s.id);
    await bookedSlot(cw, s, f, slot(30, 20));
    await proposeClosureOn(s, "2037-07-01");
    const [p] = await closureProposals(s.gestoreId);
    expect(p!.kind).toBe("closure");
    expect(p!.previewToken).toMatch(/^[0-9a-f]{64}$/);
    await cw.cleanup();
  });

  it("closure confirm after a new booking: nothing closed, the sentence and a NEW proposal listing both bookings, the old button is stale, the new one closes", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f = await cw.field(s.id);
    const b1 = await bookedSlot(cw, s, f, slot(31, 20));
    const r1 = await proposeClosureOn(s, "2037-07-02");
    const [first] = await closureProposals(s.gestoreId);
    const b2 = await bookedSlot(cw, s, f, slot(31, 18, 30));
    fakeOpenAI([]);
    const oldButton = find(r1, "Chiudi la struttura");
    const r2 = await click(s.gestoreId, oldButton.id, "gestore");
    expect(await liveEvents(s.id)).toHaveLength(0);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b1.b.id)))[0]!.status).toBe("BOOKED");
    const texts = textsOf(r2);
    expect(texts.filter((t) => t === CHANGED)).toHaveLength(1);
    expect(texts.some((t) => t.includes(`#${b1.b.code}`) && t.includes(`#${b2.b.code}`))).toBe(true);
    expect(r2.messages.map((m) => m.text ?? "").join(" ")).not.toContain(CHANGED);
    const [second] = await closureProposals(s.gestoreId);
    expect(closureProposalIds(await closureProposals(s.gestoreId))).toHaveLength(1);
    expect(second!.id).not.toBe(first!.id);
    expect(second!.previewToken).not.toBe(first!.previewToken);
    // the old button no longer does anything
    const stale = await click(s.gestoreId, oldButton.id, "gestore");
    expect(stale.messages.map((m) => m.text ?? "").join(" ")).toContain("Questa azione non è più disponibile.");
    expect(await liveEvents(s.id)).toHaveLength(0);
    // the new one closes and cancels both
    await click(s.gestoreId, find(r2, "Chiudi la struttura").id, "gestore");
    expect((await liveEvents(s.id)).length).toBeGreaterThan(0);
    for (const b of [b1, b2]) expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.b.id)))[0]!.status).toBe("CANCELLED");
    await cw.cleanup();
  });

  const closureProposalIds = (ps: Array<{ id: string }>) => ps.map((p) => p.id);

  it("closure proposal saved before the token existed: with a booking it is proposed again, without one it closes", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f = await cw.field(s.id);
    const b1 = await bookedSlot(cw, s, f, slot(32, 20));
    const r1 = await proposeClosureOn(s, "2037-07-03");
    await stripToken(s.gestoreId);
    fakeOpenAI([]);
    const r2 = await click(s.gestoreId, find(r1, "Chiudi la struttura").id, "gestore");
    expect(textsOf(r2)).toContain(CHANGED);
    expect(await liveEvents(s.id)).toHaveLength(0);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b1.b.id)))[0]!.status).toBe("BOOKED");

    const s2 = await cw.structure();
    await cw.field(s2.id);
    const r3 = await proposeClosureOn(s2, "2037-07-04");
    await stripToken(s2.gestoreId);
    fakeOpenAI([]);
    const r4 = await click(s2.gestoreId, find(r3, "Chiudi la struttura").id, "gestore");
    expect(textsOf(r4)).toContain("Struttura chiusa");
    expect((await liveEvents(s2.id)).length).toBeGreaterThan(0);
    await cw.cleanup();
  });

  it("close_structure with an old proposal_id after a new booking: preview_changed with the new proposal id, not authorised until a new yes", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f = await cw.field(s.id);
    await bookedSlot(cw, s, f, slot(33, 20));
    const key = s.gestoreId;
    await proposeClosureOn(s, "2037-07-04", key);
    const [first] = await closureProposals(key);
    await bookedSlot(cw, s, f, slot(33, 18, 30));
    const outputs: unknown[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { proposal_id: first!.id } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "Le prenotazioni sono cambiate." };
      },
    ]);
    await say(s.gestoreId, "sì", "gestore", "pwa", key);
    expect(outputs[0]).toMatchObject({ status: "preview_changed", hint: expect.stringContaining("elenco già mostrato") });
    const [next] = await closureProposals(key);
    expect((outputs[0] as { proposal_id: string }).proposal_id).toBe(next!.id);
    expect(next!.id).not.toBe(first!.id);
    expect((outputs[0] as { bookings_to_cancel: unknown[] }).bookings_to_cancel).toHaveLength(2);
    expect(await liveEvents(s.id)).toHaveLength(0);
    // the confirmation of the old proposal does not authorise the new one
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { proposal_id: next!.id } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    await say(s.gestoreId, "mah", "gestore", "pwa", key);
    expect(outputs[1]).toMatchObject({ status: "authorization_required" });
    expect(await liveEvents(s.id)).toHaveLength(0);
    await cw.cleanup();
  });

  it("closure confirm tapped on WhatsApp after a new booking: the sentence once, then the new card with its own yes/no question", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f = await cw.field(s.id);
    await bookedSlot(cw, s, f, slot(34, 20));
    const key = `wa-${s.gestoreId}`;
    await proposeClosureOn(s, "2037-07-05", key, "whatsapp");
    const [first] = await closureProposals(key);
    await bookedSlot(cw, s, f, slot(34, 18, 30));
    fakeOpenAI([]);
    const tap = { label: "Chiudi la struttura", command: "closure_confirm" as const, args: { proposalId: first!.id } };
    const r = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: key, input: { tap } });
    expect(r.plainText.split(CHANGED).length - 1).toBe(1);
    expect(r.plainText.indexOf(CHANGED)).toBeLessThan(r.plainText.indexOf("Chiusura della struttura"));
    expect(r.plainText).toContain("In questi orari ci sono 2 prenotazioni:");
    expect(r.plainText).toContain("Confermi? Dimmi sì o no.");
    // the new buttons are registered, the old one is gone
    const pending = (await scopeOf(key)).agent.pending;
    const closes = Object.values(pending).filter((p) => p.command === "closure_confirm");
    expect(closes).toHaveLength(1);
    expect((closes[0] as unknown as { args: { proposalId: string } }).args.proposalId).not.toBe(first!.id);
    await cw.cleanup();
  });

  it("close_structure con una fascia fuori orario (09:00-12:00, 00:30-02:00): invalid_interval, nessuna proposta", async () => {
    const cw = new World();
    const s = await cw.structure();
    await cw.field(s.id);
    const outputs: unknown[] = [];
    for (const [from, to] of [["09:00", "12:00"], ["00:30", "02:00"]]) {
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-30", from_time: from, to_time: to }] } }] }),
        (params) => {
          outputs.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      const r = await say(s.gestoreId, "chiudi la mattina", "gestore");
      expect(allActions(r)).toHaveLength(0);
    }
    expect(outputs).toMatchObject([{ status: "invalid_interval" }, { status: "invalid_interval" }]);
    expect(Object.keys((await scopeOf(s.gestoreId)).agent.proposals)).toHaveLength(0);
    await cw.cleanup();
  });

  it("close_structure: proposal_id senza conferma = authorization_required, nulla scritto; giorno passato, senza campi, più strutture", async () => {
    const cw = new World();
    const s = await cw.structure();
    await cw.field(s.id);
    const outputs: unknown[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-18" }] } }] }),
      () => ({ text: "Chiudo?" }),
    ]);
    await say(s.gestoreId, "domani siamo chiusi", "gestore", "whatsapp", `wa-${s.gestoreId}`);
    const proposalId = Object.keys((await scopeOf(`wa-${s.gestoreId}`)).agent.proposals)[0]!;
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { proposal_id: proposalId } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    await say(s.gestoreId, "mah", "gestore", "whatsapp", `wa-${s.gestoreId}`);
    expect(outputs[0]).toMatchObject({ status: "authorization_required" });
    expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id))).toHaveLength(0);

    // giorno già passato: nessuna proposta
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2020-01-01" }] } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    await say(s.gestoreId, "ieri eravamo chiusi", "gestore", "pwa", `p-${s.gestoreId}`);
    expect(outputs[1]).toMatchObject({ status: "past_day", date: "2020-01-01" });
    expect(Object.keys((await scopeOf(`p-${s.gestoreId}`)).agent.proposals)).toHaveLength(0);

    // nessun campo attivo
    const bare = await cw.structure();
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-18" }] } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    const rb = await say(bare.gestoreId, "domani chiusi", "gestore");
    expect(outputs[2]).toMatchObject({ status: "no_active_fields" });
    expect(textsOf(rb)).toContain("La struttura non ha campi attivi: non c'è nulla da chiudere.");
    expect(Object.keys((await scopeOf(bare.gestoreId)).agent.proposals)).toHaveLength(0);

    // più strutture e nessuna indicata: which_structure
    const s2 = await cw.structure();
    await cw.field(s2.id);
    await db.insert(schema.structureMembers).values({ structureId: s2.id, userId: s.gestoreId });
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: "2037-06-18" }] } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    await say(s.gestoreId, "domani chiusi", "gestore", "pwa", `m-${s.gestoreId}`);
    expect(outputs[3]).toMatchObject({ status: "which_structure" });
    expect(Object.keys((await scopeOf(`m-${s.gestoreId}`)).agent.proposals)).toHaveLength(0);
    await cw.cleanup();
  });

  it("remove_external_event: una chiusura di tutta la struttura è una scheda sola «Rendi disponibile la struttura»; il pulsante riapre tutti i campi", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    const f2 = await cw.field(s.id);
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    const day = { from: slot(28, 14), to: slot(28, 23) };
    await closeStructure({ structureId: s.id, ranges: [day], note: "Ferie", actor });
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-06-29" } }] }),
      () => ({ text: "Quale?" }),
    ]);
    const r1 = await say(s.gestoreId, "riapriamo", "gestore");
    const cards = r1.messages.flatMap((m) => m.widgets).filter((x) => x.type === "result_card") as Array<{ title: string; subtitle?: string; details?: string[] }>;
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: "Chiusura della struttura", details: ["Vale per tutti i campi.", "Motivo per il giocatore: «Ferie»"] });
    expect(cards[0]!.subtitle).toBe("Lunedì 29 giugno 2037 · tutto il giorno");
    expect(allActions(r1).map((a) => a.label)).toEqual(["Rendi disponibile la struttura", "È un altro evento"]);
    fakeOpenAI([]);
    const r2 = await click(s.gestoreId, find(r1, "Rendi disponibile la struttura").id, "gestore");
    expect(textsOf(r2)).toEqual(expect.arrayContaining(["Struttura di nuovo disponibile", "Il calendario è già aggiornato.", "Le prenotazioni annullate con la chiusura restano annullate."]));
    for (const f of [f1, f2]) expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id))).every((e) => e.releasedAt)).toBe(true);
    await cw.cleanup();
  });

  it("remove_external_event: chiusura di piu giorni, con una data riapre solo quel giorno; senza data tutta la serie", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    const f2 = await cw.field(s.id);
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    const days = [31, 32, 33].map((d) => ({ from: slot(d, 14), to: slot(d, 23) }));
    await closeStructure({ structureId: s.id, ranges: days, note: "Ferie", actor });
    const cardsOf = (r: TurnResult) => r.messages.flatMap((m) => m.widgets).filter((x) => x.type === "result_card") as Array<{ title: string; subtitle?: string }>;
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-07-03" } }] }),
      () => ({ text: "Quale?" }),
    ]);
    const r1 = await say(s.gestoreId, "riapriamo il 3", "gestore");
    expect(cardsOf(r1)).toHaveLength(1);
    expect(cardsOf(r1)[0]!.subtitle).toBe("Venerdì 3 luglio 2037 · tutto il giorno");
    fakeOpenAI([]);
    await click(s.gestoreId, find(r1, "Rendi disponibile la struttura").id, "gestore");
    for (const f of [f1, f2]) {
      const live = (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id))).filter((e) => !e.releasedAt);
      expect(live.map((e) => [e.startAt.getTime(), e.endAt.getTime(), e.note]).sort()).toEqual([[days[0]!.from.getTime(), days[0]!.to.getTime(), "Ferie"], [days[2]!.from.getTime(), days[2]!.to.getTime(), "Ferie"]].sort());
    }
    await cw.cleanup();
    // senza data: tutta la serie nella finestra dei prossimi 7 giorni, riaperta per intero
    const w2 = new World();
    const s2 = await w2.structure();
    const g1 = await w2.field(s2.id);
    const g2 = await w2.field(s2.id);
    const actor2 = { userId: s2.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    const times = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
    const near = [2, 3].map((n) => {
      const d = new Date(Date.now() + n * 86400_000);
      return dayRange(d.toLocaleDateString("sv-SE", { timeZone: "Europe/Rome" }), times)!;
    });
    await closeStructure({ structureId: s2.id, ranges: near, note: "Ferie", actor: actor2 });
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: {} }] }),
      () => ({ text: "Quale?" }),
    ]);
    const r3 = await say(s2.gestoreId, "riapriamo", "gestore");
    expect(cardsOf(r3)).toHaveLength(1);
    expect(cardsOf(r3)[0]!.subtitle).toMatch(/^Da .* a .* · tutto il giorno$/);
    fakeOpenAI([]);
    await click(s2.gestoreId, find(r3, "Rendi disponibile la struttura").id, "gestore");
    for (const f of [g1, g2]) expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id))).every((e) => e.releasedAt)).toBe(true);
    await w2.cleanup();
  });

  it("remove_external_event: chiusura di un solo campo = «Rendi disponibile il campo» (codici vecchi nascosti), «Campo di nuovo disponibile» dopo; un'occupazione resta «Libera questo evento»", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    await cw.field(s.id);
    await db.insert(schema.externalEvents).values([
      { structureId: s.id, fieldId: f1.id, startAt: slot(29, 15), endAt: slot(29, 17), kind: "closed", source: "check_no", note: "closure" },
      { structureId: s.id, fieldId: f1.id, startAt: slot(29, 18), endAt: slot(29, 20), kind: "busy", source: "gestore", note: "Stefano" },
    ]);
    const key = `k-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-06-30", field_id: f1.id } }] }),
      () => ({ text: "Quale?" }),
    ]);
    const r1 = await say(s.gestoreId, "riapri il campo", "gestore", "pwa", key);
    const cards = r1.messages.flatMap((m) => m.widgets).filter((x) => x.type === "result_card") as Array<{ details?: string[]; statusLabel?: string }>;
    // la chiusura ha l'etichetta di stato «Chiuso» (non «Occupazione esterna»); l'occupazione la nota
    expect(cards.map((c) => [c.statusLabel, c.details])).toEqual([["Chiuso", undefined], [undefined, ["Stefano"]]]);
    expect(allActions(r1).map((a) => a.label)).toEqual(["Rendi disponibile il campo", "È un altro evento", "Libera questo evento", "È un altro evento"]);
    fakeOpenAI([]);
    const r2 = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: { actionId: find(r1, "Rendi disponibile il campo").id } });
    expect(textsOf(r2)).toContain("Campo di nuovo disponibile");
    const r3 = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: { actionId: find(r1, "Libera questo evento").id } });
    expect(textsOf(r3)).toContain("Campo di nuovo disponibile");
    await cw.cleanup();
  });

  it("remove_external_event: evento di una ricorrenza, «Ricorrenza» nei dettagli; con series from «Libera da questa in poi» libera questa e le successive, non le precedenti", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    const seriesId = randomUUID();
    await db.insert(schema.externalEvents).values([10, 11, 12, 13].map((d) => ({ structureId: s.id, fieldId: f1.id, startAt: slot(d, 18), endAt: slot(d, 20), kind: "busy" as const, source: "gestore", note: "Corso", seriesId })));
    const cardOf = (r: TurnResult) => r.messages.flatMap((m) => m.widgets).filter((x) => x.type === "result_card") as Array<{ details?: string[] }>;
    const key = `k-${s.gestoreId}`;
    // senza series: la scheda di sempre, con la riga «Ricorrenza»
    const outputs: unknown[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-06-12", field_id: f1.id } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "Quale?" };
      },
    ]);
    const r0 = await say(s.gestoreId, "libera l'11", "gestore", "pwa", `a-${s.gestoreId}`);
    expect(cardOf(r0)[0]!.details).toEqual(["Ricorrenza", "Corso"]);
    expect(allActions(r0).map((a) => a.label)).toEqual(["Libera questo evento", "È un altro evento"]);
    expect(outputs[0]).toMatchObject({ events: [{ series: true }] });
    // con series from: un solo pulsante primario «da questa in poi», sì = quello
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-06-12", field_id: f1.id, series: "from" } }] }),
      () => ({ text: "Quale?" }),
    ]);
    const r1 = await say(s.gestoreId, "libera dall'11 in poi", "gestore", "pwa", key);
    expect(cardOf(r1)[0]!.details).toEqual(["Ricorrenza", "Corso"]);
    expect(allActions(r1).map((a) => a.label)).toEqual(["Libera da questa in poi", "È un altro evento"]);
    fakeOpenAI([]);
    const r2 = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: { actionId: find(r1, "Libera da questa in poi").id } });
    expect(textsOf(r2)).toContain("Occorrenze liberate");
    const rows = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f1.id));
    expect(rows.filter((e) => e.releasedAt).map((e) => e.startAt.getTime()).sort()).toEqual([11, 12, 13].map((d) => slot(d, 18).getTime()));
    expect(rows.filter((e) => !e.releasedAt).map((e) => e.startAt.getTime())).toEqual([slot(10, 18).getTime()]);
    await cw.cleanup();
  });

  it("remove_external_event: un «sì» scritto alla scheda «da questa in poi» libera la ricorrenza; un campo chiuso in serie = «Occorrenze di nuovo disponibili»", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    const seriesId = randomUUID();
    await db.insert(schema.externalEvents).values([20, 21].map((d) => ({ structureId: s.id, fieldId: f1.id, startAt: slot(d, 15), endAt: slot(d, 17), kind: "closed" as const, source: "gestore", note: "Lavori", seriesId })));
    const key = `wa-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-06-21", field_id: f1.id, series: "from" } }] }),
      () => ({ text: "Lo libero?" }),
    ]);
    const r1 = await say(s.gestoreId, "riapri da lunedì in poi", "gestore", "whatsapp", key);
    expect(allActions(r1).map((a) => a.label)).toEqual(["Rendi disponibile da questa in poi", "È un altro evento"]);
    // sui canali di testo la domanda nomina l'azione «da questa in poi»
    expect(r1.plainText).toContain("• Rendi disponibile da questa in poi");
    fakeOpenAI([]);
    const r2 = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(textsOf(r2)).toContain("Occorrenze di nuovo disponibili");
    expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f1.id))).every((e) => e.releasedAt)).toBe(true);
    await cw.cleanup();
  });

  it("remove_external_event: chiusura della struttura in serie, series from riapre le occorrenze con seriesId; senza series la scheda resta quella di sempre", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    const f2 = await cw.field(s.id);
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    await closeStructure({ structureId: s.id, ranges: [{ from: slot(5, 14), to: slot(5, 23) }, { from: slot(19, 14), to: slot(19, 23) }], note: "Ferie", actor });
    const seriesId = randomUUID();
    await db.update(schema.externalEvents).set({ seriesId }).where(eq(schema.externalEvents.structureId, s.id));
    const key = `k-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-06-06" } }] }),
      () => ({ text: "Quale?" }),
    ]);
    const r0 = await say(s.gestoreId, "riapri", "gestore", "pwa", `z-${s.gestoreId}`);
    expect(allActions(r0).map((a) => a.label)).toEqual(["Rendi disponibile la struttura", "È un altro evento"]);
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { date: "2037-06-06", series: "from" } }] }),
      () => ({ text: "Quale?" }),
    ]);
    const r1 = await say(s.gestoreId, "riapri da lì in poi", "gestore", "pwa", key);
    expect(r1.messages.flatMap((m) => m.widgets).filter((x) => x.type === "result_card").map((c) => (c as { details?: string[] }).details?.[0])).toEqual(["Ricorrenza"]);
    expect(allActions(r1).map((a) => a.label)).toEqual(["Rendi disponibile da questa in poi", "È un altro evento"]);
    fakeOpenAI([]);
    const r2 = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: { actionId: find(r1, "Rendi disponibile da questa in poi").id } });
    expect(textsOf(r2)).toContain("Occorrenze di nuovo disponibili");
    for (const f of [f1, f2]) expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id))).every((e) => e.releasedAt)).toBe(true);
    await cw.cleanup();
  });

  it("remove_external_event: series from senza data trova la prossima occorrenza oltre i 7 giorni, una scheda per ricorrenza; doppio tocco e serie inesistente", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    const seriesId = randomUUID();
    const at = (n: number) => new Date(Date.now() + n * 86400_000);
    await db.insert(schema.externalEvents).values([
      ...[20, 21, 22].map((n) => ({ structureId: s.id, fieldId: f1.id, startAt: at(n), endAt: new Date(at(n).getTime() + 3600_000), kind: "busy" as const, source: "gestore", note: "Corso", seriesId })),
      { structureId: s.id, fieldId: f1.id, startAt: at(15), endAt: new Date(at(15).getTime() + 3600_000), kind: "busy" as const, source: "gestore", note: "Altro" },
    ]);
    const outputs: unknown[] = [];
    const key = `k-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "remove_external_event", args: { series: "from" } }] }),
      (params) => {
        outputs.push(toolOutput(params.input));
        return { text: "Lo libero?" };
      },
    ]);
    const r1 = await say(s.gestoreId, "libera la ricorrenza", "gestore", "pwa", key);
    expect(r1.messages.flatMap((m) => m.widgets).filter((x) => x.type === "result_card")).toHaveLength(1);
    expect(outputs[0]).toMatchObject({ events: [{ series: true, from_here: true }] });
    expect(allActions(r1).map((a) => a.label)).toEqual(["Libera da questa in poi", "È un altro evento"]);
    fakeOpenAI([]);
    const id = find(r1, "Libera da questa in poi").id;
    const tap = () => handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: { actionId: id } });
    expect(textsOf(await tap())).toContain("Occorrenze liberate");
    expect(textsOf(await tap())).not.toContain("Occorrenze liberate");
    const rows = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f1.id));
    expect(rows.filter((e) => e.releasedAt)).toHaveLength(3);
    expect(rows.filter((e) => !e.releasedAt).map((e) => e.note)).toEqual(["Altro"]);
    await cw.cleanup();
  });

  it("remove_external_event: series from su un evento senza ricorrenza, serie mista in una chiusura di struttura e seriesId inesistente non promettono la serie", async () => {
    const cw = new World();
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    await cw.field(s.id);
    await db.insert(schema.externalEvents).values({ structureId: s.id, fieldId: f1.id, startAt: slot(40, 18), endAt: slot(40, 20), kind: "busy", source: "gestore", note: "Solo" });
    const outputs: unknown[] = [];
    const fake = (args: Record<string, unknown>) =>
      fakeOpenAI([
        () => ({ calls: [{ name: "remove_external_event", args }] }),
        (params) => {
          outputs.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
    fake({ date: "2037-07-11", series: "from" });
    const r1 = await say(s.gestoreId, "libera da lì in poi", "gestore", "pwa", `a-${s.gestoreId}`);
    expect(allActions(r1).map((a) => a.label)).toEqual(["Libera questo evento", "È un altro evento"]);
    expect(outputs[0]).toMatchObject({ events: [{ from_here: false }] });
    // chiusura di struttura su due giorni consecutivi, uno solo nella serie: la scheda è quella di sempre
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    await closeStructure({ structureId: s.id, ranges: [{ from: slot(5, 14), to: slot(5, 23) }, { from: slot(6, 14), to: slot(6, 23) }], note: "Ferie", actor });
    const day6 = slot(6, 14).getTime();
    await db.update(schema.externalEvents).set({ seriesId: randomUUID() }).where(eq(schema.externalEvents.structureId, s.id)).then(() => undefined);
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id));
    for (const e of evs) if (e.kind === "closed" && e.startAt.getTime() < day6) await db.update(schema.externalEvents).set({ seriesId: null }).where(eq(schema.externalEvents.id, e.id));
    fake({ date: "2037-06-06", series: "from" });
    const r2 = await say(s.gestoreId, "riapri da lì in poi", "gestore", "pwa", `b-${s.gestoreId}`);
    expect(outputs[1]).toMatchObject({ events: [{ scope: "struttura intera", from_here: false }] });
    expect(allActions(r2).map((a) => a.label)).toEqual(["Rendi disponibile la struttura", "È un altro evento"]);
    // un pulsante «da questa in poi» con una serie che non esiste o non valida non riapre niente a metà
    fakeOpenAI([]);
    for (const seriesId of [randomUUID(), "x"]) {
      const tap = { label: "Rendi disponibile da questa in poi", command: "closure_reopen" as const, args: { structureId: s.id, from: slot(5, 14).toISOString(), to: slot(5, 23).toISOString(), open: true, series: "from", seriesId } };
      const r = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: `c-${s.gestoreId}`, input: { tap } });
      expect(textsOf(r)).not.toContain("Occorrenze di nuovo disponibili");
    }
    await cw.cleanup();
  });

  it("external_confirm written: «sì, fino alle HH:MM» (the button's words) confirms, «sì, fino alle 23:00» does not (Trello #88)", async () => {
    const s = await w.structure();
    const f = await w.field(s.id, { name: `Campo Y ${w.tag}` });
    const outputs: unknown[] = [];
    // ogni tentativo parte da una proposta nuova: un turno senza nuove azioni lascia scope.last com'è, ma la proposta di prima è già usata
    const attempt = async (text: string, key: string) => {
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { field_id: f.id, date: "2037-06-04", from_time: "19:00", to_time: "22:00" } }] }),
        () => ({ text: "Registro?" }),
      ]);
      await say(s.gestoreId, "campo occupato", "gestore", "whatsapp", key);
      const proposalId = Object.keys((await scopeOf(key)).agent.proposals).at(-1)!;
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { proposal_id: proposalId } }] }),
        (params) => {
          outputs.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      await say(s.gestoreId, text, "gestore", "whatsapp", key);
    };
    await attempt("sì, fino alle 23:00", `wa-${s.gestoreId}`);
    expect(outputs[0]).toMatchObject({ status: "authorization_required" });
    // le parole del pulsante sono una risposta chiara: l'azione parte in codice, senza il modello
    await attempt("sì, fino alle 22:00", `wa2-${s.gestoreId}`);
    expect(outputs).toHaveLength(1);
    const events = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id));
    expect(events).toHaveLength(1);
  });

  it("cancel_booking (giocatore) su WhatsApp: ogni risposta che non e una forma esatta («boh forse», «annulla», «no per ora», «sì?») va al modello e non annulla nulla", async () => {
    const { b } = await bookedGestore();
    const key = `wa-${b.userId}`;
    const status = async () => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "" })]);
    const r1 = await say(b.userId!, "annulla la prenotazione", "player", "whatsapp", key);
    expect(r1.plainText).toContain("La annullo? Dimmi sì, oppure no e resta com'è.");
    expect(r1.plainText).not.toMatch(/^\d+\) /m);
    for (const text of ["boh forse", "annulla", "no per ora", "sì?", "sì🤔", "ok…", "sì？"]) {
      // il modello CHIAMA lo strumento di annullamento: se la risposta avesse autorizzato qualcosa, la prenotazione si chiuderebbe
      const fake = fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Vuoi annullarla?" })]);
      const r = await say(b.userId!, text, "player", "whatsapp", key);
      expect(fake.remaining(), text).toBe(0); // il modello e stato interpellato
      expect(r.plainText, text).toContain("Vuoi annullarla?");
      expect(await status(), text).toBe("BOOKED");
    }
    expect(await status()).toBe("BOOKED");
  });

  it("cancel_booking (giocatore) su WhatsApp: «sì, annulla la prenotazione» conferma, «sì annulla quella di domani» no (Trello #88)", async () => {
    const { b } = await bookedGestore();
    const key = `wa-${b.userId}`;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Vuoi annullarla?" })]);
    await say(b.userId!, "annulla la prenotazione", "player", "whatsapp", key);
    const status = async () => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Confermi?" })]);
    await say(b.userId!, "sì annulla quella di domani", "player", "whatsapp", key);
    expect(await status()).toBe("BOOKED");
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Fatto." })]);
    await say(b.userId!, "sì, annulla la prenotazione", "player", "whatsapp", key);
    expect(await status()).toBe("CANCELLED");
  });

  it("free_slots_query: ogni fascia porta l'etichetta della scheda (senza glifo), niente free/occupied (Trello #70)", async () => {
    const s = await w.structure();
    const f = await w.field(s.id, { name: `Campo Z ${w.tag}` });
    await delegate(s, f.id, slot(0, 20));
    let out: Array<{ field: string; slots: Array<{ time: string; label: string }>; free?: unknown; occupied?: unknown }> = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "free_slots_query", args: { date: "2037-06-01", from_time: "19:00", to_time: "23:00", field_id: f.id } }] }),
      (params) => {
        out = toolOutput(params.input);
        return { text: "Ecco." };
      },
    ]);
    const r = await say(s.gestoreId, "che c'è di libero il primo giugno?", "gestore");
    expect(out).toHaveLength(1);
    expect(out[0]).not.toHaveProperty("free");
    expect(out[0]).not.toHaveProperty("occupied");
    expect(out[0]!.slots.length).toBeGreaterThan(0);
    const rows = assistant(r).widgets.find((x) => x.type === "rows") as Extract<ChatWidget, { type: "rows" }>;
    expect(rows.rows).toHaveLength(out[0]!.slots.length);
    out[0]!.slots.forEach((sl, i) => {
      expect(sl.time).toMatch(/^\d{2}:\d{2}-\d{2}:\d{2}$/);
      expect(rows.rows[i]!.title.replace(/^\S+ /, "")).toBe(sl.label);
    });
    expect(out[0]!.slots.map((sl) => sl.label)).toContain("Disponibile");
  });

  it("text channel: the confirm action is silent; the old «Modifica» (edit_search) and mode commands reply stale (Trello #58)", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const key = `tg-${p.id}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: "2037-06-03", time: "21:00", football_type: 5, near_me: true } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ecco il riepilogo." }),
    ]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me", "player", "telegram", key);
    expect(r1.plainText).toContain("Prenoto subito la prima che ha posto. Va bene?");
    expect(r1.plainText).not.toContain("Avvia ricerca disponibilità");
    expect(r1.plainText).not.toContain("Salva come predefinito");
    const opts = (await scopeOf(key)).agent.last!.options as Array<{ n: number; silent?: boolean }>;
    expect(opts).toHaveLength(1);
    expect(opts[0]!.silent).toBe(true);
    const sc = await scopeOf(key);
    const recapId = (sc.agent.pending[opts[0] ? sc.agent.last!.options[0]!.actionId : ""] as unknown as { args: { recapId: string } }).args.recapId;
    const [row] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, sc.id));
    const agent = (row!.scope as { agent: { pending: Record<string, unknown> } }).agent;
    const at = new Date().toISOString();
    await db
      .update(schema.conversations)
      .set({
        scope: {
          agent: {
            ...agent,
            pending: {
              ...agent.pending,
              old1: { command: "edit_search", args: { recapId }, createdAt: at, label: "Modifica" },
              old2: { command: "set_search_mode", args: { recapId, mode: "manual" }, createdAt: at, label: "Scelta manuale" },
            },
          },
        },
      })
      .where(eq(schema.conversations.id, sc.id));
    for (const id of ["old1", "old2"]) {
      const r = await handleTurn({ userId: p.id, role: "player", channel: "telegram", externalKey: key, input: { actionId: id } });
      expect(assistant(r).text).toBe("Questa azione non è più disponibile.");
    }
    expect(await getActiveSearch(p.id)).toBeUndefined();
  });

  it("a refused review_search stays pending (no draft to review)", async () => {
    const p = await w.player();
    fakeOpenAI([() => ({ text: "ciao" })]);
    await say(p.id, "ciao", "player");
    const sc = await scopeOf(p.id);
    await db
      .update(schema.conversations)
      .set({ scope: { agent: { ...sc.agent, pending: { rv1: { command: "review_search", args: {}, createdAt: new Date().toISOString(), label: "Rivedi nuova richiesta" } } } } })
      .where(eq(schema.conversations.id, sc.id));
    fakeOpenAI([]);
    const r = await click(p.id, "rv1", "player");
    expect(assistant(r).text).toBe("Dimmi quando vuoi giocare.");
    expect((await scopeOf(p.id)).agent.pending.rv1?.command).toBe("review_search");
  });
  it("add_booking_note: proposta con «Invia avviso», nulla scritto finché non si conferma; il tap crea l'avviso, avvisa il giocatore e la prenotazione resta BOOKED", async () => {
    const { s, b } = await bookedGestore();
    const key = `wa-${s.gestoreId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "add_booking_note", args: { booking: b.code, text: "Le docce oggi non funzionano" } }] }),
      () => ({ text: "Ecco l'avviso: lo invio?" }),
    ]);
    const r1 = await say(s.gestoreId, "avvisa che le docce non vanno", "gestore", "whatsapp", key);
    const send = find(r1, "Invia avviso");
    expect((await pendingOf(s.gestoreId, key, "whatsapp"))[send.id]?.command).toBe("g_note_send");
    expect((await db.select().from(schema.notices).where(eq(schema.notices.bookingId, b.id)))).toHaveLength(0); // nessuna scrittura prima della conferma
    expect(await outbox({ kind: "player.booking_note", bookingId: b.id })).toHaveLength(0);

    const r2 = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(r2.plainText).toContain("Avviso inviato al giocatore.");
    const rows = await db.select().from(schema.notices).where(eq(schema.notices.bookingId, b.id));
    expect(rows.map((n) => n.text)).toEqual(["Le docce oggi non funzionano"]);
    expect(await outbox({ kind: "player.booking_note", bookingId: b.id })).toHaveLength(1);
    const [booking] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(booking!.status).toBe("BOOKED");
    expect((await pendingOf(s.gestoreId, key, "whatsapp"))[send.id]).toBeUndefined();

    // un secondo «1»/«sì» non rimanda l'avviso
    fakeOpenAI([() => ({ text: "ok" })]);
    await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(await outbox({ kind: "player.booking_note", bookingId: b.id })).toHaveLength(1);
  });

  /** I test usano date nel 2037: per le liste «prossimi 7 giorni» la prenotazione si porta a qualche ora da ora. */
  const soon = (bookingId: string, hours: number) =>
    db
      .update(schema.bookings)
      .set({ startAt: new Date(Date.now() + hours * 3600_000), endAt: new Date(Date.now() + (hours + 1.5) * 3600_000) })
      .where(eq(schema.bookings.id, bookingId));

  it("add_booking_note senza codice: l'unica prenotazione viene usata; il bottone del widget (PWA) invia", async () => {
    const { s, b } = await bookedGestore();
    await soon(b.id, 30);
    fakeOpenAI([
      () => ({ calls: [{ name: "add_booking_note", args: { text: "Parcheggio chiuso" } }] }),
      () => ({ text: "Lo invio?" }),
    ]);
    const r1 = await say(s.gestoreId, "avvisa: parcheggio chiuso", "gestore");
    const send = find(r1, "Invia avviso");
    const r2 = await click(s.gestoreId, send.id, "gestore");
    expect(assistant(r2).text).toBe("Avviso inviato al giocatore.");
    expect((await db.select().from(schema.notices).where(eq(schema.notices.bookingId, b.id))).map((n) => n.text)).toEqual(["Parcheggio chiuso"]);
  });

  it("add_booking_note con più prenotazioni e nessun codice: which_booking con le candidate, nessuna proposta; list_bookings e booking_details leggono", async () => {
    const { s, b } = await bookedGestore();
    const [row] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    const start2 = slot(6, 20);
    await delegate(s, row!.fieldId, start2);
    const p2 = await w.player({ order: [row!.fieldId], auto: true });
    const b2 = (await bookingOfSearch((await search(p2.id, start2)).id))!;
    await soon(b.id, 30);
    await soon(b2.id, 80);
    await db.insert(schema.notices).values({ structureId: s.id, bookingId: b2.id, text: "Spogliatoi chiusi", createdByUserId: s.gestoreId });
    const { utcToLocal, ymd } = await import("../../src/domain/time");
    const [b2row] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b2.id));
    const day2 = ymd(utcToLocal(b2row!.startAt));
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "add_booking_note", args: { text: "Le docce non vanno" } }] }),
      () => ({ calls: [{ name: "list_bookings", args: {} }, { name: "list_bookings", args: { date: day2 } }, { name: "booking_details", args: { booking: b2.code } }, { name: "booking_details", args: { booking: "CC-ZZZZ" } }] }),
      () => ({ text: "Di quale prenotazione parli?" }),
    ]);
    const r = await say(s.gestoreId, "avvisa che le docce non vanno", "gestore");
    const second = JSON.stringify(fake.modelInputs[1]);
    expect(second).toContain("which_booking");
    expect(second).toContain(b.code);
    expect(second).toContain(b2.code);
    expect(allActions(r).filter((a) => a.label === "Invia avviso")).toHaveLength(0);
    expect((await scopeOf(s.gestoreId)).agent.proposals).toEqual({});
    const third = JSON.stringify(fake.modelInputs[2]);
    const outputs = (fake.modelInputs[2] as Array<{ output: string }>).map((o) => JSON.parse(o.output) as Record<string, unknown>);
    expect((outputs[0] as { bookings: Array<{ code: string }> }).bookings.map((x) => x.code).sort()).toEqual([b.code, b2.code].sort());
    expect((outputs[1] as { bookings: Array<{ code: string }> }).bookings.map((x) => x.code)).toEqual([b2.code]); // solo quel giorno
    expect(outputs[2]).toMatchObject({ code: b2.code, status: "BOOKED", notes: [{ text: "Spogliatoi chiusi" }], conflict: null });
    expect(outputs[3]).toEqual({ status: "not_found" });
  });
  it("booking_details (giocatore): il motivo del problema segnalato (conflict + reasonText), null senza problema", async () => {
    const { b } = await bookedGestore();
    await db.insert(schema.conflicts).values({ bookingId: b.id, reason: "closure", reasonCode: "closure", details: null });
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "booking_details", args: { booking: b.code } }] }),
      () => ({ text: "ok" }),
    ]);
    await say(b.userId!, "com'è andata?", "player");
    const out = JSON.parse((fake.modelInputs[1] as Array<{ output: string }>)[0]!.output) as Record<string, unknown>;
    expect(out).toMatchObject({ code: b.code, conflict: { status: "open", reason: "closure", details: null }, reasonText: "⟦Chiusura⟧" });
  });
  it("cancel_booking (giocatore): scheda con «Annulla la prenotazione» / «No, la tengo», nulla annullato senza conferma; il tap annulla e avvisa la struttura", async () => {
    const { s, b } = await bookedGestore();
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.code } }] }),
      () => ({ text: "Vuoi annullarla?" }),
    ]);
    const r1 = await say(b.userId!, "annulla la mia prenotazione", "player");
    const cancel = find(r1, "Annulla la prenotazione");
    find(r1, "No, la tengo");
    const [mid] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(mid!.status).toBe("BOOKED"); // senza conferma nessuna scrittura
    expect(await outbox({ kind: "gestore.booking_cancelled", bookingId: b.id })).toHaveLength(0);
    expect((await pendingOf(b.userId!))[cancel.id]?.command).toBe("p_booking_cancel");

    const r2 = await click(b.userId!, cancel.id, "player");
    expect(assistant(r2).text).toBe("Prenotazione annullata. Ho avvisato la struttura.");
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(after).toMatchObject({ status: "CANCELLED", cancelledBy: "player", cancelReason: "player" });
    expect(await outbox({ kind: "gestore.booking_cancelled", structureId: s.id, bookingId: b.id })).toHaveLength(1);
    // l'azione è consumata: un secondo tocco non rimanda l'avviso
    expect((await pendingOf(b.userId!))[cancel.id]).toBeUndefined();
    expect(await outbox({ kind: "gestore.booking_cancelled", bookingId: b.id })).toHaveLength(1);
  });

  it("cancel_booking (giocatore) su WhatsApp: un «sì» scritto conferma; senza codice usa l'unica prenotazione attiva", async () => {
    const { b } = await bookedGestore();
    const key = `wa-${b.userId}`;
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: {} }] }),
      () => ({ text: "Vuoi annullarla?" }),
    ]);
    await say(b.userId!, "annulla la prenotazione", "player", "whatsapp", key);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");
    // il «sì» è un turno col modello, che richiama lo strumento: la conferma registrata lo autorizza
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Fatto." })]);
    await say(b.userId!, "sì", "player", "whatsapp", key);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("CANCELLED");
  });

  it("cancel_booking: «No, la tengo» chiude senza annullare; con più prenotazioni e nessun codice chiede quale (which_booking)", async () => {
    const { s, b } = await bookedGestore();
    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.code } }] }),
      () => ({ text: "Vuoi annullarla?" }),
    ]);
    const r1 = await say(b.userId!, "annulla", "player");
    const r2 = await click(b.userId!, find(r1, "No, la tengo").id, "player");
    expect(assistant(r2).text).toBe("Va bene, la prenotazione resta com'è.");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");
    expect(await outbox({ kind: "gestore.booking_cancelled", bookingId: b.id })).toHaveLength(0);

    // una seconda prenotazione futura: senza codice non si sceglie da soli
    const [row] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    const start2 = slot(7, 20);
    await delegate(s, row!.fieldId, start2);
    const b2 = (await bookingOfSearch((await search(b.userId!, start2)).id))!;
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: {} }] }),
      () => ({ text: "Di quale prenotazione parli?" }),
    ]);
    const r3 = await say(b.userId!, "annulla la prenotazione", "player");
    const second = JSON.stringify(fake.modelInputs[1]);
    expect(second).toContain("which_booking");
    expect(second).toContain(b.code);
    expect(second).toContain(b2.code);
    expect(allActions(r3).filter((a) => a.label === "Annulla la prenotazione")).toHaveLength(0);
  });
  it("«No, la tengo» su una prenotazione in conflitto non toglie l'avviso di conflitto della chat: si può ancora rispondere", async () => {
    const { s, b } = await bookedGestore();
    expect((await legacyReportConflict({ bookingId: b.id, reason: "closure", actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } })).status).toBe("applied");
    fakeOpenAI([() => ({ text: "Ciao" })]);
    await say(b.userId!, "ciao", "player");
    // l'avviso di conflitto è vivo in questa chat
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, b.userId!));
    const scope = conv!.scope as { agent: { proposals: Record<string, unknown> } };
    scope.agent.proposals.cf1 = { kind: "conflict", id: "cf1", bookingId: b.id, createdAt: new Date().toISOString() };
    await db.update(schema.conversations).set({ scope }).where(eq(schema.conversations.id, conv!.id));

    fakeOpenAI([
      () => ({ calls: [{ name: "cancel_booking", args: { booking: b.code } }] }),
      () => ({ text: "Vuoi annullarla?" }),
    ]);
    const r1 = await say(b.userId!, "annulla la prenotazione", "player");
    const r2 = await click(b.userId!, find(r1, "No, la tengo").id, "player");
    expect(assistant(r2).text).toBe("Va bene, la prenotazione resta com'è.");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("CONFLICT_REPORTED");
    expect((await scopeOf(b.userId!)).agent.proposals.cf1).toBeDefined();
  });
  it.each(["sì, annulla", "ok annulla", "confermo, annulla"])("WhatsApp: «%s» conferma l'annullamento (con una sola conferma in attesa «annulla» non è una correzione)", async (reply) => {
    const { b } = await bookedGestore();
    const key = `wa-${b.userId}-${reply}`;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: { booking: b.code } }] }), () => ({ text: "Vuoi annullarla?" })]);
    await say(b.userId!, "annulla la prenotazione", "player", "whatsapp", key);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Fatto." })]);
    await say(b.userId!, reply, "player", "whatsapp", key);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("CANCELLED");
  });

  it.each(["no", "no, la tengo", "no annulla"])("WhatsApp: «%s» non conferma l'annullamento", async (reply) => {
    const { b } = await bookedGestore();
    const key = `wa-${b.userId}-${reply}`;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: { booking: b.code } }] }), () => ({ text: "Vuoi annullarla?" })]);
    await say(b.userId!, "annulla la prenotazione", "player", "whatsapp", key);
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Ok." })]);
    await say(b.userId!, reply, "player", "whatsapp", key);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");
  });

  it("cancel_booking senza codice dopo la conferma: con due prenotazioni future annulla quella confermata, non chiede quale", async () => {
    const { s, b } = await bookedGestore();
    const [row] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    const start2 = slot(8, 20);
    await delegate(s, row!.fieldId, start2);
    const b2 = (await bookingOfSearch((await search(b.userId!, start2)).id))!;
    const key = `wa-two-${b.userId}`;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: { booking: b2.code } }] }), () => ({ text: "Vuoi annullarla?" })]);
    await say(b.userId!, "annulla la seconda", "player", "whatsapp", key);
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Fatto." })]);
    await say(b.userId!, "sì", "player", "whatsapp", key);
    const status = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
    expect(await status(b2.id)).toBe("CANCELLED");
    expect(await status(b.id)).toBe("BOOKED");
  });
  it.each(["sì, annulla quella di domani", "ok annulla l'altra", "annulla l'altra", "sì annulla la prima"])("WhatsApp: «%s» non conferma l'annullamento (resta una frase con altro contenuto)", async (reply) => {
    const { b } = await bookedGestore();
    const key = `wa-strict-${b.userId}-${reply}`;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: { booking: b.code } }] }), () => ({ text: "Vuoi annullarla?" })]);
    await say(b.userId!, "annulla la prenotazione", "player", "whatsapp", key);
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Quale?" })]);
    await say(b.userId!, reply, "player", "whatsapp", key);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id)))[0]!.status).toBe("BOOKED");
  });

  it("cancel_booking su una prenotazione in conflitto: passa dal rifiuto delle alternative, nessun testo dice che la struttura è stata avvisata", async () => {
    const { s, b } = await bookedGestore();
    const rc = await legacyReportConflict({ bookingId: b.id, reason: "closure", actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
    expect(rc).toMatchObject({ status: "applied" });
    const key = `wa-cf-${b.userId}`;
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: { booking: b.code } }] }), () => ({ text: "Vuoi annullarla?" })]);
    await say(b.userId!, "annulla la prenotazione", "player", "whatsapp", key);
    fakeOpenAI([() => ({ calls: [{ name: "cancel_booking", args: {} }] }), () => ({ text: "Fatto." })]);
    const r = await say(b.userId!, "sì", "player", "whatsapp", key);
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(after!.status).toBe("CANCELLED");
    expect(await outbox({ kind: "gestore.booking_cancelled", bookingId: b.id })).toHaveLength(0);
    expect(JSON.stringify(r)).not.toContain("Ho avvisato la struttura");
  });
});
