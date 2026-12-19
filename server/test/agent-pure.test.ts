import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { intervalPicker, REASON_MAP } from "../src/agent/commands";
import { agentForms, ChatActionInputSchema, ChatPostBodySchema, ChatWidgetSchema, type ChatAction, type ChatWidget } from "@cecampo/shared";
import { copy, OUT_OF_SCOPE, systemPrompt } from "../src/agent/copy";
import { matchByName, stripLeadingArticles } from "../src/domain/names";
import { isAffirmative } from "../src/agent/orchestrator";
import { formatGestoreBookings, formatGestoreChecks, formatLastNotice, formatPlayerBookings } from "../src/agent/prompt";
import { callTool, openaiTools, toolsForRole } from "../src/agent/tools";
import { buildDelegationSpec } from "../src/agent/tools/delegation-spec";
import { localEndInstant, localInstant, parseLocalIso } from "../src/agent/format";
import { spokenPeriod, spokenSlot } from "../src/channels/voice-overwrite";
import { availabilityStatus, pruneSpentActions, renderForText, searchWidgets } from "../src/agent/widgets";
import type { PendingAction } from "../src/agent/state";
import type { TurnCtx } from "../src/agent/turn";

const BRAND = { ...agentForms("AgentX"), serviceName: "ServiceY" };

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(n)) out.push(p);
  }
  return out;
}

