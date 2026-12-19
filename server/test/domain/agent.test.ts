import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema } from "./helpers";
import { getActiveSearch } from "../../src/domain";
import { handleTurn, type TurnResult } from "../../src/agent";
import { agentInboundText } from "../../src/agent/channels";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { ChatWidgetSchema, type ChatAction, type ChatWidget } from "@cecampo/shared";

type Step = (params: { input: unknown; tools?: unknown[]; instructions?: string }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** Client OpenAI finto al confine del provider: mai rete. Ogni giro consuma un passo dello script. */
function fakeOpenAI(script: Step[]) {
  const calls: Array<Record<string, unknown>> = [];
  let n = 0;
  const ids: string[] = [];
  const client = {
    conversations: {
      create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }),
      items: { create: async () => ({ data: [] }) },
    },
    responses: {
      create: async (params: Record<string, unknown>) => {
        calls.push(params);
        const step = script.shift();
        if (!step) throw new Error("fake model: script exhausted");
        const r = step(params as never);
        const id = `resp_fake_${Date.now()}_${++n}_${Math.random().toString(36).slice(2, 6)}`;
        ids.push(id);
        return {
          id,
          output: (r.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
          output_text: r.text ?? "",
          usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  };
  setOpenAIClient(client as never);
  return { calls, ids, remaining: () => script.length };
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

describe.skipIf(!hasDb)("agent orchestrator (OpenAI mocked at the provider boundary)", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  const cleanups: Array<() => Promise<void>> = [];
  afterAll(async () => {
    setOpenAIClient(null);
    for (const c of cleanups) await c();
    await w.cleanup();
  });

  const DAY = "2037-06-03";
  const draftAndPreview: Step[] = [
    () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true } }] }),
    () => ({ calls: [{ name: "preview_search", args: {} }] }),
    () => ({ text: "Ecco il riepilogo, controlla e autorizza." }),
  ];

  async function setup() {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    return { s, f, p };
  }
  const say = (userId: string, text: string, role: "player" | "gestore" = "player", channel: "pwa" | "telegram" | "whatsapp" = "pwa", key = userId) =>
    handleTurn({ userId, role, channel, externalKey: key, input: { text } });
  const click = (userId: string, actionId: string, role: "player" | "gestore" = "player", input?: never) =>
    handleTurn({ userId, role, channel: "pwa", externalKey: userId, input: { actionId, input } });

  it("recap is required before start_search: no recap, or recap without authorization, never starts a search", async () => {
    const { p } = await setup();
    // 1) start_search without any recap
    let fake = fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Prima ti mostro il riepilogo." })]);
    await say(p.id, "avvia la ricerca");
    expect(await getActiveSearch(p.id)).toBeUndefined();
    expect(fake.remaining()).toBe(0);

    // 2) recap shown, then a NON affirmative message makes the model call start_search: refused
    fake = fakeOpenAI([...draftAndPreview]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    const recap = assistant(r1).widgets.find((x) => x.type === "search_confirm");
    expect(recap).toBeTruthy();
    expect(find(r1, "Avvia ricerca disponibilità").variant).toBe("primary");
    const outputs: unknown[] = [];
    fake = fakeOpenAI([
      () => ({ calls: [{ name: "start_search", args: {} }] }),
      (params) => {
        outputs.push(params.input);
        return { text: "Mi serve la tua autorizzazione." };
      },
    ]);
    await say(p.id, "fammi vedere i campi");
    expect(JSON.stringify(outputs[0])).toContain("authorization_required");
    expect(await getActiveSearch(p.id)).toBeUndefined();
  });

  it("recap and search cards are one per structure: fields and price range until a field is assigned (Trello #47 phase 3)", async () => {
    const w2 = new World();
    cleanups.push(() => w2.cleanup());
    const s = await w2.structure();
    const other = await w2.structure();
    await w2.field(s.id, { priceCents: 7000 });
    await w2.field(s.id, { priceCents: 9000 });
    await w2.field(other.id, { priceCents: 8000 });
    const p = await w2.player({ order: [s.id, other.id] });
    fakeOpenAI([...draftAndPreview]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    const recap = assistant(r1).widgets.find((x) => x.type === "search_confirm") as Extract<ChatWidget, { type: "search_confirm" }>;
    // PWA (Trello #77): editable items; the first/alternative tag is the widget's `labels`, picked by position
    expect(recap.items!.map((i) => i.title)).toEqual([s.name, other.name]);
    expect(recap.items!.map((i) => i.checked)).toEqual([true, true]);
    expect(recap.items![0]!.subtitle).toBe("2 campi · € 70–€ 90");
    expect(recap.items![1]!.subtitle).toBe("1 campo · € 80");
    expect(recap.labels).toEqual({ first: "Prima preferenza effettiva", other: "Alternativa", excluded: "Esclusa" });

    const r2 = await click(p.id, find(r1, "Avvia ricerca disponibilità").id);
    const cards = assistant(r2).widgets.filter((x): x is Extract<ChatWidget, { type: "result_card" }> => x.type === "result_card");
    expect(cards.map((c) => c.title)).toEqual([s.name, other.name]);
    expect(cards[0]).toMatchObject({ state: "pending", subtitle: "Calcetto 5", details: ["€ 70–€ 90"], refs: { structureId: s.id } });
    expect(cards[0]!.refs).not.toHaveProperty("optionId");
    expect(cards[0]!.priceCents).toBeUndefined();
    for (const x of assistant(r2).widgets) expect(ChatWidgetSchema.safeParse(x).success).toBe(true);
  });

  it("widget click runs deterministically (no model call), starts the search and attaches to its operation", async () => {
    const { p } = await setup();
    const fake = fakeOpenAI([...draftAndPreview]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    const turn1Responses = [...fake.ids];
    expect(fake.calls.length).toBe(3);

    const before = fake.calls.length;
    const r2 = await click(p.id, find(r1, "Avvia ricerca disponibilità").id);
    expect(fake.calls.length).toBe(before); // nessuna chiamata al modello
    const s = await getActiveSearch(p.id);
    expect(s).toBeTruthy();
    expect(assistant(r2).widgets.some((x) => x.type === "result_card" && x.state === "pending")).toBe(true);
    // PWA: lo stato lo dicono le schede (barra e etichetta), il messaggio non scrive «Sto verificando…»
    expect(assistant(r2).text).toBeNull();
    for (const x of assistant(r2).widgets) expect(ChatWidgetSchema.safeParse(x).success).toBe(true);

    // il turno che ha portato al riepilogo era conversation_free dell'utente; la ricerca ha la propria operazione
    const ops = await db.select().from(schema.operations).where(eq(schema.operations.userId, p.id));
    const free = ops.find((o) => o.type === "conversation_free");
    const searchOp = ops.find((o) => o.type === "search" && o.searchId === s!.id);
    expect(free).toBeTruthy();
    expect(free!.outcome).toBe("no_booking"); // docs/07 §4 anche senza giri del modello nel turno del clic
    expect(searchOp).toBeTruthy();
    const ev = await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.providerRef, turn1Responses));
    expect(ev.length).toBeGreaterThan(0);
    expect(ev.every((e) => e.operationId === free!.id)).toBe(true);
    expect(ev.some((e) => e.metric === "input_tokens" && e.quantity === 100)).toBe(true);

    // stale click: la stessa azione una seconda volta non crea una seconda ricerca
    const r3 = await click(p.id, find(r1, "Avvia ricerca disponibilità").id);
    expect(assistant(r3).text).toBe("Questa azione non è più disponibile.");
  });

  it.each(["va bene così, grazie", "ok grazie", "perfetto, ci penso"])("«%s» after the recap is not a consent: start_search is refused and no search starts (Trello #88)", async (text) => {
    const { p } = await setup();
    fakeOpenAI([...draftAndPreview]);
    await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    const outputs: unknown[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "start_search", args: {} }] }),
      (params) => {
        outputs.push(params.input);
        return { text: "Vuoi che avvii la ricerca?" };
      },
    ]);
    await say(p.id, text);
    expect(JSON.stringify(outputs[0])).toContain("authorization_required");
    expect(await getActiveSearch(p.id)).toBeUndefined();
  });

  it("an explicit 'sì' after the recap unlocks start_search; the turn's model usage moves to the search operation", async () => {
    const { p } = await setup();
    fakeOpenAI([...draftAndPreview]);
    await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    const fake = fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    const r = await say(p.id, "sì, avvia pure");
    const s = await getActiveSearch(p.id);
    expect(s).toBeTruthy();
    expect(assistant(r).text).toBe("Sto verificando.");
    const searchOp = (await db.select().from(schema.operations).where(and(eq(schema.operations.userId, p.id), eq(schema.operations.type, "search"))))[0]!;
    const ev = await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.providerRef, fake.ids));
    expect(ev.length).toBeGreaterThan(0);
    expect(ev.every((e) => e.operationId === searchOp.id)).toBe(true);
    // la conversation_free precedente e chiusa no_booking (docs/07 §4)
    const free = (await db.select().from(schema.operations).where(and(eq(schema.operations.userId, p.id), eq(schema.operations.type, "conversation_free"))))[0]!;
    expect(free.outcome).toBe("no_booking");
  });

  it("a free chat with no search is metered as conversation_free (player: no structure)", async () => {
    const { p } = await setup();
    const fake = fakeOpenAI([() => ({ text: "Ciao! Quando vuoi giocare?" })]);
    const r = await say(p.id, "ciao");
    expect(assistant(r).text).toBe("Ciao! Quando vuoi giocare?");
    const ev = await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.providerRef, fake.ids));
    const ops = await db.select().from(schema.operations).where(inArray(schema.operations.id, ev.map((e) => e.operationId)));
    expect(ops.map((o) => [o.type, o.userId, o.structureId])).toEqual([["conversation_free", p.id, null]]);
  });

  it("a player turn while a search is active is attributed to that search operation", async () => {
    const { p } = await setup();
    fakeOpenAI([...draftAndPreview]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    await click(p.id, find(r1, "Avvia ricerca disponibilità").id);
    const s = (await getActiveSearch(p.id))!;
    const fake = fakeOpenAI([() => ({ text: "Sto ancora verificando." })]);
    await say(p.id, "come va?");
    const ev = await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.providerRef, fake.ids));
    const [op] = await db.select().from(schema.operations).where(eq(schema.operations.id, ev[0]!.operationId));
    expect(op).toMatchObject({ type: "search", searchId: s.id });
  });

  it("text channels: the confirm widget degrades to the statement and «sì» starts the search, no «1) …» menu (Trello #58)", async () => {
    const { p } = await setup();
    fakeOpenAI([...draftAndPreview]);
    const key = `chat-${p.id}`;
    const reply = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "Mercoledì alle 21, calcetto, vicino a me" });
    const text1 = reply && "text" in reply ? reply.text : "";
    expect(text1).toContain("Se c'è posto nella prima prenoto subito. Per le altre chiedo prima a te. Va bene?");
    expect(text1).not.toMatch(/^\d+\) /m);
    expect(text1).toContain("Dimmi sì e parto. Se preferisci che prenoti subito anche le altre, scrivimi «automatica».");
    const fake = fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    const reply2 = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "sì" });
    expect(fake.calls.length).toBe(2);
    expect(await getActiveSearch(p.id)).toBeTruthy();
    expect(reply2 && "text" in reply2 ? reply2.text : "").toContain("Sto verificando");
    // la chat dei canali testuali e separata da quella della PWA (la memoria del Joker è una sola)
    const rows = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, p.id));
    expect(rows.map((c) => c.channel).sort()).toEqual(["telegram"]);
    const [memory] = await db.select().from(schema.agentMemories).where(eq(schema.agentMemories.userId, p.id));
    expect(memory!.openaiConversationId).toMatch(/^conv_fake_/);
    expect(memory!.lastChannel).toBe("telegram");
  });

  it("text channels: a bare «1» after the confirm statement does not start the search (it is a normal model turn)", async () => {
    const { p } = await setup();
    fakeOpenAI([...draftAndPreview]);
    const key = `chat-${p.id}`;
    await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "Mercoledì alle 21, calcetto, vicino a me" });
    const fake = fakeOpenAI([() => ({ text: "Scrivimi sì per avviare." })]);
    await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "1" });
    expect(fake.calls.length).toBe(1);
    expect(await getActiveSearch(p.id)).toBeUndefined();
  });

  it("text channels: «fai manuale» starts the search in manual mode even when the profile is automatic", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    fakeOpenAI([...draftAndPreview]);
    const key = `chat-${p.id}`;
    const r1 = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "Mercoledì alle 21, calcetto, vicino a me" });
    expect(r1 && "text" in r1 ? r1.text : "").toContain("Prenoto subito la prima che ha posto. Va bene?");
    fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "fai manuale" });
    expect((await getActiveSearch(p.id))?.mode).toBe("manual");
  });

  it("UC11: a new request while a search is active asks for confirmation; stopping needs the explicit action", async () => {
    const { p } = await setup();
    fakeOpenAI([...draftAndPreview]);
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    await click(p.id, find(r1, "Avvia ricerca disponibilità").id);
    const active = (await getActiveSearch(p.id))!;
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { reset: true, date: DAY, time: "20:00", football_type: 5 } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Hai già una ricerca attiva." }),
    ]);
    const r2 = await say(p.id, "meglio alle 20");
    expect((await getActiveSearch(p.id))!.id).toBe(active.id);
    const stop = find(r2, "Interrompi e prepara nuova richiesta");
    expect(find(r2, "Mantieni la ricerca attuale").variant).toBe("ghost");
    const fake = fakeOpenAI([]);
    const r3 = await click(p.id, stop.id);
    expect(fake.calls.length).toBe(0);
    expect(await getActiveSearch(p.id)).toBeUndefined();
    expect(assistant(r3).text).toContain("Ricerca interrotta");
    expect(find(r3, "Rivedi nuova richiesta")).toBeTruthy();
  });

  it("football_type 8 is accepted by draft_search (nothing missing); without 8-a-side fields the recap lists the available formats", async () => {
    const w8 = new World();
    const s8 = await w8.structure();
    const f8 = await w8.field(s8.id);
    const p = await w8.player({ order: [f8.id], at: { lat: w8.lat, lng: w8.lng } }); // un solo campo a 5
    cleanups.push(() => w8.cleanup());
    const outputs: string[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 8, near_me: true } }] }),
      (params) => {
        outputs.push(JSON.stringify(params.input));
        return { calls: [{ name: "preview_search", args: {} }] };
      },
      (params) => {
        outputs.push(JSON.stringify(params.input));
        return { text: "Non ci sono campi a 8: ci sono quelli a 5." };
      },
    ]);
    await say(p.id, "voglio giocare a 8 mercoledì alle 21");
    expect(outputs[0]).toContain('\\"footballType\\":8');
    expect(outputs[0]).toContain('\\"ready\\":true');
    expect(outputs[1]).toContain("no_eligible_fields");
    expect(outputs[1]).toContain('\\"reason\\":\\"format\\"');
    expect(outputs[1]).toContain('\\"requestedFootballType\\":8');
    expect(outputs[1]).toContain('\\"availableFootballTypes\\":[5]');
  });

  it("no_eligible_fields with reason filters when an 8-a-side field exists but is filtered out by price", async () => {
    const w8 = new World();
    const s8 = await w8.structure();
    const f8 = await w8.field(s8.id, { type: 8, priceCents: 20000 });
    const p = await w8.player({ order: [f8.id], at: { lat: w8.lat, lng: w8.lng }, maxPriceCents: 5000 });
    cleanups.push(() => w8.cleanup());
    const outputs: string[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 8, near_me: true } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      (params) => {
        outputs.push(JSON.stringify(params.input));
        return { text: "Nessun campo con questi filtri." };
      },
    ]);
    await say(p.id, "voglio giocare a 8 mercoledì alle 21");
    expect(outputs[0]).toContain("no_eligible_fields");
    expect(outputs[0]).toContain('\\"reason\\":\\"filters\\"');
    expect(outputs[0]).not.toContain("availableFootballTypes");
  });

  describe("gestore", () => {
    async function gestoreSetup() {
      const s = await w.structure();
      const f1 = await w.field(s.id, { name: `Campo 1 ${w.tag}` });
      const f2 = await w.field(s.id, { name: `Campo 2 ${w.tag}` });
      return { s, f1, f2 };
    }

    it("external occupation: proposal first (nothing written), the button records it, usage goes to the external_event operation", async () => {
      const { s, f2 } = await gestoreSetup();
      const fake = fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { field_id: f2.id, date: DAY, from_time: "19:00", to_time: "22:00", note: "Stefano" } }] }),
        () => ({ text: "Ho capito: campo 2 occupato dalle 19 alle 22." }),
      ]);
      const r1 = await say(s.gestoreId, "Domani dalle 19 alle 22 il campo 2 è occupato da Stefano", "gestore");
      expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f2.id))).toHaveLength(0);
      expect(find(r1, "Sì, fino alle 22:00")).toBeTruthy();
      expect(find(r1, "Cambia durata")).toBeTruthy();

      // conversation_free del gestore attribuita alla sua struttura
      const ev = await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.providerRef, fake.ids));
      const [op] = await db.select().from(schema.operations).where(eq(schema.operations.id, ev[0]!.operationId));
      expect(op).toMatchObject({ type: "conversation_free", structureId: s.id, actorRole: "gestore" });

      const f = fakeOpenAI([]);
      const r2 = await click(s.gestoreId, find(r1, "Conferma occupazione esterna").id, "gestore");
      expect(f.calls.length).toBe(0);
      const events = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f2.id));
      expect(events).toHaveLength(1);
      expect(events[0]!.note).toBe("Stefano");
      expect(assistant(r2).widgets.some((x) => x.type === "result_card" && x.state === "external")).toBe(true);
    });

    it("an external occupation is recorded after a bare 'sì' too, and attributed to the external_event operation", async () => {
      const { s, f1 } = await gestoreSetup();
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { field_id: f1.id, date: DAY, from_time: "19:00" } }] }),
        () => ({ text: "Campo 1 occupato dalle 19:00 alle 20:30?" }),
      ]);
      await say(s.gestoreId, "il campo 1 è occupato dalle 19", "gestore");
      const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, s.gestoreId));
      const proposal = Object.values((conv!.scope as { agent: { proposals: Record<string, { id: string }> } }).agent.proposals)[0]!;
      const fake = fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { proposal_id: proposal.id } }] }),
        () => ({ text: "Registrato." }),
      ]);
      await say(s.gestoreId, "sì", "gestore");
      expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f1.id))).toHaveLength(1);
      const ev = await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.providerRef, fake.ids));
      const [op] = await db.select().from(schema.operations).where(eq(schema.operations.id, ev[0]!.operationId));
      expect(op!.type).toBe("external_event");
      expect(op!.structureId).toBe(s.id);
    });

    it("a gestore cannot touch fields of another structure", async () => {
      const mine = await gestoreSetup();
      const other = await gestoreSetup();
      const outputs: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { field_id: other.f1.id, date: DAY, from_time: "19:00" } }] }),
        (params) => {
          outputs.push(params.input);
          return { text: "Non trovo quel campo." };
        },
      ]);
      await say(mine.s.gestoreId, "occupa il campo", "gestore");
      expect(JSON.stringify(outputs[0])).toContain("field_not_found");
      expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, other.f1.id))).toHaveLength(0);
    });

    it("a player cannot call gestore tools through the orchestrator", async () => {
      const { f2 } = await gestoreSetup();
      const { p } = await setup();
      const outputs: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { field_id: f2.id, date: DAY, from_time: "19:00", proposal_id: "x" } }] }),
        (params) => {
          outputs.push(params.input);
          return { text: "Non posso." };
        },
      ]);
      await say(p.id, "occupa il campo 2", "player");
      expect(JSON.stringify(outputs[0])).toContain("tool_not_allowed");
      expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f2.id))).toHaveLength(0);
    });

    it("a client claiming role gestore without being one is treated as a player", async () => {
      const { p } = await setup();
      const outputs: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "list_pending_checks", args: {} }] }),
        (params) => {
          outputs.push(params.input);
          return { text: "ok" };
        },
      ]);
      await say(p.id, "verifiche?", "gestore");
      expect(JSON.stringify(outputs[0])).toContain("tool_not_allowed");
    });

    it("answers a pending check with the button (no model) and rejects another structure's check", async () => {
      const { s, f1, f2 } = await gestoreSetup();
      // only Campo 1 is wanted (preferences are per structure: the price cap keeps Campo 2 out): a «sì» resolves the field without asking which one
      await db.update(schema.fields).set({ price90Cents: 12000 }).where(eq(schema.fields.id, f2.id));
      const player = await w.player({ order: [s.id], maxPriceCents: 10000 });
      void f1;
      const { createSearch } = await import("../../src/domain");
      const created = await createSearch(player.id, { startAt: new Date("2037-06-10T18:00:00.000Z"), footballType: 5 });
      expect(created.ok).toBe(true);
      fakeOpenAI([() => ({ calls: [{ name: "list_pending_checks", args: {} }] }), () => ({ text: "Hai una verifica in attesa." })]);
      const r1 = await say(s.gestoreId, "ci sono verifiche?", "gestore");
      const yes = find(r1, "Sì, libero");
      expect(find(r1, "No, occupato")).toBeTruthy();
      const fake = fakeOpenAI([]);
      const r2 = await click(s.gestoreId, yes.id, "gestore");
      expect(fake.calls.length).toBe(0);
      // the yes booked the first choice: the reply is the booking notice itself
      expect(assistant(r2).text).toMatch(/^Prenotazione effettuata\n#CC-/);
      expect(assistant(r2).text).toContain("Se è tutto corretto non devi fare nulla.");
      expect(assistant(r2).text).toContain("Se devi segnalare una variazione scrivimelo.");
      // no conflict-report buttons after the notice (S8): a variation is written to the agent
      expect(allActions(r2).find((x) => x.label === "Prenotazione esterna")).toBeUndefined();
      const [c] = await db.select().from(schema.availabilityChecks).where(and(eq(schema.availabilityChecks.structureId, s.id), eq(schema.availabilityChecks.status, "ANSWERED")));
      expect(c?.answer).toBe("yes");

      // un altro gestore non vede ne risponde alla verifica
      const intruder = await gestoreSetup();
      const r3 = await click(intruder.s.gestoreId, yes.id, "gestore");
      expect(assistant(r3).text).toBe("Questa azione non è più disponibile.");
    });

    it("a yes with two wanted fields asks which one (check_field actions, no model); the choice books it", async () => {
      const { s, f1, f2 } = await gestoreSetup();
      const player = await w.player({ order: [f1.id, f2.id] });
      const { createSearch } = await import("../../src/domain");
      const created = await createSearch(player.id, { startAt: new Date("2037-06-11T18:00:00.000Z"), footballType: 5 });
      expect(created.ok).toBe(true);
      fakeOpenAI([() => ({ calls: [{ name: "list_pending_checks", args: {} }] }), () => ({ text: "Hai una verifica in attesa." })]);
      const r1 = await say(s.gestoreId, "ci sono verifiche?", "gestore");
      expect(JSON.stringify(r1)).toContain(`${s.name} · calcio a 5`);
      const fake = fakeOpenAI([]);
      const r2 = await click(s.gestoreId, find(r1, "Sì, libero").id, "gestore");
      expect(fake.calls.length).toBe(0);
      expect(assistant(r2).text).toMatch(/^Quale campo è libero\?\n.+ · calcio a 5 · /);
      const second = find(r2, f2.name);
      expect(find(r2, f1.name)).toBeTruthy();
      const r3 = await click(s.gestoreId, second.id, "gestore");
      expect(assistant(r3).text).toMatch(/^Prenotazione effettuata\n#CC-/);
      const [c] = await db.select().from(schema.availabilityChecks).where(and(eq(schema.availabilityChecks.structureId, s.id), eq(schema.availabilityChecks.status, "ANSWERED")));
      expect(c).toMatchObject({ answer: "yes", fieldId: f2.id });
    });
  });
});

