/** Avvisi attivi di struttura e di campo (Trello #63) nell'agente: testo dei canali, strumenti del giocatore e del gestore, prompt. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatAction, ChatWidget } from "@cecampo/shared";
import { World, bookingOfSearch, closeDb, db, delegate, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./helpers";
import { activeStructureNotices, addStructureNotice } from "../../src/domain";
import { setDomainConfig } from "../../src/domain/config";
import { handleTurn, type TurnResult } from "../../src/agent";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { relevantNotices, searchFieldsKey, type NoticeContext } from "../../src/agent/notices";
import { formatGestoreNotices } from "../../src/agent/prompt";
import { renderForText } from "../../src/agent/widgets";
import type { StructureNotice } from "../../src/domain/notes";

const S1 = "11111111-1111-4111-8111-111111111111";
const F1 = "22222222-2222-4222-8222-222222222222";
const F2 = "33333333-3333-4333-8333-333333333333";
let seq = 0;
const ctx = (m: Map<string, StructureNotice[]>, searchFields = new Map<string, string[]>()): NoticeContext => ({ byStructure: m, searchFields });
const notice = (text: string, fieldId: string | null = null, fieldName: string | null = null): StructureNotice => ({ id: `n${++seq}`, text, fieldId, fieldName, createdAt: new Date(2030, 0, seq).toISOString(), startsAt: null, endsAt: null });

describe("avvisi nel testo dei canali (renderForText)", () => {
  const card = (state: "available" | "unavailable", refs: Record<string, string>): Extract<ChatWidget, { type: "result_card" }> => ({ type: "result_card", state, title: "Antistadio", subtitle: "Campo 1", refs });

  it("scheda: righe subito dopo il «•», struttura prima e poi campo, solo i campi pertinenti, testo compattato", () => {
    const map = new Map([[S1, [notice("Campo 2 allagato", F2, "Campo 2"), notice("Luci   spente\ndopo le 21", F1, "Campo 1"), notice("Parcheggio chiuso")]]]);
    const r = renderForText("", [{ ...card("available", { structureId: S1, fieldId: F1 }), note: "Nota" }], {}, ctx(map));
    const lines = r.text.split("\n");
    expect(lines[0]).toBe("• Antistadio · Campo 1");
    expect(lines[1]).toBe("⚠️ Avviso: Parcheggio chiuso");
    expect(lines[2]).toBe("⚠️ Avviso (Campo 1): Luci spente dopo le 21");
    expect(lines[3]).toBe("Nota");
    expect(r.text).not.toContain("Campo 2 allagato");
  });

  it("scheda senza campo assegnato: tutti gli avvisi di campo della struttura; massimo 3 poi una riga di resto", () => {
    const map = new Map([[S1, [notice("uno"), notice("due", F1, "Campo 1"), notice("tre", F2, "Campo 2"), notice("quattro"), notice("cinque")]]]);
    const r = renderForText("", [card("available", { structureId: S1 })], {}, ctx(map));
    expect(r.text.match(/⚠️/g)).toHaveLength(4);
    expect(r.text).toContain("⚠️ Altri 2 avvisi: li trovi nell'app.");
    const one = renderForText("", [card("available", { structureId: S1 })], {}, ctx(new Map([[S1, [notice("a"), notice("b"), notice("c"), notice("d")]]])));
    expect(one.text).toContain("⚠️ Un altro avviso: lo trovi nell'app.");
  });

  it("niente avvisi su schede non disponibili, senza mappa o senza struttura", () => {
    const map = new Map([[S1, [notice("Parcheggio chiuso")]]]);
    expect(renderForText("", [card("unavailable", { structureId: S1 })], {}, ctx(map)).text).not.toContain("⚠️");
    expect(renderForText("", [card("available", { structureId: S1 })], {}).text).not.toContain("⚠️");
    expect(renderForText("", [card("available", { searchId: "x" })], {}, ctx(map)).text).not.toContain("⚠️");
  });

  it("elenco strutture (picker e conferma): righe dopo ogni «• …», massimo 2 per struttura", () => {
    const map = new Map([[S1, [notice("a"), notice("b"), notice("c")]]]);
    const items = [{ structureId: S1, title: "Antistadio", subtitle: "2 campi", checked: true }];
    const picker = renderForText("", [{ type: "structure_picker", title: "Alternative?", items, action: { id: "x", label: "Sì", variant: "primary", action: { type: "text", text: "sì" } } } as ChatWidget], {}, ctx(map));
    const pl = picker.text.split("\n");
    expect(pl[1]).toBe("• Antistadio (2 campi)");
    expect(pl[2]).toMatch(/^⚠️ Avviso: /);
    expect(pl[3]).toMatch(/^⚠️ Avviso: /);
    expect(pl[4]).toBe("⚠️ Un altro avviso: lo trovi nell'app.");
    // una sola struttura: niente etichetta «Prima» (D71)
    const confirm = renderForText(
      "",
      [{ type: "search_confirm", recapId: "r", title: "Prima di partire", subtitle: "s", rows: [], items, labels: { first: "Prima", other: "Alt", excluded: "Esclusa" }, hint: "h", checkbox: { label: "c", checked: true, editable: true }, statement: "Va bene?", action: { id: "y", label: "Avvia", variant: "primary", action: { type: "text", text: "sì" } } } as ChatWidget],
      {},
      ctx(map),
    );
    expect(confirm.text).toContain("• Antistadio (2 campi)\n⚠️ Avviso: ");
  });

  it("campi candidati: scheda di ricerca senza campo assegnato, elenco strutture con fieldIds e scheda di prenotazione usano la stessa regola", () => {
    const SEARCH = "44444444-4444-4444-8444-444444444444";
    const map = new Map([[S1, [notice("Parcheggio chiuso"), notice("Campo 1 chiuso", F1, "Campo 1"), notice("Campo 2 allagato", F2, "Campo 2")]]]);
    const withSearch = ctx(map, new Map([[searchFieldsKey(SEARCH, S1), [F1]]]));
    const r = renderForText("", [card("available", { searchId: SEARCH, structureId: S1 })], {}, withSearch);
    expect(r.text).toContain("Campo 1 chiuso");
    expect(r.text).not.toContain("Campo 2 allagato");

    const items = [{ structureId: S1, title: "Antistadio", checked: true, fieldIds: [F2] }];
    const picker = renderForText("", [{ type: "structure_picker", title: "Alternative?", items, action: { id: "x", label: "Sì", variant: "primary", action: { type: "text", text: "sì" } } } as ChatWidget], {}, ctx(map));
    expect(picker.text).toContain("Campo 2 allagato");
    expect(picker.text).not.toContain("Campo 1 chiuso");

    const booked = (endsAt: string) => ({ ...card("available", { bookingId: "55555555-5555-4555-8555-555555555555", structureId: S1, fieldId: F1 }), state: "booked" as const, endsAt });
    const upcoming = renderForText("", [booked(new Date(Date.now() + 3600_000).toISOString())], {}, ctx(map));
    expect(upcoming.text).toContain("Campo 1 chiuso");
    expect(upcoming.text).not.toContain("Campo 2 allagato");
    expect(renderForText("", [booked(new Date(Date.now() - 3600_000).toISOString())], {}, ctx(map)).text).not.toContain("⚠️");
  });

  it("scheda di prenotazione con campo assegnato: filtra per periodo (startsAt/endsAt della scheda) e lo stampa (Trello #145)", () => {
    const t = (h: number) => new Date(Date.UTC(2030, 0, 10, h)).toISOString();
    const fixed = { ...notice("docce guaste"), startsAt: t(14), endsAt: t(16) };
    const map = new Map([[S1, [fixed, notice("Parcheggio chiuso")]]]);
    const booked = (s: number, e: number) => ({ ...card("available", { structureId: S1, fieldId: F1, bookingId: "b1" }), startsAt: t(s), endsAt: t(e) });
    const inside = renderForText("", [booked(15, 17)], {}, ctx(map)).text;
    expect(inside).toMatch(/⚠️ Avviso \([^)]*·[^)]*\d{2}:\d{2}–\d{2}:\d{2}\): docce guaste/);
    const outside = renderForText("", [booked(17, 18)], {}, ctx(map)).text;
    expect(outside).not.toContain("docce guaste");
    expect(outside).toContain("⚠️ Avviso: Parcheggio chiuso");
  });

  it("relevantNotices con orario: un avviso con periodo conta solo se si sovrappone; senza periodo o orario ignoto, sempre (Trello #145)", () => {
    const t = (h: number) => new Date(Date.UTC(2030, 0, 10, h)).toISOString();
    const fixed = { ...notice("docce guaste"), startsAt: t(14), endsAt: t(16) };
    const plain = notice("parcheggio chiuso");
    const at = (a: number, b: number) => ({ startAt: t(a), endAt: t(b) });
    expect(relevantNotices([fixed, plain], null, at(15, 17)).map((n) => n.text).sort()).toEqual(["docce guaste", "parcheggio chiuso"]);
    expect(relevantNotices([fixed, plain], null, at(12, 14)).map((n) => n.text)).toEqual(["parcheggio chiuso"]);
    expect(relevantNotices([fixed, plain], null, at(16, 18)).map((n) => n.text)).toEqual(["parcheggio chiuso"]);
    expect(relevantNotices([fixed, plain], null, null)).toHaveLength(2);
    expect(relevantNotices([fixed, plain], null)).toHaveLength(2);
  });

  it("relevantNotices: struttura sempre, campo solo se pertinente, più recenti prima", () => {
    const a = notice("vecchio");
    const b = notice("nuovo");
    const c = notice("c1", F1, "Campo 1");
    const d = notice("c2", F2, "Campo 2");
    expect(relevantNotices([a, b, c, d], [F1]).map((n) => n.text)).toEqual(["nuovo", "vecchio", "c1"]);
    expect(relevantNotices([a, c, d], null).map((n) => n.text)).toEqual(["vecchio", "c2", "c1"]);
    expect(relevantNotices([a, c, d], []).map((n) => n.text)).toEqual(["vecchio"]);
  });
});

describe("prompt del gestore: elenco degli avvisi", () => {
  const row = (text: string, fieldName: string | null) => ({ id: `id-${text}`, text, structureId: S1, structureName: "Antistadio", fieldId: null, fieldName, createdAt: "" });
  it("testo, destinazione e id usabile dagli strumenti; nessun avviso = riga che lo dice", () => {
    expect(formatGestoreNotices([], false, "tutta la struttura")[0]).toContain("Nessun avviso attivo");
    const out = formatGestoreNotices([row("Parcheggio chiuso", null), row("Luci spente", "Campo 2")], true, "tutta la struttura");
    expect(out[0]).toContain("2");
    expect(out[1]).toBe("- notice_id=id-Parcheggio chiuso · Antistadio · tutta la struttura · «Parcheggio chiuso»");
    expect(out[2]).toBe("- notice_id=id-Luci spente · Antistadio · Campo 2 · «Luci spente»");
  });
});

type Step = (params: { input: unknown; instructions?: string }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };
function fakeOpenAI(script: Step[]) {
  const modelInputs: unknown[] = [];
  const instructions: string[] = [];
  let n = 0;
  setOpenAIClient({
    conversations: { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }), items: { create: async () => ({ data: [], first_id: `item_${++n}` }) } },
    responses: {
      create: async (params: { input: unknown; instructions?: string }) => {
        modelInputs.push(params.input);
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
  return { modelInputs, instructions };
}
const toolOutput = (f: { modelInputs: unknown[] }, i = 1) => JSON.parse((f.modelInputs[i] as Array<{ output: string }>)[0]!.output) as Record<string, unknown>;
const actionsOf = (w: ChatWidget): ChatAction[] => (w.type === "actions" ? w.actions : w.type === "result_card" ? (w.actions ?? []) : []);
const find = (r: TurnResult, label: string) => {
  const a = r.messages.flatMap((m) => m.widgets.flatMap(actionsOf)).find((x) => x.label === label);
  if (!a) throw new Error(`action "${label}" not found`);
  return a;
};
const infoTexts = (r: TurnResult) => r.messages.flatMap((m) => m.widgets).filter((w): w is Extract<ChatWidget, { type: "info" }> => w.type === "info").map((w) => w.text);

describe.skipIf(!hasDb)("avvisi attivi: strumenti dell'agente", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => resetConfig());
  afterAll(async () => {
    setOpenAIClient(null);
    await w.cleanup();
    await closeDb();
  });

  const say = (userId: string, text: string, role: "player" | "gestore", channel: "pwa" | "telegram" | "whatsapp" = "pwa", key = userId) =>
    handleTurn({ userId, role, channel, externalKey: key, input: { text } });
  const gestoreActor = (id: string) => ({ userId: id, role: "gestore" as const, channel: "pwa" as const });
  const noticeRows = (structureId: string) => db.select().from(schema.notices).where(eq(schema.notices.structureId, structureId));

  it("get_active_search: ogni opzione porta gli avvisi pertinenti (struttura e campi candidati), con il nome del campo", async () => {
    const s = await w.structure();
    const f1 = await w.field(s.id, { name: `Campo A ${w.tag}` });
    const start = slot(6, 20);
    const p = await w.player({ order: [s.id], auto: false });
    await search(p.id, start);
    await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: gestoreActor(s.gestoreId) });
    await addStructureNotice({ structureId: s.id, fieldId: f1.id, text: "Luci spente", actor: gestoreActor(s.gestoreId) });
    const fake = fakeOpenAI([() => ({ calls: [{ name: "get_active_search", args: {} }] }), () => ({ text: "ok" })]);
    await say(p.id, "a che punto è la ricerca?", "player");
    const out = toolOutput(fake) as { options: Array<{ structure_id: string; notices: Array<{ text: string; field: string | null }> }> };
    const opt = out.options.find((o) => o.structure_id === s.id)!;
    expect(opt.notices).toEqual([
      { text: "⟦Parcheggio chiuso⟧", field: null, period: null },
      { text: "⟦Luci spente⟧", field: `⟦${f1.name}⟧`, period: null },
    ]);
  });

  it("booking_details (giocatore): notes della prenotazione e avvisi di struttura/campo del suo campo; niente se la prenotazione è finita", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const other = await w.field(s.id);
    const start = slot(7, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [s.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    const g = gestoreActor(s.gestoreId);
    await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: g });
    await addStructureNotice({ structureId: s.id, fieldId: f.id, text: "Docce fredde", actor: g });
    await addStructureNotice({ structureId: s.id, fieldId: other.id, text: "Altro campo allagato", actor: g });
    await db.insert(schema.notices).values({ structureId: s.id, bookingId: b.id, text: "Spogliatoi chiusi", createdByUserId: s.gestoreId });
    const fake = fakeOpenAI([() => ({ calls: [{ name: "booking_details", args: { booking: b.code } }] }), () => ({ text: "ok" })]);
    await say(p.id, "dettagli", "player");
    const out = toolOutput(fake) as { notes: Array<{ text: string }>; structure_notices: Array<{ text: string; field: string | null }> };
    expect(out.notes.map((n) => n.text)).toEqual(["⟦Spogliatoi chiusi⟧"]);
    expect(out.structure_notices).toEqual([
      { text: "⟦Parcheggio chiuso⟧", field: null, period: null },
      { text: "⟦Docce fredde⟧", field: `⟦${f.name}⟧`, period: null },
    ]);

    await db.update(schema.bookings).set({ startAt: new Date(Date.now() - 4 * 3600_000), endAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(schema.bookings.id, b.id));
    const fake2 = fakeOpenAI([() => ({ calls: [{ name: "booking_details", args: { booking: b.code } }] }), () => ({ text: "ok" })]);
    await say(p.id, "dettagli ancora", "player");
    expect(toolOutput(fake2).structure_notices).toEqual([]);
  });

  it("add_structure_notice: proposta con «Pubblica avviso» e frase dei giorni, nulla scritto prima; «1» pubblica; un secondo «1» non duplica", async () => {
    setDomainConfig({ noticeAlertDays: 3 });
    const s = await w.structure();
    const f = await w.field(s.id, { name: `Campo 2 ${w.tag}` });
    const key = `wa-${s.gestoreId}`;
    fakeOpenAI([() => ({ calls: [{ name: "add_structure_notice", args: { text: "3 luci su 4 spente", field: f.name } }] }), () => ({ text: "Lo pubblico?" })]);
    const r1 = await say(s.gestoreId, "il campo 2 ha le luci spente", "gestore", "whatsapp", key);
    const publish = find(r1, "Pubblica avviso");
    expect(infoTexts(r1)).toEqual([`Avviso da pubblicare su ${f.name}: «3 luci su 4 spente» Lo ricevono anche i giocatori con una partita nei prossimi 3 giorni.`]);
    expect(await noticeRows(s.id)).toHaveLength(0);
    expect(publish.label).toBe("Pubblica avviso");

    fakeOpenAI([() => ({ text: "ok" })]);
    const r2 = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(r2.plainText).toContain("Avviso pubblicato. Resta visibile finché non lo rimuovi.");
    const rows = await noticeRows(s.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ text: "3 luci su 4 spente", fieldId: f.id, bookingId: null });

    fakeOpenAI([() => ({ text: "ok" })]);
    await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(await noticeRows(s.id)).toHaveLength(1);
  });

  it("add_structure_notice: tutta la struttura, frasi dei giorni (1 e 0), campo inesistente e testo troppo corto", async () => {
    const s = await w.structure();
    await w.field(s.id);
    setDomainConfig({ noticeAlertDays: 1 });
    fakeOpenAI([() => ({ calls: [{ name: "add_structure_notice", args: { text: "Parcheggio chiuso" } }] }), () => ({ text: "ok" })]);
    expect(infoTexts(await say(s.gestoreId, "parcheggio chiuso", "gestore"))).toEqual(["Avviso da pubblicare su tutta la struttura: «Parcheggio chiuso» Lo ricevono anche i giocatori con una partita nelle prossime 24 ore."]);
    setDomainConfig({ noticeAlertDays: 0 });
    fakeOpenAI([() => ({ calls: [{ name: "add_structure_notice", args: { text: "Parcheggio chiuso" } }] }), () => ({ text: "ok" })]);
    expect(infoTexts(await say(s.gestoreId, "ancora", "gestore"))).toContain("Avviso da pubblicare su tutta la struttura: «Parcheggio chiuso»");
    const fake = fakeOpenAI([() => ({ calls: [{ name: "add_structure_notice", args: { text: "Parcheggio chiuso", field: "Campo che non c'è" } }, { name: "add_structure_notice", args: { text: "ok" } }] }), () => ({ text: "ok" })]);
    await say(s.gestoreId, "su quel campo", "gestore");
    const outs = (fake.modelInputs[1] as Array<{ output: string }>).map((o) => JSON.parse(o.output) as { status: string });
    expect(outs.map((o) => o.status)).toEqual(["field_not_found", "text_required"]);
    expect(await noticeRows(s.id)).toHaveLength(0);
  });

  it("remove_structure_notice: nessun avviso, ambiguo (righe), singolo (proposta «Rimuovi avviso» e conferma)", async () => {
    const s = await w.structure();
    const f = await w.field(s.id, { name: `Campo 3 ${w.tag}` });
    const g = gestoreActor(s.gestoreId);
    fakeOpenAI([() => ({ calls: [{ name: "remove_structure_notice", args: {} }] }), () => ({ text: "ok" })]);
    expect(infoTexts(await say(s.gestoreId, "togli l'avviso", "gestore"))).toEqual(["Non ci sono avvisi attivi."]);

    const a = await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: g });
    const b = await addStructureNotice({ structureId: s.id, fieldId: f.id, text: "Luci spente", actor: g });
    fakeOpenAI([() => ({ calls: [{ name: "remove_structure_notice", args: {} }] }), () => ({ text: "ok" })]);
    const amb = await say(s.gestoreId, "togli l'avviso", "gestore");
    const rows = amb.messages.flatMap((m) => m.widgets).find((x) => x.type === "rows") as Extract<ChatWidget, { type: "rows" }>;
    expect(rows.title).toBe("Quale avviso vuoi rimuovere?");
    expect(rows.rows).toEqual([
      { title: "tutta la struttura", subtitle: "Parcheggio chiuso" },
      { title: f.name, subtitle: "Luci spente" },
    ]);
    expect((await activeStructureNotices([s.id])).get(s.id)).toHaveLength(2);

    const key = `wa-rm-${s.gestoreId}`;
    fakeOpenAI([() => ({ calls: [{ name: "remove_structure_notice", args: { notice_id: b.noticeId } }] }), () => ({ text: "Lo rimuovo?" })]);
    const r1 = await say(s.gestoreId, "togli quello delle luci", "gestore", "whatsapp", key);
    find(r1, "Rimuovi avviso");
    expect(infoTexts(r1)).toEqual([`Avviso da rimuovere da ${f.name}: «Luci spente»`]);
    expect((await activeStructureNotices([s.id])).get(s.id)).toHaveLength(2);
    fakeOpenAI([() => ({ text: "ok" })]);
    const r2 = await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect(r2.plainText).toContain("Avviso rimosso.");
    expect((await activeStructureNotices([s.id])).get(s.id)!.map((n) => n.id)).toEqual([a.noticeId]);
    // un secondo «1» non fa altro
    fakeOpenAI([() => ({ text: "ok" })]);
    await say(s.gestoreId, "sì", "gestore", "whatsapp", key);
    expect((await activeStructureNotices([s.id])).get(s.id)).toHaveLength(1);
  });

  it("remove_structure_notice: un notice_id sconosciuto non cade sull'unico avviso ma chiede quale", async () => {
    const s = await w.structure();
    const a = await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: gestoreActor(s.gestoreId) });
    const fake = fakeOpenAI([() => ({ calls: [{ name: "remove_structure_notice", args: { notice_id: "00000000-0000-4000-8000-000000000000" } }] }), () => ({ text: "ok" })]);
    const r = await say(s.gestoreId, "togli l'avviso", "gestore");
    const out = toolOutput(fake) as { status: string; candidates: Array<{ notice_id: string }> };
    expect(out.status).toBe("which_notice");
    expect(out.candidates.map((c) => c.notice_id)).toEqual([a.noticeId]);
    expect(r.messages.flatMap((m) => m.widgets).some((x) => x.type === "rows")).toBe(true);
    expect((await activeStructureNotices([s.id])).get(s.id)).toHaveLength(1);
  });

  it("testo dei canali: la scheda del giocatore su WhatsApp porta gli avvisi letti al momento", async () => {
    const s = await w.structure();
    await w.field(s.id);
    const start = slot(8, 20);
    const p = await w.player({ order: [s.id], auto: false });
    await search(p.id, start);
    await addStructureNotice({ structureId: s.id, fieldId: null, text: "Parcheggio chiuso", actor: gestoreActor(s.gestoreId) });
    fakeOpenAI([() => ({ calls: [{ name: "get_active_search", args: {} }] }), () => ({ text: "ecco" })]);
    const r = await say(p.id, "stato?", "player", "whatsapp", `wa-${p.id}`);
    expect(r.plainText).toContain("⚠️ Avviso: Parcheggio chiuso");
    // nell'app il testo non li porta: li legge dal vivo
    fakeOpenAI([() => ({ calls: [{ name: "get_active_search", args: {} }] }), () => ({ text: "ecco" })]);
    const pwa = await say(p.id, "stato?", "player");
    expect(pwa.plainText).not.toContain("⚠️");
  });

  it("prompt: il gestore vede i suoi avvisi attivi con l'id; il giocatore ha la regola di citarli", async () => {
    const s = await w.structure();
    const f = await w.field(s.id, { name: `Campo 9 ${w.tag}` });
    const n = await addStructureNotice({ structureId: s.id, fieldId: f.id, text: "3 luci su 4 spente", actor: gestoreActor(s.gestoreId) });
    const fake = fakeOpenAI([() => ({ text: "ok" })]);
    await say(s.gestoreId, "ciao", "gestore");
    expect(fake.instructions[0]).toContain(`notice_id=${n.noticeId} · ${f.name} · «3 luci su 4 spente»`);
    expect(fake.instructions[0]).toContain("add_structure_notice");

    const p = await w.player({ order: [s.id], auto: false });
    const fakeP = fakeOpenAI([() => ({ text: "ok" })]);
    await say(p.id, "ciao", "player");
    expect(fakeP.instructions[0]).toContain("ha avvisi attivi");
  });
});