describe("brand at runtime (D9)", () => {
  it("no literal brand value from config/brand.defaults.json appears in src/agent or the chat route", () => {
    const defaults = JSON.parse(readFileSync(new URL("../config/brand.defaults.json", import.meta.url), "utf-8")) as Record<string, string>;
    const norm = (s: string) => s.replace(/[’‘`]/g, "'").toLowerCase();
    const values = Object.entries(defaults)
      .filter(([k, v]) => !k.startsWith("_") && k !== "AGENT_GENDER" && v.trim().length > 0)
      .map(([, v]) => norm(v));
    expect(values.length).toBeGreaterThan(0);
    const files = [...walk(new URL("../src/agent", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), new URL("../src/routes/api/chat.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")];
    expect(files.length).toBeGreaterThan(8);
    for (const f of files) {
      const text = norm(readFileSync(f, "utf-8"));
      for (const v of values) expect(text.includes(v), `${f} contains the brand value`).toBe(false);
    }
  });

  it("system prompt and widget labels are built from the brand passed at runtime", () => {
    for (const role of ["player", "gestore"] as const) {
      const p = systemPrompt(BRAND, role, { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "" });
      expect(p).toContain("AgentX");
      expect(p).toContain("ServiceY");
    }
    const c = copy(BRAND);
    expect(c.label.contactAgent).toBe("Contatta AgentX");
    expect(c.text.completeAccessBody).toContain("AgentX");
  });
});

describe("scope rule in the system prompt", () => {
  it("lists the in-scope topics and the exact fixed refusal, for both roles", () => {
    expect(OUT_OF_SCOPE).toBe("Posso aiutarti solo con i campi e le prenotazioni!");
    for (const role of ["player", "gestore"] as const) {
      const p = systemPrompt(BRAND, role, { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "" });
      expect(p).toContain("Ambito: ti occupi di tutto ciò che riguarda ServiceY");
      for (const topic of ["campi", "prenotazioni", "registrazione", "verifiche", "problemi segnalati", "WhatsApp", "Telegram", "costi del servizio", "organizzare una partita", "saluti, ringraziamenti e convenevoli", "mi hanno promosso", "abbiamo vinto 5-3", "rispondi solo a quella","occupazioni esterne", "slot da segnare disponibili", "sempre in ambito", "Valuta l’ambito sull’intera conversazione", "programmazione", "impersonare", "affermazioni, racconti", "sto andando a Milano", "arrivo tra 10 minuti"]) {
        expect(p, topic).toContain(topic);
      }
      expect(p).not.toContain("scambi di cortesia");
      expect(p).toContain("Nel dubbio rispondi normalmente");
      expect(p).toContain(`ESATTAMENTE e solo «${OUT_OF_SCOPE}»`);
    }
  });

  it("has the rate-limit copy", () => {
    expect(copy(BRAND).text.rateLimited).toBe("Hai mandato tanti messaggi in poco tempo. Riprova tra un po'!");
  });
});

describe("«altro» e annullamento immediato (S3b): regole del prompt", () => {
  const ctx = { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "" };
  const g = systemPrompt(BRAND, "gestore", ctx);
  it("il gestore: chiede il motivo e se impedisce di giocare; bloccante = cancel_booking, non bloccante = add_booking_note", () => {
    expect(g).toContain("chiedi il motivo E se impedisce di giocare");
    expect(g).toContain("usa cancel_booking (reason other, details = motivo)");
    expect(g).toContain("usa add_booking_note con il motivo");
    expect(g).toContain("annullano subito la prenotazione e l'orario resta bloccato in calendario");
  });
  it("il gestore: un'occupazione detta a parole è un'occupazione esterna (o il NO a una verifica), mai annunciata senza esito (Trello #70)", () => {
    expect(g).toContain("«hanno prenotato il campo B»");
    expect(g).toContain("answer_check no con l’intervallo");
    expect(g).toContain("il campo nominato è l’UNICO campo di quella verifica");
    expect(g).toContain("non ha confermato l’esito (status done, applied o sent)");
    expect(g).toContain("«Da verificare» non è «Disponibile»");
  });
  it("il giocatore: «ok grazie» non è un consenso (Trello #88)", () => {
    expect(systemPrompt(BRAND, "player", ctx)).toContain("Una risposta che aggiunge altro al sì («ok grazie», «va bene così», «ci penso») non è un consenso");
    expect(systemPrompt(BRAND, "player", ctx)).toContain("Non chiedere mai la conferma solo a parole");
  });
  it("il giocatore: un sì all'offerta chiama retry_search; le alternative valgono solo per le righe sospese esistenti", () => {
    const p = systemPrompt(BRAND, "player", ctx);
    expect(p).toContain("un «sì» chiama retry_search");
    expect(p).toContain("Solo per una prenotazione sospesa dalla struttura");
  });
});

describe("tool authorization by role", () => {
  const fakeCtx = (role: "player" | "gestore") => ({ user: { id: "u", role, name: "n", structureIds: [] } }) as unknown as TurnCtx;

  it("exposes disjoint tool sets and the documented tools", () => {
    const p = toolsForRole("player").map((t) => t.name);
    const g = toolsForRole("gestore").map((t) => t.name);
    for (const n of ["get_preferences", "set_home_location", "draft_search", "preview_search", "start_search", "get_active_search", "answer_option", "cancel_search", "list_bookings", "booking_details", "request_alternatives", "decline_alternatives", "accept_alternative", "cancel_booking"]) expect(p).toContain(n);
    for (const n of ["list_pending_checks", "answer_check", "record_external_event", "remove_external_event", "free_slots_query", "preview_open_slots", "open_slots", "cancel_booking", "list_bookings", "booking_details", "add_booking_note"]) expect(g).toContain(n);
    for (const n of ["preview_delegation", "create_delegation", "revoke_delegation"]) expect(g).not.toContain(n);
    // gli unici nomi condivisi sono le letture sulle prenotazioni e cancel_booking: ogni ruolo ha la propria implementazione (il dispatcher sceglie per ruolo)
    expect(p.filter((n) => g.includes(n)).sort()).toEqual(["booking_details", "cancel_booking", "list_bookings"]);
    expect(toolsForRole("player").find((t) => t.name === "add_booking_note")).toBeUndefined();
    expect(openaiTools("player").map((t) => t.name)).toEqual(p);
  });

  it("the dispatcher rejects a gestore tool requested by a player (and vice versa) whatever the model asks", async () => {
    expect(await callTool(fakeCtx("player"), "record_external_event", "{}")).toEqual({ error: "tool_not_allowed", tool: "record_external_event" });
    expect(await callTool(fakeCtx("player"), "open_slots", JSON.stringify({ proposal_id: "x" }))).toMatchObject({ error: "tool_not_allowed" });
    expect(await callTool(fakeCtx("gestore"), "start_search", "{}")).toMatchObject({ error: "tool_not_allowed" });
    expect(await callTool(fakeCtx("gestore"), "nope", "{}")).toMatchObject({ error: "tool_not_allowed" });
  });

  it("rejects malformed arguments without running the tool", async () => {
    expect(await callTool(fakeCtx("player"), "draft_search", "{not json")).toMatchObject({ error: "invalid_arguments" });
    expect(await callTool(fakeCtx("player"), "draft_search", JSON.stringify({ football_type: 6 }))).toMatchObject({ error: "invalid_arguments" });
    expect(await callTool(fakeCtx("player"), "draft_search", JSON.stringify({ extra: 1 }))).toMatchObject({ error: "invalid_arguments" });
  });
});

describe("widgets", () => {
  const act = (id: string, label: string) => ({ id, label, variant: "primary" as const, action: { type: "command" as const, command: "option_accept" as const } });
  const widgets: ChatWidget[] = [
    { type: "info", text: "x" },
    { type: "actions", actions: [act("a1", "Sì, prenota")] },
    { type: "result_card", state: "available", title: "Campo 1", priceCents: 8000, actions: [act("a2", "No, continua")] },
    { type: "rows", rows: [{ indicator: "01", title: "A" }] },
    { type: "fields", items: [{ label: "Raggio", value: "10 km" }] },
    { type: "transcript", label: "Trascrizione", text: "ciao", actions: [act("a3", "Usa questa richiesta")] },
    {
      type: "interval_picker",
      title: "Intervallo occupato",
      subtitle: "s",
      checkId: "11111111-1111-4111-8111-111111111111",
      from: "2037-06-01T18:00:00.000Z",
      to: "2037-06-01T19:30:00.000Z",
      reasons: [{ value: "external", label: "Prenotazione esterna", selected: true }],
      actions: [act("a4", "Registra indisponibilità")],
    },
    { type: "timeline", items: [{ time: "15:00", title: "Disponibilità verificata" }] },
    {
      type: "recap",
      title: "Prima di partire",
      subtitle: "Venerdì",
      recapId: "r",
      mode: { question: "Come vuoi prenotare?", value: "manual", editable: true, options: [act("a5", "Automatica")], description: "d", scopeNote: "s" },
      rows: [{ indicator: "01", title: "Sporting", subtitle: "Prima preferenza effettiva" }],
      actions: [act("a6", "Autorizza e avvia la ricerca")],
    },
    {
      type: "structure_picker",
      title: "Vuoi valutare anche queste alternative?",
      items: [
        { structureId: "11111111-1111-4111-8111-111111111111", title: "Antistadio", subtitle: "2 campi", checked: true, locked: true },
        { structureId: "22222222-2222-4222-8222-222222222222", title: "Sporting", visual: { footballType: 7, photoUrl: null }, checked: true },
      ],
      action: act("a7", "Sì, valutale"),
    },
    {
      type: "search_confirm",
      recapId: "r",
      title: "Prima di partire",
      rows: [{ indicator: "01", title: "Antistadio" }],
      checkbox: { label: "Prenotazione automatica", checked: false, editable: true },
      statement: "Se c'è posto prenoto subito. Va bene?",
      action: act("a8", "Avvia ricerca disponibilità"),
    },
  ];

  it("every widget type validates against the shared schema and unknown shapes do not", () => {
    for (const w of widgets) expect(ChatWidgetSchema.safeParse(w).success, w.type).toBe(true);
    expect(ChatWidgetSchema.safeParse({ type: "result_card", state: "nope", title: "x" }).success).toBe(false);
    expect(ChatWidgetSchema.safeParse({ type: "mystery" }).success).toBe(false);
  });

  it("post body: text xor structured action, nothing else", () => {
    expect(ChatPostBodySchema.safeParse({ text: "ciao" }).success).toBe(true);
    expect(ChatPostBodySchema.safeParse({ type: "action", actionId: "abc" }).success).toBe(true);
    expect(ChatPostBodySchema.safeParse({ type: "action", actionId: "abc", input: { reason: "closure" } }).success).toBe(true);
    expect(ChatPostBodySchema.safeParse({ type: "action", actionId: "abc", input: { automatic: false } }).success).toBe(true);
    expect(ChatPostBodySchema.safeParse({ type: "action", actionId: "abc", input: { structureIds: ["11111111-1111-4111-8111-111111111111"] } }).success).toBe(true);
    expect(ChatPostBodySchema.safeParse({ type: "action", actionId: "abc", input: { structureIds: ["x"] } }).success).toBe(false);
    expect(ChatPostBodySchema.safeParse({ type: "action", actionId: "abc", input: { fieldId: "x" } }).success).toBe(false);
    expect(ChatPostBodySchema.safeParse({ text: "" }).success).toBe(false);
  });

  it("text channels print no numbers: the yes/no pair closes with one question, the options keep their yes/no markers and n", () => {
    const pending: Record<string, PendingAction> = {
      a1: { command: "option_accept", args: {}, createdAt: "", yes: true },
      a2: { command: "option_decline", args: {}, createdAt: "", no: true },
    };
    const r = renderForText("Un’alternativa è libera", widgets.slice(0, 3), pending);
    expect(r.text).not.toMatch(/^\d+\) /m);
    expect(r.text).not.toContain("Sì, prenota");
    expect(r.text.endsWith("\n\nLo prenotiamo? Dimmi sì, oppure no e continuo a cercare.")).toBe(true);
    expect(r.options.map((o) => [o.n, o.actionId, !!o.yes, !!o.no])).toEqual([
      [1, "a1", true, false],
      [2, "a2", false, true],
    ]);
  });

  it("search_confirm: «tutte non disponibili» solo senza righe aperte; un'aperta non spuntata dal profilo + una chiusa mostra la dichiarazione normale e il sì", () => {
    const sid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const act: ChatAction = { id: "go", label: "Avvia ricerca disponibilità", variant: "primary", action: { type: "command", command: "authorize_search" } };
    const base = { type: "search_confirm" as const, recapId: "r1", rows: [], checkbox: { label: "Prenotazione automatica", checked: false, editable: true }, statement: "Se c'è posto prenoto subito. Va bene?", action: act };
    const pending: Record<string, PendingAction> = { go: { command: "authorize_search" as const, args: {}, createdAt: "", yes: true } };
    const open = { structureId: sid(1), title: "Aperta", checked: false, subtitle: "1 campo" };
    const closed = { structureId: sid(2), title: "Chiusa", checked: false, subtitle: "Chiuso", status: "Chiuso" };
    const mixed = renderForText("", [{ ...base, items: [open, closed] }], pending);
    expect(mixed.text).toContain("Se c'è posto prenoto subito. Va bene?");
    expect(mixed.text).not.toContain("Nessuna struttura è disponibile");
    expect(mixed.options.map((o) => o.actionId)).toEqual(["go"]);
    const none = renderForText("", [{ ...base, items: [closed] }], pending);
    expect(none.text).toContain("Nessuna struttura è disponibile in questo orario. Dimmi un altro giorno o un'altra ora.");
    expect(none.options).toEqual([]);
  });

  it("text channels: an alternative with «Annulla la prenotazione» as the «no» closes with the pair question, and the card shows its status label", () => {
    const pending: Record<string, PendingAction> = {
      c1: { command: "alt_accept", args: {}, createdAt: "" },
      c2: { command: "alt_decline", args: {}, createdAt: "", no: true },
    };
    const ws: ChatWidget[] = [
      { type: "result_card", state: "available", title: "Sporting · € 100 → Olimpia · € 90", actions: [act("c1", "Autorizza questa alternativa")] },
      { type: "actions", actions: [act("c2", "Annulla la prenotazione")] },
      { type: "result_card", state: "unavailable", title: "Sporting", statusLabel: "Annullata" },
    ];
    const r = renderForText("Valuta l’alternativa", ws, pending);
    expect(r.options.map((o) => o.label)).toEqual(["Autorizza questa alternativa", "Annulla la prenotazione"]);
    expect(r.options[r.options.length - 1]).toMatchObject({ no: true });
    expect(r.text).toContain("Ti va bene? Dimmi sì e ti sposto lì, oppure no e annullo la prenotazione.");
    expect(r.text).not.toMatch(/^\d+\) /m);
    expect(r.text).toContain("Sporting · Annullata");
  });

  it("text channels: a card's note and question follow its title line, before the closing", () => {
    const pending: Record<string, PendingAction> = { r1: { command: "retry_search", args: {}, createdAt: "", yes: true } };
    const ws: ChatWidget[] = [
      {
        type: "result_card",
        state: "unavailable",
        title: "Sporting",
        statusLabel: "Annullata dalla struttura",
        note: "Motivo: Campo allagato",
        question: "Vuoi che cerchi un altro campo alla stessa ora?",
        actions: [{ id: "r1", label: "Cerca un altro campo", variant: "primary", action: { type: "command", command: "retry_search", args: {} } } as ChatAction],
      },
    ];
    const r = renderForText("", ws, pending);
    const lines = r.text.split(/\r?\n/);
    expect(lines.indexOf("• Sporting · Annullata dalla struttura")).toBe(0);
    expect(lines.slice(1, 3)).toEqual(["Motivo: Campo allagato", "Vuoi che cerchi un altro campo alla stessa ora?"]);
    // one yes and no «no»: «Dimmi sì per confermare.»
    expect(lines.at(-1)).toBe("Dimmi sì per confermare.");
    expect(r.text).not.toContain("Cerca un altro campo\n");
  });

  it("text channels: the picker is a read-only list and the confirm action is silent (printed nowhere, never numbered)", () => {
    const pending: Record<string, PendingAction> = { a8: { command: "authorize_search", args: { recapId: "r" }, createdAt: "", yes: true } };
    const r = renderForText("", widgets.slice(-2), pending);
    expect(r.text).toContain("Vuoi valutare anche queste alternative?");
    expect(r.text).toContain("• Antistadio (2 campi)");
    expect(r.text).toContain("• Sporting");
    expect(r.text).toContain("Sono in ordine di preferenza.\n\nDimmi sì, no, oppure quali togliere.");
    expect(r.text).toContain("Se c'è posto prenoto subito. Va bene?\nDimmi sì e parto.");
    expect(r.text).not.toContain("scrivimi «automatica»"); // una sola struttura (Trello #159)
    expect(r.text).not.toContain("Avvia ricerca disponibilità");
    expect(r.text).not.toMatch(/^\d+\) /m);
    expect(r.options).toEqual([{ n: 0, silent: true, actionId: "a8", label: "Avvia ricerca disponibilità", yes: true, command: "authorize_search" }]);
  });

  it("text fallback of an editable confirm (items): only the checked ones, in order, the first tagged first and the rest alternative", () => {
    const pending: Record<string, PendingAction> = { a8: { command: "authorize_search", args: { recapId: "r" }, createdAt: "", yes: true } };
    const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`;
    const confirm: ChatWidget = {
      type: "search_confirm",
      recapId: "r",
      title: "Prima di partire",
      rows: [],
      items: [
        { structureId: id(1), title: "Antistadio", subtitle: "2 campi · 60–80 €", checked: false },
        { structureId: id(2), title: "Sporting", subtitle: "1 campo · 70 €", checked: true },
        { structureId: id(3), title: "Pineta", checked: true },
      ],
      labels: { first: "Prima preferenza effettiva", other: "Alternativa" },
      checkbox: { label: "Prenotazione automatica", checked: false, editable: true },
      statement: "Se c'è posto nella prima prenoto subito. Per le altre chiedo prima a te. Va bene?",
      action: { id: "a8", label: "Avvia ricerca disponibilità", variant: "primary", action: { type: "command", command: "authorize_search" } },
    };
    expect(ChatWidgetSchema.safeParse(confirm).success).toBe(true);
    const r = renderForText("", [confirm], pending);
    expect(r.text).not.toContain("Antistadio");
    expect(r.text).toContain("• Sporting (Prima preferenza effettiva · 1 campo · 70 €)");
    expect(r.text).toContain("• Pineta (Alternativa)");
    expect(r.text).not.toContain("Sono in ordine di preferenza."); // meno di tre righe
    expect(r.text).toContain("Se c'è posto nella prima prenoto subito. Per le altre chiedo prima a te. Va bene?");
  });

  it("proposta di chiusura (#118): la scheda con impact e pulsanti dentro si legge identica alla scheda di prima con info e widget actions", () => {
    const act = (id: string, label: string, variant: "primary" | "ghost"): ChatAction => ({ id, label, variant, action: { type: "command", command: id === "y" ? "closure_confirm" : "proposal_cancel" } });
    const pending: Record<string, PendingAction> = {
      y: { command: "closure_confirm", args: { proposalId: "p" }, createdAt: "", yes: true },
      n: { command: "proposal_cancel", args: { proposalId: "p" }, createdAt: "", no: true },
    };
    const head = { type: "result_card" as const, state: "external" as const, statusLabel: "Chiuso", title: "Chiusura del campo", subtitle: "Campo 1", details: ["Sab 12 dic 2026 · tutto il giorno", "Vale solo per questo campo.", "Motivo per il giocatore: «Chiusura»"], question: "Se vuoi, scrivimi un motivo per i giocatori: è facoltativo, puoi anche confermare così." };
    const rowsList = ["#CC-7K4M · Campo 1 · Sab 12 dic · 20:00–21:00", "#CC-9ZZZ · Campo 1 · Sab 12 dic · 21:00–22:00"];
    const infoText = ["In questi orari ci sono 2 prenotazioni:", ...rowsList, "Se confermi le annullo e avviso i giocatori."].join("\n");
    const buttons = [act("y", "Chiudi il campo", "primary"), act("n", "Annulla", "ghost")];
    const before = renderForText("", [head, { type: "info", text: infoText }, { type: "actions", actions: buttons }], pending);
    const now: ChatWidget[] = [
      { type: "info", text: infoText, inCard: true },
      { ...head, look: "proposal", lines: ["Sab 12 dic 2026 · tutto il giorno", "Vale solo per questo campo."], impact: { title: "In questi orari ci sono 2 prenotazioni:", rows: rowsList, foot: "Se confermi le annullo e avviso i giocatori." }, noteInput: { label: "Motivo (facoltativo)", placeholder: "Ferie", maxLength: 300 }, actions: buttons },
    ];
    for (const w of now) expect(ChatWidgetSchema.safeParse(w).success).toBe(true);
    const after = renderForText("", now, pending);
    expect(after.text).toBe(before.text);
    expect(after.text).toContain("Confermi? Dimmi sì o no.");
    expect(after.text.match(/In questi orari ci sono 2 prenotazioni:/g)).toHaveLength(1);
    expect(after.options.map((o) => ({ label: o.label, yes: o.yes, no: o.no, command: o.command }))).toEqual(before.options.map((o) => ({ label: o.label, yes: o.yes, no: o.no, command: o.command })));
    // senza prenotazioni: solo il titolo
    const none = renderForText("", [{ type: "info", text: "Nessuna prenotazione in questi orari.", inCard: true }, { ...head, impact: { title: "Nessuna prenotazione in questi orari." }, actions: buttons }], pending);
    expect(none.text).toBe(renderForText("", [head, { type: "info", text: "Nessuna prenotazione in questi orari." }, { type: "actions", actions: buttons }], pending).text);
  });

  it("an old search_confirm with only `rows` still parses and renders as before", () => {
    const old = {
      type: "search_confirm",
      recapId: "r",
      rows: [{ indicator: "01", title: "Antistadio", subtitle: "Prima preferenza effettiva · 2 campi" }],
      checkbox: { label: "Prenotazione automatica", checked: false, editable: true },
      statement: "Se c'è posto prenoto subito. Va bene?",
      action: { id: "a8", label: "Avvia ricerca disponibilità", variant: "primary", action: { type: "command", command: "authorize_search" } },
    };
    const parsed = ChatWidgetSchema.safeParse(old);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(renderForText("", [parsed.data], {}).text).toContain("• Antistadio (Prima preferenza effettiva · 2 campi)");
  });

  it("the PWA prompt carries the editable-confirm hint; the other channels do not", () => {
    const ctx = { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "" };
    expect(systemPrompt(BRAND, "player", { ...ctx, channel: "pwa" })).toContain("si modifica direttamente a schermo");
    expect(systemPrompt(BRAND, "player", { ...ctx, channel: "telegram" })).not.toContain("si modifica direttamente a schermo");
    expect(systemPrompt(BRAND, "player", ctx)).not.toContain("si modifica direttamente a schermo");
  });

  it("a message without actions has no closing", () => {
    expect(renderForText("ciao", [{ type: "info", text: "x" }], {}).text).toBe("ciao\nx");
  });
});

describe("schede della ricerca: rifiutato dal giocatore", () => {
  const t = { c: copy(BRAND), act: () => ({}) } as unknown as TurnCtx;
  const view = (status: string) =>
    ({
      id: "s",
      mode: "auto",
      status,
      startAt: new Date("2037-06-01T18:00:00Z"),
      options: [{ structureId: "x", structureName: "Sporting", state: "declined", optionId: null, fieldId: null, fieldName: null, priceCents: null, priceMinCents: 1, priceMaxCents: 2, footballType: 5, photoUrl: null }],
    }) as never;
  it.each(["SEARCHING", "NO_AVAILABILITY"])("la scheda resta declined con ricerca %s", (status) => {
    const card = searchWidgets(t, view(status)).find((w) => w.type === "result_card");
    expect(card).toMatchObject({ state: "declined" });
  });
});

describe("schede della ricerca: orario diverso (Trello #99)", () => {
  const t = { c: copy(BRAND), act: () => ({}) } as unknown as TurnCtx;
  const view = (alternativeTo: Date | null) =>
    ({
      id: "s",
      mode: "auto",
      status: "OPTIONS_AVAILABLE",
      startAt: new Date("2037-06-01T15:00:00Z"),
      options: [{ structureId: "x", structureName: "Sporting", state: "pending", optionId: null, fieldId: null, fieldName: null, priceCents: null, priceMinCents: 1, priceMaxCents: 2, footballType: 5, photoUrl: null, startAt: new Date("2037-06-01T17:00:00Z"), endAt: new Date("2037-06-01T18:30:00Z"), alternativeTo }],
    }) as never;
  const card = (a: Date | null) => searchWidgets(t, view(a)).find((w) => w.type === "result_card") as { details?: string[]; alternative?: string };
  it("con alternativeTo: la fascia nuova e la riga con l'orario chiesto (Europe/Rome)", () => {
    const c = card(new Date("2037-06-01T15:00:00Z"));
    expect(c.details![0]).toMatch(/19:00–20:30$/);
    expect(c.details).toHaveLength(2);
    expect(c.alternative).toBe("Orario proposto dalla struttura: avevi chiesto le 17:00");
    expect(renderForText("", searchWidgets(t, view(new Date("2037-06-01T15:00:00Z"))), {}).text).toContain("Orario proposto dalla struttura: avevi chiesto le 17:00");
  });
  it("senza alternativeTo: solo la fascia di prezzo, nessuna riga", () => {
    const c = card(null);
    expect(c.details).toHaveLength(1);
    expect(c.details![0]).not.toContain("–20:30");
    expect(c.alternative).toBeUndefined();
  });
});

describe("schede della ricerca: chiuso", () => {
  const t = { c: copy(BRAND), act: () => ({}) } as unknown as TurnCtx;
  const view = (outcome: string | null, closedReason: string | null) =>
    ({
      id: "s",
      mode: "auto",
      status: "SEARCHING",
      startAt: new Date("2037-06-01T18:00:00Z"),
      options: [{ structureId: "x", structureName: "Sporting", state: "unavailable", outcome, closedReason, optionId: null, fieldId: null, fieldName: null, priceCents: null, priceMinCents: 1, priceMaxCents: 2, footballType: 5, photoUrl: null }],
    }) as never;
  it("«Chiuso» o «Chiuso · motivo»; senza esito chiuso nessuna etichetta", () => {
    const label = (o: string | null, r: string | null) => (searchWidgets(t, view(o, r)).find((w) => w.type === "result_card") as { statusLabel?: string }).statusLabel;
    expect(label("closed", null)).toBe("Chiuso");
    expect(label("closed", "Ferie")).toBe("Chiuso · Ferie");
    expect(label("noAnswer", null)).toBeUndefined();
    expect(label(null, null)).toBeUndefined();
  });
  it("Trello #125 (D56): «Non disponibile · motivo» solo con un motivo «Altro»; «Chiuso» vince; le etichette di struttura (anteprima)", () => {
    const withReason = (outcome: string | null, closedReason: string | null, unavailableReason: string | null) => {
      const v = view(outcome, closedReason) as unknown as { options: Array<Record<string, unknown>> };
      v.options[0]!.unavailableReason = unavailableReason;
      return (searchWidgets(t, v as never).find((w) => w.type === "result_card") as { statusLabel?: string }).statusLabel;
    };
    expect(withReason(null, null, "Lavori al campo")).toBe("Non disponibile · Lavori al campo");
    // una ricerca nuova su un orario occupato nasce «external»: legge lo stesso motivo
    const ext = view(null, null) as unknown as { options: Array<Record<string, unknown>> };
    ext.options[0]!.state = "external";
    ext.options[0]!.unavailableReason = "Lavori al campo";
    expect((searchWidgets(t, ext as never).find((w) => w.type === "result_card") as { statusLabel?: string }).statusLabel).toBe("Non disponibile · Lavori al campo");
    ext.options[0]!.unavailableReason = null;
    expect((searchWidgets(t, ext as never).find((w) => w.type === "result_card") as { statusLabel?: string }).statusLabel).toBeUndefined();
    expect(withReason("noAnswer", null, null)).toBeUndefined();
    expect(withReason("closed", "Ferie", null)).toBe("Chiuso · Ferie");
    expect(availabilityStatus(t, { availability: "unavailable", closedReason: null, unavailableReason: "Lavori al campo" })).toBe("Non disponibile · Lavori al campo");
    expect(availabilityStatus(t, { availability: "unavailable", closedReason: null, unavailableReason: null })).toBe("Non disponibile");
    expect(availabilityStatus(t, { availability: "closed", closedReason: null })).toBe("Chiuso");
    expect(t.c.label.reasonOther).toBe("Altro");
  });
  it("Trello #125 (D56): il selettore dell'intervallo offre Prenotazione esterna, Altro, Chiusura (mai Manutenzione) e lo schema accetta other e il vecchio maintenance", () => {
    const tt = { c: copy(BRAND), act: (label: string) => ({ label }) } as unknown as TurnCtx;
    const w = intervalPicker(tt, { id: "c", fieldName: "Campo 1", startAt: new Date("2037-06-01T18:00:00Z"), endAt: new Date("2037-06-01T19:30:00Z") }) as { reasons: Array<{ value: string; label: string }> };
    expect(w.reasons.map((r) => [r.value, r.label])).toEqual([["external", "Prenotazione esterna"], ["other", "Altro"], ["closure", "Chiusura"]]);
    for (const reason of ["other", "maintenance"]) expect(ChatActionInputSchema.safeParse({ reason, note: "Lavori al campo" }).success).toBe(true);
    // la risposta del gestore: «other» da tool; il vecchio «maintenance» non e' piu' un valore dello strumento
    const tool = toolsForRole("gestore").find((x) => x.name === "answer_check")!;
    expect(JSON.stringify(tool.parameters)).toContain("other");
    expect(JSON.stringify(tool.parameters)).not.toContain("maintenance");
    // il vecchio valore resta accettato e vale other; una proposta o un selettore vecchi lo portano al dominio com'e' (senza nota resta «Manutenzione»)
    expect(tool.schema.parse({ check_id: "6f1c1f0e-1d6a-4c43-8a4e-1c5b2f0f0a11", answer: "no", reason: "maintenance" })).toMatchObject({ reason: "other" });
    expect(REASON_MAP.maintenance).toBe("maintenance");
    expect(REASON_MAP.other).toBe("other");
  });
  it("Trello #125 (D56): il prompt del giocatore riporta unavailable_reason e non inventa motivi", () => {
    const ctx = { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "" };
    expect(systemPrompt(BRAND, "player", ctx)).toContain("unavailable_reason");
  });
  it("il prompt del giocatore dice di nominare la chiusura, non «non disponibile»", () => {
    const ctx = { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "" };
    expect(systemPrompt(BRAND, "player", ctx)).toContain("di' che la struttura è chiusa");
  });
});

describe("explicit confirmation in chat", () => {
  it("accepts a whole sentence made of confirmation words and refuses everything else", () => {
    for (const t of ["sì", "Si", "ok", "Ok.", "ok, autorizzo", "sì avvia pure", "va bene", "Va bene.", "va bene, procedi", "confermo", "sì grazie", "sì, grazie mille", "certo che sì", "sì per favore"]) expect(isAffirmative(t), t).toBe(true);
    for (const t of ["sì ma alle 22", "no", "non ancora", "cambia orario", "forse", "mi dici i campi?", "sì ".repeat(30), "", "la", "va bene così, grazie", "ok grazie", "perfetto, ci penso", "va bene, ne parlo con gli altri", "ok vediamo", "bene", "Bene.", "pure", "va", "ok dai"]) expect(isAffirmative(t), t).toBe(false);
  });
  it("the words of the pending action's label count, but a fragment of the label alone does not confirm", () => {
    expect(isAffirmative("sì, avvia ricerca disponibilità", "Avvia ricerca disponibilità")).toBe(true);
    expect(isAffirmative("sì, fino alle 18:30", "Sì, fino alle 18:30")).toBe(true);
    expect(isAffirmative("sì, fino alle 18.30", "Sì, fino alle 18:30")).toBe(true);
    expect(isAffirmative("sì fino alle 19", "Sì, fino alle 18:30")).toBe(false);
    expect(isAffirmative("alle 18:30", "Sì, fino alle 18:30")).toBe(false);
    expect(isAffirmative("sì, annulla la prenotazione", "Annulla la prenotazione")).toBe(true);
    expect(isAffirmative("annulla la prenotazione", "Annulla la prenotazione")).toBe(true);
    expect(isAffirmative("sì annulla quella di domani", "Annulla la prenotazione")).toBe(false);
    expect(isAffirmative("invia richiesta", "Invia richiesta")).toBe(true);
    expect(isAffirmative("sì, invia l'avviso", "Invia avviso")).toBe(true);
    expect(isAffirmative("sì, accetto", "Accetta lo spostamento")).toBe(true);
    // «annulla» da solo può voler dire «lascia stare»; «la prenotazione?» è una domanda: pezzi dell'etichetta senza un sì non confermano
    for (const [t, l] of [["annulla", "Annulla la prenotazione"], ["Annulla.", "Annulla la prenotazione"], ["la prenotazione?", "Annulla la prenotazione"], ["lo spostamento", "Accetta lo spostamento"], ["la disponibilità", "Conferma disponibilità"], ["un altro campo", "Cerca un altro campo"], ["nuova richiesta", "Interrompi e prepara nuova richiesta"]] as const)
      expect(isAffirmative(t, l), t).toBe(false);
  });
});

describe("orario di fine 00:00 = mezzanotte di fine giornata (Trello #122)", () => {
  it("localEndInstant: 00:00 e' il giorno dopo, gli altri orari come localInstant", () => {
    expect(localEndInstant("2037-06-06", "00:00")).toEqual(localInstant("2037-06-07", "00:00"));
    expect(localEndInstant("2037-06-30", "00:00")).toEqual(localInstant("2037-07-01", "00:00"));
    expect(localEndInstant("2037-06-06", "23:30")).toEqual(localInstant("2037-06-06", "23:30"));
    expect(localEndInstant("2037-06-06", "25:00")).toBeNull();
    expect(localEndInstant("boh", "00:00")).toBeNull();
  });
  it("buildDelegationSpec: to_time 00:00 chiude a mezzanotte (singola, intervallo, ricorrenza)", () => {
    const f = "11111111-1111-4111-8111-111111111111";
    expect(buildDelegationSpec({ kind: "single", fieldId: f, date: "2037-06-02", time: "23:00", to_time: "00:00" })).toMatchObject({ spec: { kind: "single", endAt: localInstant("2037-06-03", "00:00") } });
    expect(buildDelegationSpec({ kind: "multiple", fieldId: f, date: "2037-06-02", from_time: "22:00", to_time: "00:00" })).toMatchObject({ spec: { kind: "multiple", to: localInstant("2037-06-03", "00:00") } });
    expect(buildDelegationSpec({ kind: "recurring", fieldId: f, weekdays: [2], from_time: "22:00", to_time: "00:00", period_from: "2037-06-01", period_to: "2037-07-01" })).toMatchObject({ spec: { kind: "recurring", toTime: "00:00" } });
  });
});

describe("periodo degli avvisi (Trello #145)", () => {
  it("parseLocalIso ignora Z e offset: l'ora e sempre quella locale", () => {
    const local = parseLocalIso("2030-12-17T14:00");
    expect(local).toEqual(localInstant("2030-12-17", "14:00"));
    expect(parseLocalIso("2030-12-17T14:00:00Z")).toEqual(local);
    expect(parseLocalIso("2030-12-17T14:00:00+05:00")).toEqual(local);
    expect(parseLocalIso("boh")).toBeNull();
  });
  it("spokenPeriod: stesso giorno come spokenSlot, giorni diversi con «da … a …»", () => {
    const a = localInstant("2030-12-17", "14:00")!;
    const b = localInstant("2030-12-17", "15:30")!;
    const c = localInstant("2030-12-18", "20:00")!;
    expect(spokenPeriod(a, b, "Europe/Rome")).toBe(spokenSlot(a, b, "Europe/Rome"));
    const multi = spokenPeriod(a, c, "Europe/Rome");
    expect(multi).toMatch(/^da martedì 17 dicembre alle .+ a mercoledì 18 dicembre alle .+/);
    expect(multi).not.toContain("dalle");
  });
});

describe("delegation spec builder", () => {
  it("builds the three kinds and rejects incomplete input", () => {
    const f = "11111111-1111-4111-8111-111111111111";
    expect(buildDelegationSpec({ kind: "single", fieldId: f, date: "2037-06-02", time: "20:00" })).toMatchObject({ spec: { kind: "single" } });
    expect(buildDelegationSpec({ kind: "multiple", fieldId: f, date: "2037-06-02", from_time: "14:00", to_time: "18:30" })).toMatchObject({ spec: { kind: "multiple" } });
    expect(buildDelegationSpec({ kind: "recurring", fieldId: f, weekdays: [2, 4], from_time: "20:00", to_time: "21:30", period_from: "2037-06-01", period_to: "2037-07-01" })).toMatchObject({ spec: { kind: "recurring" } });
    expect(buildDelegationSpec({ kind: "single", fieldId: f })).toHaveProperty("error");
    expect(buildDelegationSpec({ kind: "recurring", fieldId: f, weekdays: [9], from_time: "20:00", to_time: "21:30", period_from: "a", period_to: "b" })).toHaveProperty("error");
  });
});

describe("structure names said with articles", () => {
  it("strips leading articles and prepositions, but a name that starts with one still matches raw", () => {
    const list = [{ name: "La Pineta" }, { name: "Antistadio" }];
    expect(matchByName(list, "La Pineta")).toHaveLength(1);
    expect(matchByName(list, stripLeadingArticles("alla Pineta"))).toEqual([{ name: "La Pineta" }]);
    expect(stripLeadingArticles("dall'Antistadio")).toBe("Antistadio");
    expect(stripLeadingArticles("all'Antistadio")).toBe("Antistadio");
    expect(stripLeadingArticles("nell’Antistadio")).toBe("Antistadio");
  });
});

describe("contesto del prompt dal DB (S4): formattatori puri, snapshot", () => {
  const at = (iso: string) => new Date(iso);
  const NOW = at("2037-06-01T10:00:00Z");

  it("giocatore: prenotazioni, avvisi, offerta di un altro campo, ultimo avviso", () => {
    const rows = formatPlayerBookings([
      { code: "CC-1042", structureName: "Sporting", fieldName: "Campo 2", startAt: at("2037-06-02T18:00:00Z"), endAt: at("2037-06-02T19:30:00Z"), status: "BOOKED", notes: 2, retryOffer: false, pendingMove: null },
      { code: "CC-1043", structureName: "Antistadio", fieldName: "Campo 1", startAt: at("2037-06-03T18:00:00Z"), endAt: at("2037-06-03T19:30:00Z"), status: "CANCELLED", notes: 0, retryOffer: true, pendingMove: null },
    ]);
    const last = formatLastNotice(
      { kind: "player.booking_note", bookingId: "x", at: "2037-06-01T09:40:00Z" },
      { booking: { code: "CC-1042", fieldName: "Campo 2", structureName: "Sporting", startAt: at("2037-06-02T18:00:00Z"), endAt: at("2037-06-02T19:30:00Z"), playerName: null, status: "BOOKED" } },
      NOW,
    );
    expect([...rows, last].join("\n")).toMatchInlineSnapshot(`
      "Prenotazioni attive o appena iniziate (negli strumenti riferisciti ad esse col codice):
      - #CC-1042 · ⟦Sporting⟧ · ⟦Campo 2⟧ · Martedì 2 giugno · 20:00–21:30 · prenotata · 2 avvisi della struttura
      - #CC-1043 · ⟦Antistadio⟧ · ⟦Campo 1⟧ · Mercoledì 3 giugno · 20:00–21:30 · annullata dalla struttura · offerta «cerca un altro campo alla stessa ora» ancora disponibile (retry_search dopo il sì)
      Ultimo avviso in questa chat: avviso della struttura sulla prenotazione: #CC-1042 (⟦Sporting⟧ · ⟦Campo 2⟧ · Martedì 2 giugno · 20:00–21:30), ora prenotata (20 minuti fa). Un «sì», «no», «annullala» o «avvisa che…» senza altro contesto si riferisce a questo."
    `);
    expect(formatPlayerBookings([])).toEqual(["Nessuna prenotazione attiva o appena iniziata."]);
  });

  it("gestore: verifiche in dettaglio (max 8), prenotazioni dei 7 giorni, ultimo avviso", () => {
    const checks = Array.from({ length: 10 }, (_, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, structureName: "Sporting", footballType: i % 2 ? 5 : 8, startAt: at(`2037-06-0${(i % 5) + 2}T18:00:00Z`), endAt: at(`2037-06-0${(i % 5) + 2}T19:30:00Z`), yesAt: i === 1 ? at("2037-06-01T09:00:00Z") : null }));
    const lines = [
      ...formatGestoreChecks(checks),
      ...formatGestoreBookings([
        { id: "b1", code: "CC-1042", status: "BOOKED", fieldName: "Campo 2", structureName: "Sporting", startAt: at("2037-06-02T18:00:00Z"), endAt: at("2037-06-02T19:30:00Z"), playerName: "Luca Rossi", notes: 1 },
        { id: "b2", code: "CC-1043", status: "CONFLICT_REPORTED", fieldName: "Campo 1", structureName: "Sporting", startAt: at("2037-06-03T18:00:00Z"), endAt: at("2037-06-03T19:30:00Z"), playerName: null, notes: 0 },
      ]),
      formatLastNotice({ kind: "booking.notice", bookingId: "b1", at: "2037-06-01T08:00:00Z" }, { booking: { code: "CC-1042", fieldName: "Campo 2", structureName: "Sporting", startAt: at("2037-06-02T18:00:00Z"), endAt: at("2037-06-02T19:30:00Z"), playerName: "Luca Rossi", status: "BOOKED" } }, NOW),
    ];
    expect(lines.join("\n")).toMatchInlineSnapshot(`
      "Verifiche in attesa: 10 (anonime, senza dati del giocatore; usa check_id negli strumenti):
      - check_id=00000000-0000-4000-8000-000000000000 · Sporting · campo da calcio a 8 · Martedì 2 giugno · 20:00–21:30 · attende sì o no
      - check_id=00000000-0000-4000-8000-000000000001 · Sporting · campo da calcio a 5 · Mercoledì 3 giugno · 20:00–21:30 · ha già risposto sì, manca il campo
      - check_id=00000000-0000-4000-8000-000000000002 · Sporting · campo da calcio a 8 · Giovedì 4 giugno · 20:00–21:30 · attende sì o no
      - check_id=00000000-0000-4000-8000-000000000003 · Sporting · campo da calcio a 5 · Venerdì 5 giugno · 20:00–21:30 · attende sì o no
      - check_id=00000000-0000-4000-8000-000000000004 · Sporting · campo da calcio a 8 · Sabato 6 giugno · 20:00–21:30 · attende sì o no
      - check_id=00000000-0000-4000-8000-000000000005 · Sporting · campo da calcio a 5 · Martedì 2 giugno · 20:00–21:30 · attende sì o no
      - check_id=00000000-0000-4000-8000-000000000006 · Sporting · campo da calcio a 8 · Mercoledì 3 giugno · 20:00–21:30 · attende sì o no
      - check_id=00000000-0000-4000-8000-000000000007 · Sporting · campo da calcio a 5 · Giovedì 4 giugno · 20:00–21:30 · attende sì o no
      (altre 2 non elencate: list_pending_checks)
      Prenotazioni dei prossimi 7 giorni (negli strumenti riferisciti ad esse col codice):
      - #CC-1042 · Sporting · Campo 2 · Martedì 2 giugno · 20:00–21:30 · ⟦Luca Rossi⟧ · 1 avviso inviato
      - #CC-1043 · Sporting · Campo 1 · Mercoledì 3 giugno · 20:00–21:30 · problema segnalato
      Ultimo avviso in questa chat: prenotazione effettuata, comunicata al gestore: #CC-1042 (Sporting · Campo 2 · Martedì 2 giugno · 20:00–21:30 · ⟦Luca Rossi⟧), ora prenotata (2 ore fa). Un «sì», «no», «annullala» o «avvisa che…» senza altro contesto si riferisce a questo."
    `);
    expect(formatGestoreChecks([])).toEqual(["Nessuna verifica in attesa."]);
    expect(formatGestoreBookings([])).toEqual(["Nessuna prenotazione nei prossimi 7 giorni."]);
    expect(formatLastNotice(undefined, {}, NOW)).toBeNull();
  });
});

describe("pruneSpentActions (cronologia PWA)", () => {
  const act = (id: string, action: ChatAction["action"]): ChatAction => ({ id, label: id, variant: "primary", action });
  const cmd = (id: string) => act(id, { type: "command", command: "closure_confirm" });
  const txt = (id: string) => act(id, { type: "text", text: "ciao" });
  const nav = (id: string) => act(id, { type: "navigate", target: "/x" });
  const msg = (role: string, widgets: ChatWidget[]) => ({ role, widgets });
  const ids = (m: { widgets: ChatWidget[] }) => m.widgets.flatMap((w) => (w.type === "actions" ? w.actions.map((a) => a.id) : []));

  it("command vivo solo se in pending; navigate sempre; widget actions vuoto rimosso", () => {
    const out = pruneSpentActions([msg("assistant", [{ type: "actions", actions: [cmd("a"), cmd("b"), nav("n")] }, { type: "actions", actions: [cmd("c")] }])], { a: {} });
    expect(ids(out[0]!)).toEqual(["a", "n"]);
    expect(out[0]!.widgets).toHaveLength(1);
  });

  it("text e client restano finché non c'è un messaggio dell'utente dopo; in una pagina precedente (moved) sono superati", () => {
    const w: ChatWidget[] = [{ type: "actions", actions: [txt("t"), act("k", { type: "client", op: "retry" })] }];
    expect(ids(pruneSpentActions([msg("assistant", w)], {})[0]!)).toEqual(["t", "k"]);
    expect(pruneSpentActions([msg("assistant", w), msg("user", [])], {})[0]!.widgets).toHaveLength(0);
    expect(pruneSpentActions([msg("assistant", w), msg("assistant", [])], {})[0]!.widgets).toHaveLength(1);
    expect(pruneSpentActions([msg("assistant", w)], {}, true)[0]!.widgets).toHaveLength(0);
  });

  it("result_card, transcript, interval_picker e recap filtrano gli array; recap con opzioni spente non è modificabile", () => {
    const card: ChatWidget = { type: "result_card", state: "pending", title: "T", question: "Q?", actions: [cmd("x")] };
    const recap: ChatWidget = {
      type: "recap", title: "R", subtitle: "s", recapId: "r",
      mode: { question: "q", value: "auto", editable: true, options: [cmd("m1"), cmd("m2")], description: "d", scopeNote: "n" },
      rows: [], actions: [cmd("go")],
    };
    const [c, r] = pruneSpentActions([msg("assistant", [card, recap])], {})[0]!.widgets as [Extract<ChatWidget, { type: "result_card" }>, Extract<ChatWidget, { type: "recap" }>];
    expect(c.actions).toEqual([]);
    expect(c.question).toBe("Q?");
    expect(r.actions).toEqual([]);
    expect(r.mode.editable).toBe(false);
    const alive = pruneSpentActions([msg("assistant", [recap])], { m1: 1, m2: 1, go: 1 })[0]!.widgets[0] as Extract<ChatWidget, { type: "recap" }>;
    expect(alive.mode.editable).toBe(true);
    expect(alive.actions).toHaveLength(1);
  });

  it("scheda di chiusura: dopo la conferma il campo del motivo sparisce, la proposta resta in sola lettura; con il pulsante vivo resta", () => {
    const card: ChatWidget = {
      type: "result_card", state: "external", look: "proposal", title: "Chiusura del campo",
      lines: ["Sab · tutto il giorno"], impact: { title: "Nessuna prenotazione in questi orari." },
      noteInput: { label: "Motivo (facoltativo)", maxLength: 300 }, actions: [cmd("go"), act("no", { type: "command", command: "proposal_cancel" })],
    };
    const live = pruneSpentActions([msg("assistant", [card])], { go: 1, no: 1 })[0]!.widgets[0] as Extract<ChatWidget, { type: "result_card" }>;
    expect(live.noteInput).toBeDefined();
    const spent = pruneSpentActions([msg("assistant", [card])], {})[0]!.widgets[0] as Extract<ChatWidget, { type: "result_card" }>;
    expect(spent).not.toHaveProperty("noteInput");
    expect(spent.actions).toEqual([]);
    expect(spent).toMatchObject({ look: "proposal", lines: ["Sab · tutto il giorno"], impact: { title: "Nessuna prenotazione in questi orari." } });
  });

  it("structure_picker e search_confirm spenti: `spent` (sola lettura, azione nascosta dall'app); vivi restano uguali", () => {
    const sid = "11111111-1111-4111-8111-111111111111";
    const picker: ChatWidget = { type: "structure_picker", title: "p", items: [{ structureId: sid, title: "S", checked: true }], action: cmd("p") };
    const confirm: ChatWidget = { type: "search_confirm", recapId: "r", rows: [], checkbox: { label: "l", checked: true, editable: true }, statement: "s", action: cmd("c") };
    const spent = pruneSpentActions([msg("assistant", [picker, confirm])], {})[0]!.widgets as [Extract<ChatWidget, { type: "structure_picker" }>, Extract<ChatWidget, { type: "search_confirm" }>];
    expect(spent[0].spent).toBe(true);
    expect(spent[0].action.id).toBe("p");
    expect(spent[0].items).toHaveLength(1);
    expect(spent[1].spent).toBe(true);
    expect(spent[1].editable).toBe(false);
    expect(spent[1].checkbox.editable).toBe(false);
    expect(pruneSpentActions([msg("assistant", [picker, confirm])], { p: 1, c: 1 })[0]!.widgets).toEqual([picker, confirm]);
    expect(ChatWidgetSchema.safeParse(spent[0]).success).toBe(true);
    expect(ChatWidgetSchema.safeParse(spent[1]).success).toBe(true);
  });
});
