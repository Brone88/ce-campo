import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { World, answer, closeDb, db, gestoreActor, hasDb, migrateOnce, optionState, resetConfig, schema, search, slot, stateOf } from "./helpers";
import { closeStructure, dayRange, getActiveSearch, recordExternalEvent } from "../../src/domain";
import { handleTurn, type TurnResult } from "../../src/agent";
import { agentInboundText } from "../../src/agent/channels";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { ChatActionInputSchema, ChatMessageSchema, ChatWidgetSchema, type ChatAction, type ChatWidget } from "@cecampo/shared";

type Step = () => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** Fake OpenAI at the provider boundary; keeps the tool outputs the model saw. */
function fakeOpenAI(script: Step[]) {
  const outputs: string[] = [];
  const instructions: string[] = [];
  let n = 0;
  setOpenAIClient({
    conversations: { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }), items: { create: async () => ({ data: [] }) } },
    responses: {
      create: async (params: { input: unknown; instructions?: string }) => {
        outputs.push(JSON.stringify(params.input));
        instructions.push(params.instructions ?? "");
        const step = script.shift();
        if (!step) throw new Error("fake model: script exhausted");
        const r = step();
        return {
          id: `resp_fake_${++n}_${Math.random().toString(36).slice(2, 6)}`,
          output: (r.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
          output_text: r.text ?? "",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
  return { outputs, instructions };
}

const DAY = "2037-06-03";
const assistant = (r: TurnResult) => r.messages.find((m) => m.role === "assistant")!;
const widget = <T extends ChatWidget["type"]>(r: TurnResult, type: T) => assistant(r).widgets.find((x) => x.type === type) as Extract<ChatWidget, { type: T }> | undefined;
const asAction = (a: ChatAction) => a;

describe.skipIf(!hasDb)("search structures: named structure, alternatives, confirm (Trello #58, #77)", () => {
  const worlds: World[] = [];
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    setOpenAIClient(null);
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  /** Four structures A..D, profile order B, C, D, A: the player names A. */
  async function setup(auto = false) {
    const w = new World();
    worlds.push(w);
    const A = await w.structure();
    const B = await w.structure();
    const C = await w.structure();
    const D = await w.structure();
    for (const s of [A, B, C, D]) await w.field(s.id);
    const p = await w.player({ order: [B.id, C.id, D.id, A.id], auto });
    return { w, A, B, C, D, p };
  }
  // the #58 flow (picker, then read-only confirm) is the one of the text channels: these helpers run on Telegram.
  // The PWA has its own editable confirm (Trello #77): see pwaSay / pwaClick below.
  const say = (userId: string, text: string) => handleTurn({ userId, role: "player", channel: "telegram", externalKey: userId, input: { text } });
  const click = (userId: string, actionId: string, input?: unknown) =>
    handleTurn({ userId, role: "player", channel: "telegram", externalKey: userId, input: { actionId, input: input as never } });
  const pwaSay = (userId: string, text: string) => handleTurn({ userId, role: "player", channel: "pwa", externalKey: userId, input: { text } });
  const pwaClick = (userId: string, actionId: string, input?: unknown) =>
    handleTurn({ userId, role: "player", channel: "pwa", externalKey: userId, input: { actionId, input: input as never } });
  const draftNamed = (name: string): Step[] => [
    () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, structures: [name] } }] }),
    () => ({ calls: [{ name: "preview_search", args: {} }] }),
    () => ({ text: "Vuoi valutare anche le altre?" }),
  ];
  const searchRanks = async (userId: string) => [...(await getActiveSearch(userId))!.options].sort((a, b) => a.rank - b.rank).map((o) => o.structureId);

  it("a named structure shows the picker (named first and locked, then the profile order without it); «none» confirms with only that one and the search covers only it", async () => {
    const { A, B, C, D, p } = await setup();
    const fake = fakeOpenAI(draftNamed(A.name));
    const r1 = await say(p.id, "Voglio giocare domani alle 21 a 5 all'Antistadio");
    const picker = widget(r1, "structure_picker")!;
    expect(picker.title).toBe("Vuoi valutare anche queste alternative?");
    expect(picker.items.map((i) => [i.title, i.checked, !!i.locked])).toEqual([
      [A.name, true, true],
      [B.name, true, false],
      [C.name, true, false],
      [D.name, true, false],
    ]);
    expect(asAction(picker.action).label).toBe("Sì, valutale");
    expect(widget(r1, "search_confirm")).toBeUndefined();
    expect(fake.outputs[2]).toContain("alternatives_offered");
    expect(fake.outputs[2]).not.toContain(A.id); // names only, never ids

    const fake2 = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { alternatives: "none" } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ok." }),
    ]);
    const r2 = await say(p.id, "no");
    const confirm = widget(r2, "search_confirm")!;
    expect(confirm.rows.map((r) => r.title)).toEqual([A.name]);
    expect(confirm.action.label).toBe("Avvia ricerca disponibilità");
    expect(confirm.checkbox).toEqual({ label: "Prenotazione automatica", checked: false, editable: true });
    expect(confirm.statement).toBe("Se c'è posto prenoto subito. Va bene?");
    expect(fake2.outputs[2]).toContain("confirm_shown");

    await click(p.id, confirm.action.id);
    expect(await searchRanks(p.id)).toEqual([A.id]);
  });

  it("the picker: one structure unchecked and one moved (alternatives_set input) gives that order in the confirm and in the search", async () => {
    const { A, B, D, p } = await setup();
    fakeOpenAI(draftNamed(A.name));
    const r1 = await say(p.id, "Antistadio domani alle 21");
    const picker = widget(r1, "structure_picker")!;
    const id = (name: string) => picker.items.find((i) => i.title === name)!.structureId;
    fakeOpenAI([]);
    // C removed, D moved before B; a foreign id is dropped
    const r2 = await click(p.id, picker.action.id, { structureIds: [id(A.name), id(D.name), id(B.name), "99999999-9999-4999-8999-999999999999"] });
    const confirm = widget(r2, "search_confirm")!;
    expect(confirm.rows.map((r) => r.title)).toEqual([A.name, D.name, B.name]);
    expect(widget(r2, "structure_picker")).toBeUndefined();
    await click(p.id, confirm.action.id);
    expect(await searchRanks(p.id)).toEqual([A.id, D.id, B.id]);
  });

  it("the named structure stays first and present whatever the client sends; an answered picker is stale", async () => {
    const { A, B, p } = await setup();
    fakeOpenAI(draftNamed(A.name));
    const r1 = await say(p.id, "Antistadio domani alle 21");
    const picker = widget(r1, "structure_picker")!;
    const id = (name: string) => picker.items.find((i) => i.title === name)!.structureId;
    const r2 = await click(p.id, picker.action.id, { structureIds: [id(B.name)] });
    expect(widget(r2, "search_confirm")!.rows.map((r) => r.title)).toEqual([A.name, B.name]);
    const r3 = await click(p.id, picker.action.id, { structureIds: [id(A.name)] });
    expect(assistant(r3).text).toBe("Questa azione non è più disponibile.");
  });

  it("«all» = the named structure + the profile order, without repeating it", async () => {
    const { A, B, C, D, p } = await setup();
    fakeOpenAI(draftNamed(A.name));
    await say(p.id, "Antistadio domani alle 21");
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { alternatives: "all" } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ok." }),
    ]);
    const r2 = await say(p.id, "sì");
    expect(widget(r2, "search_confirm")!.rows.map((r) => r.title)).toEqual([A.name, B.name, C.name, D.name]);
  });

  it("a new list sent while the picker is open (structures) closes the question and goes to the confirm", async () => {
    const { A, B, D, p } = await setup();
    fakeOpenAI(draftNamed(A.name));
    await say(p.id, "Antistadio domani alle 21");
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { structures: [A.name, D.name, B.name] } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ok." }),
    ]);
    const r2 = await say(p.id, "solo Antistadio, poi la D e la B");
    expect(widget(r2, "search_confirm")!.rows.map((r) => r.title)).toEqual([A.name, D.name, B.name]);
  });

  it("an ambiguous or unknown name is not applied and is reported by name", async () => {
    const { w, p } = await setup();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, structures: [w.tag, "Nessuna Struttura"] } }] }),
      () => ({ text: "Quale intendi?" }),
    ]);
    await say(p.id, "voglio giocare al campo");
    expect(fake.outputs[1]).toContain("ambiguousStructures");
    expect(fake.outputs[1]).toContain("unknownStructures");
    expect(fake.outputs[1]).toContain("Nessuna Struttura");
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, p.id));
    const draft = (c!.scope as { agent: { draft: { structures?: unknown } } }).agent.draft;
    expect(draft.structures).toBeUndefined();
  });

  it("draft_search carries `next` (call preview_search now) only when ready with a clean draft", async () => {
    const { p } = await setup();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true } }] }),
      () => ({ text: "Ok." }),
    ]);
    await say(p.id, "domani alle 21");
    expect(fake.outputs[1]).toContain("ready\\\":true");
    expect(fake.outputs[1]).toContain("chiama ora preview_search in questa stessa risposta");
  });

  it("draft_search has no `next` with unknownStructures", async () => {
    const { p } = await setup();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, structures: ["Nessuna Struttura"] } }] }),
      () => ({ text: "Quale intendi?" }),
    ]);
    await say(p.id, "voglio giocare al campo");
    expect(fake.outputs[1]).toContain("unknownStructures");
    expect(fake.outputs[1]).not.toContain("chiama ora preview_search");
  });

  it("draft_search has no `next` with a locationNote (near_me without a home location)", async () => {
    const { p } = await setup();
    await db.update(schema.playerPrefs).set({ homeLat: null, homeLng: null }).where(eq(schema.playerPrefs.userId, p.id));
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true } }] }),
      () => ({ text: "Dove sei?" }),
    ]);
    await say(p.id, "vicino a me domani alle 21");
    expect(fake.outputs[1]).toContain("locationNote");
    expect(fake.outputs[1]).not.toContain("chiama ora preview_search");
  });

  it("no structure named: straight to the confirm with the profile list (no picker)", async () => {
    const { p } = await setup();
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ok." }),
    ]);
    const r = await say(p.id, "domani alle 21");
    expect(widget(r, "structure_picker")).toBeUndefined();
    expect(widget(r, "search_confirm")).toBeTruthy();
  });

  it("the checkbox travels with the authorize action: automatic:false starts a manual search on an automatic profile", async () => {
    const { p } = await setup(true);
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Ok." }),
    ]);
    const r1 = await say(p.id, "domani alle 21");
    const confirm = widget(r1, "search_confirm")!;
    expect(confirm.checkbox.checked).toBe(true);
    expect(confirm.statement).toBe("Prenoto subito la prima che ha posto. Va bene?");
    await click(p.id, confirm.action.id, { automatic: false });
    expect((await getActiveSearch(p.id))!.mode).toBe("manual");
  });

  it("text channel: the picker is a read-only list and the statement follows; a plain «sì» starts the search with the chosen structure only", async () => {
    const { A, B, p } = await setup();
    const key = `tg-${p.id}`;
    fakeOpenAI(draftNamed(A.name));
    const r1 = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "Antistadio domani alle 21" });
    const t1 = r1 && "text" in r1 ? r1.text : "";
    expect(t1).toContain("Vuoi valutare anche queste alternative?");
    expect(t1).toContain(`• ${A.name}`);
    expect(t1).toContain(`• ${B.name}`);
    expect(t1).toContain("Sono in ordine di preferenza.");
    expect(t1).toContain("Dimmi sì, no, oppure quali togliere.");
    expect(t1).not.toContain("Sì, valutale");
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { alternatives: "none" } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r2 = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "no" });
    // una sola struttura: si prenota da sola, niente scelta della modalità e niente etichetta di preferenza (Trello #159)
    const text2 = r2 && "text" in r2 ? r2.text : "";
    expect(text2).toContain("Se c'è posto prenoto subito. Va bene?\nDimmi sì e parto.");
    expect(text2).not.toMatch(/automatica|manuale|Prima preferenza/);
    fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "sì" });
    expect(await searchRanks(p.id)).toEqual([A.id]);
  });

  // D70: su Telegram lo stato delle verifiche sta nel messaggio di stato, non nelle schede; su WhatsApp le schede restano
  it.each([
    ["telegram", false],
    ["whatsapp", true],
  ] as const)("%s: start_search risponde con le schede pending nascoste solo su Telegram, e searchStarted solo su Telegram", async (channel, keepsPending) => {
    const { A, p } = await setup();
    const turn = (input: Parameters<typeof handleTurn>[0]["input"]) => handleTurn({ userId: p.id, role: "player", channel, externalKey: `${channel}-${p.id}`, input });
    fakeOpenAI(draftNamed(A.name));
    await turn({ text: "Antistadio domani alle 21" });
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { alternatives: "none" } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r2 = await turn({ text: "no" });
    const confirm = widget(r2, "search_confirm")!;
    const r3 = await turn({ actionId: confirm.action.id });
    const cards = assistant(r3).widgets.filter((w) => w.type === "result_card");
    expect(cards.some((c) => c.state === "pending")).toBe(keepsPending);
    expect(assistant(r3).widgets.some((w) => w.type === "info")).toBe(true);
    const active = (await getActiveSearch(p.id))!;
    expect(r3.searchStarted).toBe(channel === "telegram" ? active.id : undefined);
  });

  it("a search that is born closed (its only structure is occupied after the recap) answers «Nessuna disponibilità» with the proposal and keeps the draft", async () => {
    const { A, p } = await setup();
    fakeOpenAI(draftNamed(A.name));
    await say(p.id, "Antistadio domani alle 21");
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { alternatives: "none" } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r2 = await say(p.id, "no");
    const confirm = widget(r2, "search_confirm")!;
    // occupata dopo il riepilogo (prima, la struttura sarebbe gia segnata «Non disponibile» nel riepilogo)
    const at = new Date(`${DAY}T19:00:00.000Z`);
    await recordExternalEvent({ structureId: A.id, fieldId: (await db.select().from(schema.fields).where(eq(schema.fields.structureId, A.id)))[0]!.id, from: at, to: new Date(at.getTime() + 90 * 60_000), actor: gestoreActor(A.gestoreId) });
    const r3 = await click(p.id, confirm.action.id);
    const reply = assistant(r3);
    expect(reply.text).toContain("non ha trovato campi disponibili per la tua ricerca. Vuoi riprovare con un altro orario?");
    const info = reply.widgets.find((x) => x.type === "info") as { text: string } | undefined;
    expect(info?.text).toBe("Nessuna disponibilità");
    expect(await getActiveSearch(p.id)).toBeUndefined();
    const [last] = await db.select().from(schema.searches).where(eq(schema.searches.userId, p.id));
    expect(last!.status).toBe("NO_AVAILABILITY");
    // the draft is kept: get_active_search exposes the closed search and the player can retry

    const outputs = fakeOpenAI([() => ({ calls: [{ name: "get_active_search", args: {} }] }), () => ({ text: "Riproviamo?" })]).outputs;
    await say(p.id, "e adesso?");
    const seen = outputs.join("");
    expect(seen).toContain("no_availability");
    expect(seen).toContain(A.name);
  });

  it("«No, continua» on the last live proposal closes the search: the reply is the proposal and the cards say «Nessuna disponibilità»", async () => {
    const w = new World();
    worlds.push(w);
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: false });
    const start = slot(40);
    const sr = await search(p.id, start);
    await answer(s1, f1.id, start, "no");
    await answer(s2, f2.id, start, "yes");
    fakeOpenAI([() => ({ calls: [{ name: "get_active_search", args: {} }] }), () => ({ text: "Ecco." })]);
    const r1 = await say(p.id, "a che punto siamo?");
    const decline = assistant(r1).widgets.flatMap((x) => (x.type === "result_card" ? (x.actions ?? []) : [])).find((a) => a.label === "No, continua");
    expect(decline).toBeTruthy();
    const r2 = await click(p.id, decline!.id);
    const reply = assistant(r2);
    expect(reply.text).toContain("Vuoi riprovare con un altro orario?");
    expect(reply.widgets.some((x) => x.type === "info" && x.text === "Nessuna disponibilità")).toBe(true);
    expect((await stateOf(sr.id)).status).toBe("NO_AVAILABILITY");
  });

  const tg = (p: { id: string }, key: string, text: string) => agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text });
  const previewScript = (): Step[] => [
    () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true } }] }),
    () => ({ calls: [{ name: "preview_search", args: {} }] }),
    () => ({ text: "" }),
  ];
  const startScript = (): Step[] => [() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Ok." })];

  it("«sì, manuale» / «ok automatica» choose the mode and authorize; «no, manuale» authorizes nothing", async () => {
    const a = await setup(true);
    fakeOpenAI(previewScript());
    await tg(a.p, `tg-${a.p.id}`, "domani alle 21");
    fakeOpenAI(startScript());
    await tg(a.p, `tg-${a.p.id}`, "sì, manuale");
    expect((await getActiveSearch(a.p.id))!.mode).toBe("manual");

    const b = await setup(false);
    fakeOpenAI(previewScript());
    await tg(b.p, `tg-${b.p.id}`, "domani alle 21");
    fakeOpenAI(startScript());
    await tg(b.p, `tg-${b.p.id}`, "ok automatica");
    expect((await getActiveSearch(b.p.id))!.mode).toBe("auto");

    const c = await setup(false);
    fakeOpenAI(previewScript());
    await tg(c.p, `tg-${c.p.id}`, "domani alle 21");
    fakeOpenAI(startScript());
    await tg(c.p, `tg-${c.p.id}`, "no, manuale");
    expect(await getActiveSearch(c.p.id)).toBeUndefined();
  });

  it("replies that mention a mode without being just the mode authorize nothing, not even as a plain yes", async () => {
    for (const text of ["sì, niente automatica", "sì, senza automatica", "ok, mai in automatico", "sì, togli l'automatica", "sì, automatica disattivata", "sì, manualmente", "sì, a mano", "sì automaticamente", "sì auto"]) {
      const { p } = await setup(false);
      fakeOpenAI(previewScript());
      await tg(p, `tg-${p.id}`, "domani alle 21");
      fakeOpenAI(startScript());
      await tg(p, `tg-${p.id}`, text);
      expect(await getActiveSearch(p.id), text).toBeUndefined();
    }
  });

  it("a mode reply with a single pending «yes» that is not the search authorization authorizes nothing", async () => {
    const { p } = await setup(false);
    const key = `tg-${p.id}`;
    fakeOpenAI(previewScript());
    await tg(p, key, "domani alle 21");
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, p.id));
    const agent = (c!.scope as { agent: { pending: Record<string, { command: string }>; last: { options: Array<{ actionId: string }> } } }).agent;
    const authId = agent.last.options[0]!.actionId;
    delete agent.pending[authId];
    agent.pending.x2 = { command: "option_accept", args: { searchId: "s", optionId: "o" }, createdAt: new Date().toISOString(), yes: true, label: "Altro" } as never;
    agent.last.options = [{ n: 1, actionId: "x2", label: "Altro", yes: true } as never];
    await db.update(schema.conversations).set({ scope: { agent } }).where(eq(schema.conversations.id, c!.id));
    fakeOpenAI(startScript());
    await tg(p, key, "sì, manuale");
    expect(await getActiveSearch(p.id)).toBeUndefined();
  });

  it("the same list sent while the picker is open means «only those»: no second picker", async () => {
    const { A, p } = await setup();
    fakeOpenAI(draftNamed(A.name));
    await say(p.id, "Antistadio domani alle 21");
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { structures: [A.name] } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r2 = await say(p.id, "solo l'Antistadio");
    expect(widget(r2, "structure_picker")).toBeUndefined();
    expect(widget(r2, "search_confirm")!.rows.map((r) => r.title)).toEqual([A.name]);
  });

  it("a mode reply with more than one «yes» option pending authorizes nothing", async () => {
    const { p } = await setup(false);
    const key = `tg-${p.id}`;
    fakeOpenAI(previewScript());
    await tg(p, key, "domani alle 21");
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, p.id));
    const agent = (c!.scope as { agent: { pending: Record<string, unknown>; last: { options: unknown[] } } }).agent;
    agent.pending.x2 = { command: "option_accept", args: { searchId: "s", optionId: "o" }, createdAt: new Date().toISOString(), yes: true, label: "Altro" };
    agent.last.options.push({ n: 1, actionId: "x2", label: "Altro", yes: true });
    await db.update(schema.conversations).set({ scope: { agent } }).where(eq(schema.conversations.id, c!.id));
    fakeOpenAI(startScript());
    await tg(p, key, "manuale");
    expect(await getActiveSearch(p.id)).toBeUndefined();
  });

  it("the mode asked before the picker is kept for the confirm", async () => {
    const { A, p } = await setup(false);
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, structures: [A.name] } }] }),
      () => ({ calls: [{ name: "preview_search", args: { mode: "auto" } }] }),
      () => ({ text: "" }),
    ]);
    const r1 = await say(p.id, "Antistadio, in automatico");
    fakeOpenAI([]);
    const r2 = await click(p.id, widget(r1, "structure_picker")!.action.id, { structureIds: widget(r1, "structure_picker")!.items.map((i) => i.structureId) });
    expect(widget(r2, "search_confirm")!.checkbox.checked).toBe(true);
  });

  it("a named structure with no eligible field reports it with the number of alternatives", async () => {
    const w = new World();
    worlds.push(w);
    const A = await w.structure();
    const B = await w.structure();
    await w.field(A.id, { type: 7 });
    await w.field(B.id);
    const p = await w.player({ order: [B.id, A.id] });
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, structures: [A.name] } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "Nessun campo." }),
    ]);
    await say(p.id, "voglio la struttura A");
    const out = JSON.parse((JSON.parse(fake.outputs[2]!) as Array<{ output: string }>)[0]!.output);
    expect(out).toMatchObject({ status: "no_eligible_fields", named: [`⟦${A.name}⟧`], alternativesAvailable: 1 });
    expect(out.availableFootballTypes ?? []).not.toContain(5);
  });

  it("«all'Antistadio» resolves to the structure (articles and prepositions are stripped)", async () => {
    const { A, p } = await setup();
    const named = `Antistadio ${A.id.slice(0, 6)}`.replace(/[0-9]/g, "x");
    await db.update(schema.structures).set({ name: named }).where(eq(schema.structures.id, A.id));
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, structures: ["all'Antistadio"] } }] }),
      () => ({ text: "Ok." }),
    ]);
    await say(p.id, "all'Antistadio domani alle 21");
    expect(fake.outputs[1]).not.toContain("unknownStructures");
    expect(fake.outputs[1]).toContain(named);
  });

  it("an older picker is stale once a newer one is shown", async () => {
    const { A, B, p } = await setup();
    fakeOpenAI(draftNamed(A.name));
    const r1 = await say(p.id, "Antistadio domani alle 21");
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { reset: true, date: DAY, time: "21:00", football_type: 5, near_me: true, structures: [B.name] } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r2 = await say(p.id, "meglio la B");
    expect(widget(r2, "structure_picker")).toBeTruthy();
    const r3 = await click(p.id, widget(r1, "structure_picker")!.action.id, { structureIds: [A.id] });
    expect(assistant(r3).text).toBe("Questa azione non è più disponibile.");
  });

  it("two named structures are searched in that order; a named structure excluded in the profile is still searched; the profile is untouched", async () => {
    const { A, B, C, p } = await setup();
    await db.update(schema.playerPrefs).set({ excludedStructureIds: [C.id] }).where(eq(schema.playerPrefs.userId, p.id));
    const [before] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, structures: [C.name, A.name] } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r1 = await say(p.id, "C e A");
    expect(widget(r1, "structure_picker")!.items.slice(0, 2).map((i) => i.title)).toEqual([C.name, A.name]);
    fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { alternatives: "none" } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r2 = await say(p.id, "no");
    await click(p.id, widget(r2, "search_confirm")!.action.id);
    expect(await searchRanks(p.id)).toEqual([C.id, A.id]);
    const [after] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect([after!.orderedStructureIds, after!.excludedStructureIds, after!.automaticBookingDefault]).toEqual([before!.orderedStructureIds, before!.excludedStructureIds, before!.automaticBookingDefault]);
    void B;
  });

  /* ───────── PWA: the editable confirm (Trello #77) ───────── */

  const plainScript = (structures?: string[]): Step[] => [
    () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, ...(structures ? { structures } : {}) } }] }),
    () => ({ calls: [{ name: "preview_search", args: {} }] }),
    () => ({ text: "Ok." }),
  ];
  const itemsOf = (r: TurnResult) => widget(r, "search_confirm")!.items!;
  const agentScope = async (userId: string) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, userId));
    return (c!.scope as { agent: { draft?: { structures?: Array<{ id: string; name: string }>; alternatives?: string }; recap?: { structureIds?: string[]; offered?: string[] } } }).agent;
  };
  const idOf = (items: Array<{ structureId: string; title: string }>, name: string) => items.find((i) => i.title === name)!.structureId;
  const FOREIGN = "99999999-9999-4999-8999-999999999999";
  const NONE = "Seleziona almeno una struttura per avviare la ricerca.";

  it("pwa: a named structure goes straight to the editable confirm (no picker): named first and checked, the profile ones after it unchecked", async () => {
    const { A, B, C, D, p } = await setup();
    const fake = fakeOpenAI(plainScript([A.name]));
    const r = await pwaSay(p.id, "Antistadio domani alle 21");
    expect(widget(r, "structure_picker")).toBeUndefined();
    const confirm = widget(r, "search_confirm")!;
    expect(confirm.rows).toEqual([]);
    expect(confirm.labels).toEqual({ first: "Prima preferenza effettiva", other: "Alternativa", excluded: "Esclusa" });
    expect(confirm.items!.map((i) => [i.title, i.checked])).toEqual([
      [A.name, true],
      [B.name, false],
      [C.name, false],
      [D.name, false],
    ]);
    expect(confirm.items![0]!.subtitle).toMatch(/^1 campo · /); // no first/alternative tag in the subtitle
    expect(fake.outputs[2]).toContain("confirm_shown");
    expect(fake.outputs[2]).toContain("unchecked");
    expect(fake.outputs[2]).not.toContain(A.id);
    const scope = await agentScope(p.id);
    expect(scope.recap!.structureIds).toEqual([A.id]);
    expect(scope.recap!.offered).toEqual([B.id, C.id, D.id, A.id]); // candidates, profile order
  });

  it("pwa: no names: the profile order, the profile-excluded structures shown unchecked; the profile is never written", async () => {
    const { A, B, C, D, p } = await setup();
    await db.update(schema.playerPrefs).set({ excludedStructureIds: [C.id] }).where(eq(schema.playerPrefs.userId, p.id));
    const [before] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    fakeOpenAI(plainScript());
    const r = await pwaSay(p.id, "domani alle 21");
    expect(itemsOf(r).map((i) => [i.title, i.checked])).toEqual([
      [B.name, true],
      [C.name, false],
      [D.name, true],
      [A.name, true],
    ]);
    await pwaClick(p.id, widget(r, "search_confirm")!.action.id, { structureIds: [idOf(itemsOf(r), C.name), idOf(itemsOf(r), B.name)] });
    expect(await searchRanks(p.id)).toEqual([C.id, B.id]);
    const [after] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect([after!.orderedStructureIds, after!.excludedStructureIds]).toEqual([before!.orderedStructureIds, before!.excludedStructureIds]);
  });

  it("pwa: authorize with a reordered and reduced list; the named structure can be unchecked; a foreign id and duplicates are dropped", async () => {
    const { A, B, D, p } = await setup();
    fakeOpenAI(plainScript([A.name]));
    const r = await pwaSay(p.id, "Antistadio domani alle 21");
    const items = itemsOf(r);
    await pwaClick(p.id, widget(r, "search_confirm")!.action.id, {
      structureIds: [idOf(items, D.name), idOf(items, B.name), idOf(items, D.name), FOREIGN],
      automatic: true,
    });
    // A (named) was unchecked: it is not searched
    expect(await searchRanks(p.id)).toEqual([D.id, B.id]);
    expect((await getActiveSearch(p.id))!.mode).toBe("auto");
  });

  it("pwa: an empty list is refused and starts nothing; the confirm stays usable", async () => {
    const { A, p } = await setup();
    fakeOpenAI(plainScript([A.name]));
    const r = await pwaSay(p.id, "Antistadio domani alle 21");
    const confirm = widget(r, "search_confirm")!;
    const r2 = await pwaClick(p.id, confirm.action.id, { structureIds: [] });
    expect(assistant(r2).text).toBe(NONE);
    expect(await getActiveSearch(p.id)).toBeUndefined();
    // only foreign ids is the same as nothing
    const r3 = await pwaClick(p.id, confirm.action.id, { structureIds: [FOREIGN] });
    expect(assistant(r3).text).toBe(NONE);
    expect(await getActiveSearch(p.id)).toBeUndefined();
    await pwaClick(p.id, confirm.action.id, { structureIds: [A.id] });
    expect(await searchRanks(p.id)).toEqual([A.id]);
  });

  it("pwa: an old confirm (no structureIds in the input) starts the initial checked list", async () => {
    const { A, p } = await setup();
    fakeOpenAI(plainScript([A.name]));
    const r = await pwaSay(p.id, "Antistadio domani alle 21");
    await pwaClick(p.id, widget(r, "search_confirm")!.action.id, { automatic: false });
    expect(await searchRanks(p.id)).toEqual([A.id]);
  });

  it("pwa: a typed yes starts exactly what the widget showed checked by default", async () => {
    const { A, p } = await setup();
    fakeOpenAI(plainScript([A.name]));
    await pwaSay(p.id, "Antistadio domani alle 21");
    fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    await pwaSay(p.id, "sì");
    expect(await searchRanks(p.id)).toEqual([A.id]);
  });

  it("pwa: the chosen list is written back to the draft: after Nessuna disponibilità the next confirm keeps it", async () => {
    const { A, p } = await setup();
    fakeOpenAI(plainScript());
    const r = await pwaSay(p.id, "domani alle 21");
    // only A (occupied after the recap): the search is born closed
    const at = new Date(`${DAY}T19:00:00.000Z`);
    await recordExternalEvent({ structureId: A.id, fieldId: (await db.select().from(schema.fields).where(eq(schema.fields.structureId, A.id)))[0]!.id, from: at, to: new Date(at.getTime() + 90 * 60_000), actor: gestoreActor(A.gestoreId) });
    await pwaClick(p.id, widget(r, "search_confirm")!.action.id, { structureIds: [idOf(itemsOf(r), A.name)] });
    expect(await getActiveSearch(p.id)).toBeUndefined();
    const scope = await agentScope(p.id);
    expect(scope.draft!.structures).toEqual([{ id: A.id, name: A.name }]);
    expect(scope.draft!.alternatives).toBe("done");
    fakeOpenAI([() => ({ calls: [{ name: "preview_search", args: {} }] }), () => ({ text: "Ok." })]);
    const r2 = await pwaSay(p.id, "riproviamo");
    const again = itemsOf(r2);
    // A e' ora occupata nello slot: resta nella lista ma in fondo, non spuntata, «Non disponibile»
    const mine = again.find((i) => i.title === A.name)!;
    expect(mine.checked).toBe(false);
    expect(mine.status).toBe("Non disponibile");
    expect(again[again.length - 1]!.title).toBe(A.name);
  });

  it("pwa: the profile excludes everything: the confirm still shows every structure, all unchecked, and cannot start until one is checked", async () => {
    const { A, B, C, D, p } = await setup();
    await db.update(schema.playerPrefs).set({ excludedStructureIds: [A.id, B.id, C.id, D.id] }).where(eq(schema.playerPrefs.userId, p.id));
    fakeOpenAI(plainScript());
    const r = await pwaSay(p.id, "domani alle 21");
    const confirm = widget(r, "search_confirm")!;
    expect(confirm.items!.map((i) => i.checked)).toEqual([false, false, false, false]);
    expect((await agentScope(p.id)).recap!.structureIds).toEqual([]);
    // a typed yes with nothing checked starts nothing
    fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Non posso." })]);
    await pwaSay(p.id, "sì");
    expect(await getActiveSearch(p.id)).toBeUndefined();
    await pwaClick(p.id, confirm.action.id, { structureIds: [idOf(confirm.items!, B.name)] });
    expect(await searchRanks(p.id)).toEqual([B.id]);
  });

  it("pwa: the editable confirm carries the excluded label and the hint", async () => {
    const { p } = await setup();
    fakeOpenAI(plainScript());
    const confirm = widget(await pwaSay(p.id, "domani alle 21"), "search_confirm")!;
    expect(confirm.labels?.excluded).toBe("Esclusa");
    expect(confirm.hint).toBe("Scegli con la spunta le strutture da contattare e mettile in ordine.");
    expect(confirm.editable).toBeUndefined();
  });

  it("a stored message with the old «recap» widget still parses, and the new input keys validate", () => {
    const act = { id: "a", label: "Autorizza e avvia la ricerca", variant: "primary", action: { type: "command", command: "authorize_search" } };
    const recap = {
      type: "recap",
      title: "Prima di partire",
      subtitle: "s",
      recapId: "r",
      mode: { question: "Come vuoi prenotare?", value: "manual", editable: true, options: [{ ...act, id: "m", label: "Automatica", action: { type: "command", command: "set_search_mode" } }], description: "d", scopeNote: "n" },
      rows: [],
      actions: [act, { ...act, id: "b", label: "Modifica", action: { type: "command", command: "edit_search" } }, { ...act, id: "c", label: "Salva come predefinito", action: { type: "command", command: "save_search_default" } }],
    };
    expect(ChatWidgetSchema.safeParse(recap).success).toBe(true);
    const msg = { id: "11111111-1111-4111-8111-111111111111", role: "assistant", text: null, widgets: [recap], createdAt: "2037-01-01T00:00:00.000Z" };
    expect(ChatMessageSchema.safeParse(msg).success).toBe(true);
    expect(ChatActionInputSchema.safeParse({ automatic: true, structureIds: ["11111111-1111-4111-8111-111111111111"] }).success).toBe(true);
    expect(ChatActionInputSchema.safeParse({ automatic: "si" }).success).toBe(false);
    expect(ChatActionInputSchema.safeParse({ other: 1 }).success).toBe(false);
  });

  /* ───────── strutture chiuse o non disponibili nello slot (Trello #82) ───────── */

  const TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
  const sayText = async (userId: string, text: string) => {
    const r = await agentInboundText({ channel: "telegram", user: { id: userId, role: "player" }, externalKey: `t-${userId}`, text });
    return r && "text" in r ? (r.text ?? "") : "";
  };
  const closeAt = (s: { id: string; gestoreId: string }, note?: string) => closeStructure({ structureId: s.id, ranges: [dayRange(DAY, TIMES)!], ...(note ? { note } : {}), actor: gestoreActor(s.gestoreId) });
  const occupyAt = async (s: { id: string; gestoreId: string }) => {
    const at = new Date(`${DAY}T19:00:00.000Z`);
    for (const f of await db.select().from(schema.fields).where(eq(schema.fields.structureId, s.id))) await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: at, to: new Date(at.getTime() + 90 * 60_000), actor: gestoreActor(s.gestoreId) });
  };

  it("pwa: le strutture chiuse o non disponibili vanno in fondo, non spuntate, con lo stato; fuori da recap.structureIds, dentro recap.offered; il risultato dello strumento le elenca", async () => {
    const { A, B, C, D, p } = await setup();
    await closeAt(B, "Ferie");
    await occupyAt(D);
    const fake = fakeOpenAI(plainScript());
    const r = await pwaSay(p.id, "domani alle 21");
    const items = itemsOf(r);
    expect(items.map((i) => [i.title, i.checked, i.status])).toEqual([
      [C.name, true, undefined],
      [A.name, true, undefined],
      [B.name, false, "Chiuso · Ferie"],
      [D.name, false, "Non disponibile"],
    ]);
    expect(items[2]!.subtitle).toBe("Chiuso · Ferie");
    const scope = await agentScope(p.id);
    expect(scope.recap!.structureIds).toEqual([C.id, A.id]);
    expect(scope.recap!.offered).toEqual([B.id, C.id, D.id, A.id]);
    expect(fake.outputs[2]).toContain("confirm_shown");
    expect(fake.outputs[2]).toContain("Chiuso · Ferie");
    expect(fake.outputs[2]).toContain("Non disponibile");
    // una «sì» scritta avvia solo quelle con posto
    fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    await pwaSay(p.id, "sì");
    expect(await searchRanks(p.id)).toEqual([C.id, A.id]);
  });

  it("pwa: tutte non disponibili: la stessa scheda con tutte le voci senza spunta, esito all_unavailable, nessuna ricerca parte", async () => {
    const { A, B, C, D, p } = await setup();
    await closeAt(A);
    await closeAt(B, "Ferie");
    await occupyAt(C);
    await occupyAt(D);
    const fake = fakeOpenAI(plainScript());
    const r = await pwaSay(p.id, "domani alle 21");
    const confirm = widget(r, "search_confirm")!;
    expect(confirm.items!.map((i) => [i.title, i.checked, i.status])).toEqual([
      [B.name, false, "Chiuso · Ferie"],
      [C.name, false, "Non disponibile"],
      [D.name, false, "Non disponibile"],
      [A.name, false, "Chiuso"],
    ]);
    expect(fake.outputs[2]).toContain("all_unavailable");
    expect((await agentScope(p.id)).recap!.structureIds).toEqual([]);
    const r2 = await pwaClick(p.id, confirm.action.id, { structureIds: [A.id] });
    expect(await getActiveSearch(p.id)).toBeUndefined();
    void r2;
  });

  it("testo: prima le strutture con posto (tag per posizione fra queste), poi «• Nome (stato)» senza avvisi; la «sì» avvia solo quelle con posto", async () => {
    const { A, B, C, D, p } = await setup();
    await closeAt(B, "Ferie");
    await occupyAt(C);
    const fake = fakeOpenAI(plainScript());
    const reply = { text: await sayText(p.id, "domani alle 21") };
    const lines = reply.text.split(String.fromCharCode(10));
    const at = (name: string) => lines.findIndex((l) => l.startsWith(`• ${name}`));
    expect(lines[at(D.name)]).toContain("Prima preferenza effettiva");
    expect(lines[at(A.name)]).toContain("Alternativa");
    expect(lines[at(B.name)]).toBe(`• ${B.name} (Chiuso · Ferie)`);
    expect(lines[at(C.name)]).toBe(`• ${C.name} (Non disponibile)`);
    expect(at(D.name)).toBeLessThan(at(A.name));
    expect(at(A.name)).toBeLessThan(at(B.name));
    // due con posto: nessuna riga «Sono in ordine di preferenza.» (conta solo chi ha posto)
    expect(reply.text).not.toContain("Sono in ordine di preferenza.");
    expect(fake.outputs[2]).toContain("confirm_shown");
    expect((await agentScope(p.id)).recap!.structureIds).toEqual([D.id, A.id]);
    fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    await sayText(p.id, "sì");
    expect(await searchRanks(p.id)).toEqual([D.id, A.id]);
  });

  it("testo: tutte non disponibili: l'elenco con gli stati e la frase che chiede un altro giorno o un'altra ora, nessuna conferma", async () => {
    const { A, B, C, D, p } = await setup();
    for (const s of [A, B, C, D]) await closeAt(s);
    const fake = fakeOpenAI(plainScript());
    const reply = { text: await sayText(p.id, "domani alle 21") };
    expect(reply.text).toContain("Nessuna struttura è disponibile in questo orario. Dimmi un altro giorno o un'altra ora.");
    expect(reply.text).toContain(`• ${B.name} (Chiuso)`);
    expect(reply.text).not.toContain("Va bene?");
    expect(fake.outputs[2]).toContain("all_unavailable");
    expect(await getActiveSearch(p.id)).toBeUndefined();
  });

  it("testo, step (a): le alternative non disponibili non si propongono; la struttura nominata e' elencata con lo stato e non si cerca", async () => {
    const { A, B, C, D, p } = await setup();
    await closeAt(B, "Ferie");
    fakeOpenAI(draftNamed(A.name));
    const r1 = await say(p.id, "Antistadio domani alle 21");
    const picker = widget(r1, "structure_picker")!;
    expect(picker.items.map((i) => i.title)).toEqual([A.name, C.name, D.name]);
    // la nominata chiusa: resta in elenco con lo stato, non e' cercata
    await closeAt(A);
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, structures: [A.name], alternatives: "reset" } }] }),
      () => ({ calls: [{ name: "preview_search", args: {} }] }),
      () => ({ text: "" }),
    ]);
    const r2 = await say(p.id, "solo Antistadio, riproviamo");
    const picker2 = widget(r2, "structure_picker");
    expect(picker2).toBeDefined();
    expect(picker2!.items.map((i) => [i.title, i.status, i.checked])).toEqual([
      [A.name, "Chiuso", false],
      [C.name, undefined, true],
      [D.name, undefined, true],
    ]);
    const out = fake.outputs[2]!;
    expect(out).toContain("alternatives_offered");
    expect(out).toContain(JSON.stringify({ name: `⟦${A.name}⟧`, status: "⟦Chiuso⟧" }).replace(/"/g, '\\"'));
  });

  /* ───────── Named structure profiles in chat (Trello #100) ───────── */

  async function setupProfile() {
    const x = await setup();
    const [prof] = await db
      .insert(schema.playerStructureProfiles)
      .values({ userId: x.p.id, name: "Gruppo Giovedì", orderedStructureIds: [x.D.id, x.C.id], excludedStructureIds: [x.A.id, x.B.id] })
      .returning();
    return { ...x, prof: prof! };
  }
  const profileDraft = (profile: string, extra: Record<string, unknown> = {}): Step[] => [
    () => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, profile, ...extra } }] }),
    () => ({ calls: [{ name: "preview_search", args: {} }] }),
    () => ({ text: "Ok." }),
  ];
  const snapshotOf = async (userId: string) => (await getActiveSearch(userId))!.snapshot as { profile: { id: string; name: string } | null };

  it("profile: draft_search with the name in another case and spacing uses the profile order and exclusions; the snapshot carries the profile", async () => {
    const { C, D, p, prof } = await setupProfile();
    const fake = fakeOpenAI(profileDraft("  gruppo   GIOVEDI "));
    const r = await say(p.id, "organizza una partita per il gruppo giovedì");
    const confirm = widget(r, "search_confirm")!;
    expect(confirm.rows.map((x) => x.title)).toEqual([D.name, C.name]);
    expect(confirm.subtitle).toContain("Profilo: Gruppo Giovedì");
    expect(fake.outputs[2]).toContain("confirm_shown");
    expect((await agentScope(p.id)).draft).toMatchObject({ profileId: prof.id, profileName: "Gruppo Giovedì" });
    await click(p.id, confirm.action.id);
    expect(await searchRanks(p.id)).toEqual([D.id, C.id]);
    expect((await snapshotOf(p.id)).profile).toEqual({ id: prof.id, name: "Gruppo Giovedì" });
  });

  it("profile (pwa): the editable confirm lists the profile structures checked in its order and the excluded ones unchecked; a typed yes starts the profile", async () => {
    const { A, B, C, D, p, prof } = await setupProfile();
    fakeOpenAI(profileDraft("gruppo giovedì"));
    const r = await pwaSay(p.id, "per il gruppo giovedì");
    expect(itemsOf(r).map((i) => [i.title, i.checked])).toEqual([
      [D.name, true],
      [C.name, true],
      [A.name, false],
      [B.name, false],
    ]);
    fakeOpenAI([() => ({ calls: [{ name: "start_search", args: {} }] }), () => ({ text: "Sto verificando." })]);
    await pwaSay(p.id, "sì");
    expect(await searchRanks(p.id)).toEqual([D.id, C.id]);
    expect((await snapshotOf(p.id)).profile?.id).toBe(prof.id);
  });

  it("profile: no profile named keeps the personal preference (snapshot profile null)", async () => {
    const { A, B, C, D, p } = await setupProfile();
    fakeOpenAI(plainScript());
    const r = await say(p.id, "domani alle 21");
    expect(widget(r, "search_confirm")!.rows.map((x) => x.title)).toEqual([B.name, C.name, D.name, A.name]);
    expect(widget(r, "search_confirm")!.subtitle).not.toContain("Profilo");
    await click(p.id, widget(r, "search_confirm")!.action.id);
    expect((await snapshotOf(p.id)).profile).toBeNull();
  });

  it("profile: a unique prefix matches; an unknown name is a tool error listing the profile names and leaves the draft unchanged", async () => {
    const { p, prof } = await setupProfile();
    await db.insert(schema.playerStructureProfiles).values({ userId: p.id, name: "Colleghi", orderedStructureIds: [], excludedStructureIds: [] });
    fakeOpenAI(profileDraft("grup"));
    await say(p.id, "per il gruppo");
    expect((await agentScope(p.id)).draft).toMatchObject({ profileId: prof.id });

    const before = JSON.stringify((await agentScope(p.id)).draft);
    const fake = fakeOpenAI([() => ({ calls: [{ name: "draft_search", args: { time: "22:00", profile: "Domenica" } }] }), () => ({ text: "Quale profilo?" })]);
    await say(p.id, "per il gruppo domenica");
    expect(fake.outputs[1]).toContain("unknown_profile");
    expect(fake.outputs[1]).toContain("Colleghi");
    expect(fake.outputs[1]).toContain("Gruppo Giovedì");
    expect(JSON.stringify((await agentScope(p.id)).draft)).toBe(before);

    // empty string goes back to the personal preference
    fakeOpenAI([() => ({ calls: [{ name: "draft_search", args: { profile: "" } }] }), () => ({ text: "Ok." })]);
    await say(p.id, "anzi, le mie");
    expect((await agentScope(p.id)).draft).not.toHaveProperty("profileId");
  });

  it("profile: named structures win over the profile", async () => {
    const { A, B, p, prof } = await setupProfile();
    fakeOpenAI(profileDraft("Gruppo Giovedì", { structures: [B.name, A.name] }));
    const r = await pwaSay(p.id, "B e A per il gruppo");
    expect(itemsOf(r).slice(0, 2).map((i) => [i.title, i.checked])).toEqual([
      [B.name, true],
      [A.name, true],
    ]);
    await pwaClick(p.id, widget(r, "search_confirm")!.action.id);
    expect(await searchRanks(p.id)).toEqual([B.id, A.id]);
    expect((await snapshotOf(p.id)).profile?.id).toBe(prof.id);
  });

  it("profile: deleted between the preview and the start: nothing starts, the player is told, the draft goes back to the personal list", async () => {
    const { p, prof } = await setupProfile();
    fakeOpenAI(profileDraft("Gruppo Giovedì"));
    const r = await say(p.id, "per il gruppo");
    await db.delete(schema.playerStructureProfiles).where(eq(schema.playerStructureProfiles.id, prof.id));
    const r2 = await click(p.id, widget(r, "search_confirm")!.action.id);
    expect(assistant(r2).text).toContain("Questo profilo non esiste più");
    expect(await getActiveSearch(p.id)).toBeUndefined();
    expect((await agentScope(p.id)).draft).not.toHaveProperty("profileId");
  });

  it("profile: deleted before the preview: tool error, draft back to personal; the next preview works", async () => {
    const { B, p, prof } = await setupProfile();
    fakeOpenAI([() => ({ calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true, profile: "Gruppo Giovedì" } }] }), () => ({ text: "Ok." })]);
    await say(p.id, "per il gruppo");
    await db.delete(schema.playerStructureProfiles).where(eq(schema.playerStructureProfiles.id, prof.id));
    const fake = fakeOpenAI([() => ({ calls: [{ name: "preview_search", args: {} }] }), () => ({ calls: [{ name: "preview_search", args: {} }] }), () => ({ text: "Ok." })]);
    const r = await say(p.id, "vai");
    expect(fake.outputs[1]).toContain("unknown_profile");
    expect(widget(r, "search_confirm")!.rows[0]!.title).toBe(B.name);
  });

  it("profile: get_preferences lists the profile names; with `profile` it shows that profile's ranked structures", async () => {
    const { C, D, p } = await setupProfile();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "get_preferences", args: {} }] }),
      () => ({ calls: [{ name: "get_preferences", args: { profile: "gruppo giovedi" } }] }),
      () => ({ calls: [{ name: "get_preferences", args: { profile: "nope" } }] }),
      () => ({ text: "Ok." }),
    ]);
    await say(p.id, "che preferenze ho?");
    expect(fake.outputs[1]).toContain("Gruppo Giovedì");
    expect(fake.outputs[2]).toContain(D.name);
    expect(fake.outputs[2]).toContain(C.name);
    expect(fake.outputs[2]).toContain("rankedStructuresCount");
    expect(fake.outputs[3]).toContain("unknown_profile");
  });

  it("profile: the player block lists the profile names (absent without profiles) and the rule is in the prompt", async () => {
    const { p } = await setupProfile();
    const fake = fakeOpenAI([() => ({ text: "ciao" })]);
    await say(p.id, "ciao");
    expect(fake.instructions[0]).toContain('Profili strutture: "Gruppo Giovedì"');
    expect(fake.instructions[0]).toContain("non chiedere mai quale profilo usare");

    const { p: q } = await setup();
    const fake2 = fakeOpenAI([() => ({ text: "ciao" })]);
    await say(q.id, "ciao");
    expect(fake2.instructions[0]).not.toContain("Profili strutture:");
  });
});