describe.skipIf(!hasDb)("POST/GET /api/chat (express router, OpenAI mocked)", () => {
  const w = new World();
  let server: import("node:http").Server;
  let base = "";
  let userId = "";
  let role: "player" | "gestore" | null = "player";

  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
    const express = (await import("express")).default;
    const { chatRouter } = await import("../../src/routes/api/chat");
    const app = express();
    app.use((req, _res, next) => {
      if (role) req.user = { id: userId, role, structureIds: [] };
      next();
    });
    app.use("/api/chat", chatRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/chat`;
    const s = await w.structure();
    const f = await w.field(s.id);
    userId = (await w.player({ order: [f.id] })).id;
  });
  afterAll(async () => {
    server.close();
    setOpenAIClient(null);
    await w.cleanup();
  });

  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("requires a session", async () => {
    role = null;
    expect((await fetch(`${base}/history`)).status).toBe(401);
    role = "player";
  });

  it("GET /draft: {} senza conversazione, la bozza dello scope quando c'e, {} dopo /reset", async () => {
    const get = async () => (await fetch(`${base}/draft`)).json();
    const state = await import("../../src/agent/state");
    const empty = (await w.player()).id;
    const saved = userId;
    userId = empty;
    expect(await get()).toEqual({});
    userId = saved;

    const conv = await state.loadConversation("pwa", userId, { id: userId, role: "player" });
    conv.scope.draft = { date: "2037-06-03", time: "21:00", footballType: 7, environment: "indoor", maxPriceCents: 1500, radiusKm: 12, mode: "auto", nearMe: true, structures: [{ id: "x", name: "Y" }] };
    await state.saveScope(conv);
    expect(await get()).toEqual({ date: "2037-06-03", time: "21:00", footballType: 7, environment: "indoor", maxPriceCents: 1500, radiusKm: 12, mode: "auto" });

    expect((await post("/reset", {})).status).toBe(204);
    expect(await get()).toEqual({});
  });

  it("GET /draft: {} se la riga della conversazione appartiene a un altro utente", async () => {
    const other = (await w.player()).id;
    const mine = (await w.player()).id;
    await db.insert(schema.conversations).values({ channel: "pwa", externalKey: mine, userId: other, role: "player", scope: { draft: { date: "2037-06-03", footballType: 7 }, notes: [] } });
    const saved = userId;
    userId = mine;
    try {
      expect(await (await fetch(`${base}/draft`)).json()).toEqual({});
    } finally {
      userId = saved;
    }
  });

  it("text message -> user + assistant messages with valid widgets, then paginated history; action by id; garbage rejected", async () => {
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: "2037-06-03", time: "21:00", football_type: 5 } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ecco il riepilogo." }),
    ]);
    const res = await post("/messages", { text: "Mercoledì alle 21 calcetto" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: Array<{ role: string; text: string; widgets: ChatWidget[] }> };
    expect(body.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    for (const x of body.messages[1]!.widgets) expect(ChatWidgetSchema.safeParse(x).success).toBe(true);
    const recap = body.messages[1]!.widgets.find((x) => x.type === "search_confirm");
    expect(recap).toBeTruthy();

    const h1 = (await (await fetch(`${base}/history?limit=1`)).json()) as { messages: unknown[]; nextBefore: string | null };
    expect(h1.messages).toHaveLength(1);
    expect(h1.nextBefore).toBeTruthy();
    const h2 = (await (await fetch(`${base}/history?limit=5&before=${encodeURIComponent(h1.nextBefore!)}`)).json()) as { messages: Array<{ role: string }> };
    expect(h2.messages.map((m) => m.role)).toEqual(["user"]);

    const authorize = (recap as Extract<ChatWidget, { type: "search_confirm" }>).action;
    // un payload forgiato dal client non conta: l'azione e quella salvata dal server
    const act = await post("/messages", { type: "action", actionId: authorize.id, payload: { type: "command", command: "alt_accept" } });
    expect(act.status).toBe(200);
    expect(await getActiveSearch(userId)).toBeTruthy();

    expect((await post("/messages", { text: "" })).status).toBe(400);
    expect((await post("/messages", { type: "action", actionId: "x", input: { fieldId: "y" } })).status).toBe(400);
    expect((await fetch(`${base}/history?before=nope`)).status).toBe(400);
  });

  it("transcribe: multipart audio -> metered transcription -> Trascrizione widget; rejects non-multipart and oversize", async () => {
    setOpenAIClient({ audio: { transcriptions: { create: async () => ({ text: " Venerdì alle 21 ", usage: { type: "duration", seconds: 7 } }) } } } as never);
    const fd = new FormData();
    fd.append("audio", new File([new Uint8Array(2048)], "a.webm", { type: "audio/webm" }));
    const res = await fetch(`${base}/transcribe`, { method: "POST", body: fd });
    expect(res.status).toBe(200);
    const j = (await res.json()) as { transcript: Extract<ChatWidget, { type: "transcript" }> };
    expect(ChatWidgetSchema.safeParse(j.transcript).success).toBe(true);
    expect(j.transcript).toMatchObject({ label: "Trascrizione", text: "Venerdì alle 21" });
    expect(j.transcript.actions.map((a) => a.label)).toEqual(["Usa questa richiesta", "Registra di nuovo"]);
    const ops = await db.select().from(schema.operations).where(eq(schema.operations.userId, userId));
    const ev = await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.operationId, ops.map((o) => o.id)));
    const audio = ev.find((e) => e.metric === "audio_seconds");
    expect(audio).toMatchObject({ quantity: 7, unit: "second" });
    expect(ops.find((o) => o.id === audio!.operationId)).toMatchObject({ type: "search", userId }); // il giocatore ha una ricerca attiva (test precedente)

    expect((await post("/transcribe", {})).status).toBe(415);
    const big = new FormData();
    big.append("audio", new File([new Uint8Array(5 * 1024 * 1024)], "a.webm", { type: "audio/webm" }));
    expect((await fetch(`${base}/transcribe`, { method: "POST", body: big })).status).toBe(413);
    const wrong = new FormData();
    wrong.append("audio", new File([new Uint8Array(10)], "a.txt", { type: "text/plain" }));
    expect((await fetch(`${base}/transcribe`, { method: "POST", body: wrong })).status).toBe(415);
  });
});

afterAll(async () => {
  await closeDb();
});
