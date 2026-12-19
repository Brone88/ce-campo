import { describe, expect, it } from "vitest";
import type { ChatAction, ChatWidget } from "@cecampo/shared";
import { renderForText } from "../src/agent/widgets";
import { resolveOptionReply } from "../src/agent/option-reply";
import { isAffirmative } from "../src/agent/orchestrator";
import { systemPrompt } from "../src/agent/copy";
import { emailTextOf, renderNotification } from "../src/channels/templates";
import { keepLast, type NumberedOption, type PendingAction } from "../src/agent/state";
import { brand } from "../src/config/env";

const act = (id: string, label: string): ChatAction => ({ id, label, variant: "primary", action: { type: "command", command: "option_accept", args: {} } }) as ChatAction;
const pend = (command: string, extra: Partial<PendingAction> = {}, args: Record<string, unknown> = {}): PendingAction => ({ command: command as PendingAction["command"], args, createdAt: "", ...extra });
const noDigitChoice = (t: string) => expect(t).not.toMatch(/^\s*\d+\) /m);

const searchCard = (id: string, title: string, field?: string): ChatWidget =>
  ({
    type: "result_card",
    state: "available",
    title,
    subtitle: [field ?? "Calcetto 5", "Non riservato"].join(" · "),
    priceCents: 8000,
    refs: { searchId: "s", structureId: id, optionId: `o-${id}`, ...(field ? { fieldId: `f-${id}` } : {}) },
    actions: [act(`y-${id}`, "Sì, prenota"), { ...act(`n-${id}`, "No, continua"), variant: "ghost" } as ChatAction],
  }) as ChatWidget;
const searchPending = (...ids: string[]): Record<string, PendingAction> =>
  Object.fromEntries(ids.flatMap((i) => [[`y-${i}`, pend("option_accept", { yes: true })], [`n-${i}`, pend("option_decline", { no: true })]]));

describe("renderForText: chiusure a parole, mai un numero", () => {
  const one = (label: string, command: string, extra: Partial<PendingAction> = {}, args: Record<string, unknown> = {}) =>
    renderForText("", [{ type: "actions", actions: [act("a", label)] }], { a: pend(command, extra, args) });

  it("R1: una coppia sì/no, le etichette non si stampano", () => {
    const widgets: ChatWidget[] = [{ type: "actions", actions: [act("y", "Annulla la prenotazione"), act("n", "No, la tengo")] }];
    const r = renderForText("Annulli?", widgets, { y: pend("p_booking_cancel", { yes: true }), n: pend("p_booking_keep", { no: true }) });
    expect(r.text).toBe("Annulli?\n\nLa annullo? Dimmi sì, oppure no e resta com'è.");
    noDigitChoice(r.text);
  });

  it.each([
    ["option_accept", "Lo prenotiamo? Dimmi sì, oppure no e continuo a cercare."],
    ["search_stop", "Fermo la ricerca e ne preparo una nuova? Dimmi sì, oppure no e tengo quella di adesso."],
    ["alt_request", "Dimmi sì o no."],
    ["retry_search", "Dimmi sì o no."],
    ["p_move_answer", "Ti va bene? Dimmi sì o no."],
    ["g_move_answer", "Ti va bene? Dimmi sì o no."],
    ["p_move_send", "La mando? Dimmi sì o no."],
    ["g_move_send", "La mando? Dimmi sì o no."],
    ["g_note_send", "Confermi? Dimmi sì o no."],
    ["delegation_confirm", "Confermi? Dimmi sì o no."],
    ["check_answer", "È libero? Dimmi sì o no."],
    ["external_release", "Lo libero? Dimmi sì, oppure no se è un altro."],
    ["authorize_search_x", "Dimmi sì o no."],
  ])("R1 coppia con %s", (cmd, closing) => {
    const widgets: ChatWidget[] = [{ type: "actions", actions: [act("y", "Sì"), act("n", "No")] }];
    const r = renderForText("", widgets, { y: pend(cmd, { yes: true }), n: pend("x_no", { no: true }) });
    expect(r.text).toBe(closing);
    noDigitChoice(r.text);
  });

  it("R1 external_confirm: la terza azione ripete il sì e non si stampa", () => {
    const widgets: ChatWidget[] = [{ type: "actions", actions: [act("y", "Sì, fino alle 22:00"), act("n", "Cambia durata"), act("c", "Conferma occupazione esterna")] }];
    const r = renderForText("", widgets, { y: pend("external_confirm", { yes: true }), n: pend("external_change_duration", { no: true }), c: pend("external_confirm") });
    expect(r.text).toBe("Va bene così? Dimmi sì, oppure scrivimi fino a che ora.");
  });

  it("R2: un solo sì senza no", () => {
    expect(one("Annulla la prenotazione", "conflict_report", { yes: true }, { confirm: true }).text).toBe("Dimmi sì per confermare.");
    expect(one("Cerca un altro campo", "retry_search", { yes: true }).text).toBe("Dimmi sì per confermare.");
  });

  it("R3: più schede di ricerca si scelgono per nome, «Struttura · Campo» se il campo è noto", () => {
    const r = renderForText("", [searchCard("a", "Sporting"), searchCard("b", "Olimpia", "Campo 2")], searchPending("a", "b"));
    expect(r.text.split("\n").at(-1)).toBe("Quale prenotiamo? Scrivimi il nome, tipo «Sporting». Se non ti va nessuno dimmi no e continuo a cercare.");
    expect(r.options.map((o) => o.hint)).toEqual(["Sporting", "Sporting", "Olimpia · Campo 2", "Olimpia · Campo 2"]);
    noDigitChoice(r.text);
    expect(r.text).not.toContain("Sì, prenota");
  });

  it("R3: due schede con lo stesso nome si distinguono dall'ora", () => {
    const mk = (id: string, time: string): ChatWidget => ({ ...(searchCard(id, "Sporting") as object), subtitle: `Campo 2 · ${time}` }) as ChatWidget;
    const r = renderForText("", [mk("a", "21:00"), mk("b", "22:30")], searchPending("a", "b"));
    expect(r.options.map((o) => o.hint)).toEqual(["Sporting delle 21:00", "Sporting delle 21:00", "Sporting delle 22:30", "Sporting delle 22:30"]);
  });

  it("R3: alternative (2+ e una sola), il nome è la destinazione", () => {
    const alt = (id: string, hint: string): ChatWidget => ({ type: "result_card", state: "available", title: "Sporting · € 100 → X · € 90", subtitle: "Campo 2 · sab 21:00–22:30", hint, actions: [act(id, "Autorizza questa alternativa")] }) as ChatWidget;
    const decline = { type: "actions", actions: [act("d", "Annulla la prenotazione")] } as ChatWidget;
    const pending = { c1: pend("alt_accept"), c2: pend("alt_accept"), d: pend("alt_decline", { no: true }) };
    const two = renderForText("", [alt("c1", "Olimpia · Campo 2"), alt("c2", "Arena · Campo 1"), decline], pending);
    expect(two.text.split("\n").at(-1)).toBe("Quale ti va? Scrivimi il nome, tipo «Olimpia · Campo 2». Se non ti va nessuna dimmi no e annullo la prenotazione.");
    const single = renderForText("", [alt("c1", "Olimpia · Campo 2"), decline], pending);
    expect(single.text.split("\n").at(-1)).toBe("Ti va bene? Dimmi sì e ti sposto lì, oppure no e annullo la prenotazione.");
  });

  it("R3: verifiche e eventi del gestore (2+ schede senza flag yes/no)", () => {
    const chk = (i: string, f: string): ChatWidget => ({ type: "result_card", state: "pending", title: f, subtitle: "sab · 21:00–22:30", actions: [act(`y${i}`, "Sì, libero"), act(`n${i}`, "No, occupato")] }) as ChatWidget;
    const pending = { y1: pend("check_answer", {}, { answer: "yes" }), n1: pend("check_answer", {}, { answer: "no" }), y2: pend("check_answer", {}, { answer: "yes" }), n2: pend("check_answer", {}, { answer: "no" }) };
    const r = renderForText("", [chk("1", "Campo 1"), chk("2", "Campo 2")], pending);
    expect(r.text.split("\n").at(-1)).toBe("Quali sono liberi? Scrivimi il campo, tipo «Campo 1», e se è libero o occupato.");
    const ev = (i: string, f: string): ChatWidget => ({ type: "result_card", state: "external", title: f, actions: [act(`r${i}`, "Libera questo evento"), act(`o${i}`, "È un altro evento")] }) as ChatWidget;
    const p2 = { r1: pend("external_release"), o1: pend("external_other"), r2: pend("external_release"), o2: pend("external_other") };
    expect(renderForText("", [ev("1", "Campo 1"), ev("2", "Campo 2")], p2).text.split("\n").at(-1)).toBe("Quale libero? Scrivimi «sì» e il campo, tipo «sì Campo 1».");
  });

  it("due conferme «Annulla la prenotazione» nello stesso messaggio si nominano dal codice; un sì da solo chiede quale", () => {
    const info = (c: string): ChatWidget => ({ type: "info", text: `Annullo la prenotazione #${c} (Campo 1). Motivo per il giocatore: «Chiusura»` });
    const send = (id: string): ChatWidget => ({ type: "actions", actions: [act(id, "Annulla la prenotazione")] });
    const pending = { a: pend("conflict_report", { yes: true }, { confirm: true }), b: pend("conflict_report", { yes: true }, { confirm: true }) };
    const r = renderForText("", [info("CC-1AAA"), send("a"), info("CC-2BBB"), send("b")], pending);
    expect(r.options.map((o) => o.hint)).toEqual(["#CC-1AAA", "#CC-2BBB"]);
    expect(r.text.split("\n").at(-1)).toBe("Quale annullo? Scrivimi sì e il codice, tipo «sì #CC-1AAA».");
    expect(resolveOptionReply("sì CC-2BBB", r.options, { reask: true, ageMs: 0 })).toMatchObject({ kind: "pick", option: { actionId: "b" } });
    expect(resolveOptionReply("CC-2BBB", r.options, { reask: true, ageMs: 0, reasked: true })).toBeNull(); // un annullamento vuole anche il sì
    expect(resolveOptionReply("sì", r.options, { reask: true, ageMs: 0 })).toMatchObject({ kind: "reask" });
  });

  it("un solo sì con altre azioni: non si nascondono, si elencano", () => {
    const widgets: ChatWidget[] = [{ type: "actions", actions: [act("y", "Registra"), act("o", "Cambia orario")] }];
    const r = renderForText("", widgets, { y: pend("record_x", { yes: true }), o: pend("other_x") });
    expect(r.text).toBe("• Cambia orario\nDimmi sì o no.");
  });

  it("R4: scelte tra etichette, bullet e «Dimmi quale.»; per i motivi «Qual è il motivo? Scrivimelo.»", () => {
    const reasons: ChatWidget = { type: "actions", actions: [act("a", "Prenotazione esterna"), act("b", "Chiusura"), act("c", "Altro")] };
    const pending = { a: pend("conflict_report"), b: pend("conflict_report"), c: pend("conflict_report") };
    const r = renderForText("", [reasons], pending);
    expect(r.text).toBe("• Prenotazione esterna\n• Chiusura\n• Altro\nQual è il motivo? Scrivimelo.");
    const fields: ChatWidget = { type: "actions", actions: [act("a", "Campo 1"), act("b", "Campo 2")] };
    expect(renderForText("", [fields], { a: pend("check_field"), b: pend("check_field") }).text).toBe("• Campo 1\n• Campo 2\nDimmi quale.");
  });

  it("R5: una sola azione che non è un sì", () => {
    expect(one("Rivedi nuova richiesta", "review_search").text).toBe("Per andare avanti scrivimi «rivedi nuova richiesta».");
  });

  it("R6: suggerimenti testuali", () => {
    const sug: ChatAction[] = [
      { id: "t1", label: "Via Roma 1, Milano", variant: "secondary", action: { type: "text", text: "Via Roma 1, Milano" } } as ChatAction,
      { id: "t2", label: "Via Roma 1, Torino", variant: "secondary", action: { type: "text", text: "Via Roma 1, Torino" } } as ChatAction,
    ];
    const r = renderForText("", [{ type: "actions", actions: sug }], {});
    expect(r.text).toBe("• Via Roma 1, Milano\n• Via Roma 1, Torino\nQuale intendi? Scrivimelo, basta la via.");
  });

  it("R7 e R8: modalità (testo) e selettore strutture", () => {
    const confirm = (checked: boolean): ChatWidget => ({ type: "search_confirm", recapId: "r", title: "T", rows: [], checkbox: { label: "c", checked, editable: true }, statement: "S?", action: act("a", "Avvia") }) as ChatWidget;
    expect(renderForText("", [confirm(false)], { a: pend("authorize_search", { yes: true }) }).text).toBe("T\nS?\nDimmi sì e parto. Se preferisci che prenoti subito anche le altre, scrivimi «automatica».");
    expect(renderForText("", [confirm(true)], {}).text).toContain("Se per le altre preferisci decidere tu, scrivimi «manuale».");
    // una sola struttura: solo il sì, in entrambe le modalità; una chiusa in più non conta (Trello #159)
    const closed = { structureId: "22222222-2222-4222-8222-222222222222", title: "B", checked: false, status: "Chiuso" };
    for (const checked of [true, false]) {
      const single = { ...confirm(checked), rows: [{ title: "A" }], items: [closed] } as ChatWidget;
      expect(renderForText("", [single], {}).text).toBe("T\n• A\n• B (Chiuso)\nS?\nDimmi sì e parto.");
    }
    const picker = { type: "structure_picker", title: "Alternative?", items: [{ structureId: "11111111-1111-4111-8111-111111111111", title: "A", checked: true }], action: act("p", "Sì") } as ChatWidget;
    expect(renderForText("", [picker], {}).text).toBe("Alternative?\n• A\nSono in ordine di preferenza.\n\nDimmi sì, no, oppure quali togliere.");
  });

  it("which_booking: il codice resta e la chiusura chiede codice o campo e giorno", () => {
    const rows: ChatWidget = { type: "rows", title: "Di quale prenotazione parli?", rows: [{ indicator: "CC-7K4M", title: "Sporting · Campo 1", subtitle: "sab" }, { indicator: "02", title: "x" }] };
    const r = renderForText("", [rows], {});
    expect(r.text).toContain("CC-7K4M Sporting · Campo 1 — sab");
    expect(r.text).toContain("• x");
    expect(r.text.endsWith("Quale? Scrivimi il codice, oppure il campo e il giorno.")).toBe(true);
  });
});

describe("resolveOptionReply: esegue solo forme esatte di un insieme chiuso", () => {
  const rendered = (widgets: ChatWidget[], pending: Record<string, PendingAction>) => renderForText("", widgets, pending).options;
  const cards = () => rendered([searchCard("a", "Sporting"), searchCard("b", "Olimpia", "Campo 2")], searchPending("a", "b"));
  const cancelPair = () =>
    rendered([{ type: "actions", actions: [act("y", "Annulla la prenotazione"), { ...act("n", "No, la tengo"), variant: "ghost" } as ChatAction] }], { y: pend("p_booking_cancel", { yes: true }), n: pend("p_booking_keep", { no: true }) });
  const movePair = () =>
    rendered([{ type: "actions", actions: [act("y", "Accetta lo spostamento"), act("n", "Rifiuta")] }], { y: pend("p_move_answer", { yes: true }), n: pend("p_move_answer", { no: true }) });
  const reasons = () => rendered([{ type: "actions", actions: [act("a", "Prenotazione esterna"), act("b", "Chiusura"), act("c", "Altro")] }], { a: pend("conflict_report"), b: pend("conflict_report"), c: pend("conflict_report") });
  const altDecline = () => rendered([{ type: "actions", actions: [act("y", "Sì, cerca"), act("n", "No, grazie")] }], { y: pend("alt_request", { yes: true }), n: pend("alt_decline", { no: true }) });
  const chk = (i: string, f: string): ChatWidget => ({ type: "result_card", state: "pending", title: f, subtitle: "sab · 21:00–22:30", refs: { checkId: `c${i}` }, actions: [act(`y${i}`, "Sì, libero"), act(`n${i}`, "No, occupato")] }) as ChatWidget;
  const checks = () => rendered([chk("1", "Campo 1"), chk("2", "Campo 2")], { y1: pend("check_answer", {}, { answer: "yes" }), n1: pend("check_answer", {}, { answer: "no" }), y2: pend("check_answer", {}, { answer: "yes" }), n2: pend("check_answer", {}, { answer: "no" }) });
  const confirms = () => {
    const info = (c: string): ChatWidget => ({ type: "info", text: `Annullo la prenotazione #${c} (Campo 1).` });
    const send = (id: string): ChatWidget => ({ type: "actions", actions: [act(id, "Annulla la prenotazione")] });
    return rendered([info("CC-1AAA"), send("a"), info("CC-2BBB"), send("b")], { a: pend("conflict_report", { yes: true }, { confirm: true }), b: pend("conflict_report", { yes: true }, { confirm: true }) });
  };
  const id = (r: ReturnType<typeof resolveOptionReply>) => (r?.kind === "pick" ? r.option.actionId : r?.kind === "reask" ? r.text : null);
  const fresh = { reask: true, ageMs: 5 * 60_000 };
  const R = (t: string, o: NumberedOption[], extra: object = {}) => resolveOptionReply(t, o, { ...fresh, ...extra });

  it("sì e no: solo le forme esatte, con UNA sola azione sì / no", () => {
    for (const t of ["sì", "Si", "sì grazie", "ok", "va bene", "certo", "confermo", "sì confermo", "Sì!", "ok."]) expect(id(R(t, cancelPair())), t).toBe("y");
    for (const t of ["no", "No grazie", "no."]) expect(id(R(t, cancelPair())), t).toBe("n");
    for (const t of ["va bene la prenotazione", "prenota", "prenotala", "annulla", "annulla quella di domani", "la tengo", "sì grazie mille", "ok perfetto", "no per ora", "no adesso", "boh forse"]) expect(R(t, cancelPair()), t).toBeNull();
  });

  it("niente «?»: nessuna domanda esegue", () => {
    for (const t of ["annulla la prenotazione?", "sì?", "la prima?", "no?", "ok?"]) {
      expect(R(t, movePair()), t).toBeNull();
      expect(R(t, cards()), t).toBeNull();
    }
    expect(R("no per ora", movePair())).toBeNull();
  });

  it("etichetta intera, esatta", () => {
    expect(id(R("Annulla la prenotazione", cancelPair()))).toBe("y");
    expect(id(R("no, la tengo", cancelPair()))).toBe("n");
    expect(id(R("Accetta lo spostamento!", movePair()))).toBe("y");
  });

  it("una scelta distruttiva (alt_decline): solo «no», «no grazie» o l'etichetta", () => {
    expect(id(R("no", altDecline()))).toBe("n");
    expect(id(R("no grazie", altDecline()))).toBe("n");
    expect(id(R("No, grazie", altDecline()))).toBe("n");
    for (const t of ["no per ora", "no adesso", "no davvero", "grazie", "no ma domani"]) expect(R(t, altDecline()), t).toBeNull();
  });

  it("il nome: l'hint intero o la sua unica parola distintiva, con al più un prefisso", () => {
    for (const t of ["olimpia", "Olimpia", "il olimpia", "sì olimpia", "prendo olimpia", "Olimpia · Campo 2", "olimpia campo 2", "sì Olimpia Campo 2"]) expect(id(R(t, cards())), t).toBe("y-b");
    expect(id(R("sporting", cards()))).toBe("y-a");
    expect(id(R("lo sporting", cards()))).toBe("y-a");
    for (const t of ["olimpia costa troppo", "e olimpia", "il 2", "alle 2", "sì 1", "2", "no il 2 è libero", "no olimpia", "quello di olimpia", "prendo quello di olimpia", "olimpia domani", "real è troppo caro", "lascia il campo 2", "campo 2", "il campo", "sì sì olimpia", "olimpia alle 21"]) {
      expect(R(t, cards(), { reasked: true }), t).toBeNull();
    }
  });

  it("le parole in comune e le cifre non sono mai distintive: «campo 2» solo se è l'hint intero", () => {
    const two = rendered([searchCard("a", "Sporting", "Campo 1"), searchCard("b", "Olimpia", "Campo 2")], searchPending("a", "b"));
    expect(R("campo 2", two)).toBeNull();
    expect(id(R("olimpia", two))).toBe("y-b");
    expect(id(R("Olimpia · Campo 2", two))).toBe("y-b");
    const same = rendered([searchCard("a", "Sporting Club"), searchCard("b", "Sporting Nord")], searchPending("a", "b"));
    expect(R("sporting", same)).toBeNull();
    expect(id(R("sporting nord", same))).toBe("y-b");
  });

  it("annullare per nome vuole il «sì»; un nome nudo o un ordinale no", () => {
    const o = confirms();
    expect(id(R("sì CC-2BBB", o))).toBe("b");
    expect(id(R("sì #CC-1AAA", o))).toBe("a");
    for (const t of ["CC-2BBB", "il primo", "la prima", "prendo CC-2BBB", "l'ultima"]) expect(R(t, o, { reasked: true }), t).toBeNull();
    expect(R("sì CC-2BBB", o, { ageMs: 99 * 60_000 })).toBeNull();
  });

  it("verifiche del gestore: «{nome} libero|occupato», «sì {nome}», «no {nome}» e nient'altro", () => {
    expect(id(R("Campo 2 libero", checks()))).toBe("y2");
    expect(id(R("campo 1 occupato", checks()))).toBe("n1");
    expect(id(R("sì campo 1", checks()))).toBe("y1");
    expect(id(R("no campo 2", checks()))).toBe("n2");
    for (const t of ["campo 2", "campo 2 libero alle 21", "libero", "il campo 2 è libero", "2 libero", "campo 2 forse"]) expect(R(t, checks(), { reasked: true }), t).toBeNull();
  });

  it("ordinali esatti sulle schede STAMPATE: una scheda senza azione, un «prima» da solo o altre forme vanno al modello", () => {
    expect(id(R("la prima", cards()))).toBe("y-a");
    expect(id(R("il secondo", cards()))).toBe("y-b");
    expect(id(R("l'ultima", cards()))).toBe("y-b");
    for (const t of ["prima", "la prima campo", "il primo di sporting", "sì la prima", "la quarta"]) expect(R(t, cards(), { reasked: true }), t).toBeNull();
    const unavailable: ChatWidget = { type: "result_card", state: "unavailable", title: "Arena", subtitle: "Calcetto 5", refs: { searchId: "s", structureId: "x" } } as ChatWidget;
    const mixed = rendered([unavailable, searchCard("a", "Sporting"), searchCard("b", "Olimpia", "Campo 2")], searchPending("a", "b"));
    expect(R("la prima", mixed)).toBeNull();
    expect(id(R("il secondo", mixed))).toBe("y-a");
    expect(id(R("l'ultimo", mixed))).toBe("y-b");
  });

  it("due schede e un «sì» secco: «Sì a quale?» una volta sola; poi il modello", () => {
    expect(id(R("sì", cards()))).toBe("Sì a quale? Scrivimi il nome: Sporting o Olimpia · Campo 2.");
    expect(id(R("ok", cards()))).toContain("Sì a quale?");
    expect(R("sì", cards(), { reasked: true })).toBeNull();
    expect(R("sì", cards(), { reask: false })).toBeNull();
    // un «no» secco con piu schede e ogni altra frase vanno al modello, senza domande fisse
    expect(R("no", cards())).toBeNull();
    expect(R("boh", cards())).toBeNull();
    expect(R("Arena", cards())).toBeNull();
  });

  it("motivi: l'etichetta o l'unica parola distintiva («chiusura», «esterna», «altro»); il resto va al modello", () => {
    const o = reasons();
    expect(id(R("chiusura", o))).toBe("b");
    expect(id(R("Esterna", o))).toBe("a");
    expect(id(R("altro", o))).toBe("c");
    expect(id(R("Prenotazione esterna", o))).toBe("a");
    for (const t of ["è chiusa", "non è chiusura", "altro campo", "no", "lascia stare", "niente", "sì", "boh", "la seconda", "chiusura per lavori"]) expect(R(t, o), t).toBeNull();
  });

  it("conferma del gestore (un solo sì): «sì» conferma, «annulla» da solo no", () => {
    const o = rendered([{ type: "actions", actions: [act("y", "Annulla la prenotazione")] }], { y: pend("conflict_report", { yes: true }, { confirm: true }) });
    expect(id(R("sì", o))).toBe("y");
    expect(R("annulla", o)).toBeNull();
  });

  it("suggerimenti testuali: solo l'etichetta intera", () => {
    const o: NumberedOption[] = [
      { n: 1, actionId: "t1", label: "Via Roma 1, Milano", text: "Via Roma 1, Milano", command: undefined },
      { n: 2, actionId: "t2", label: "Via Roma 1, Torino", text: "Via Roma 1, Torino", command: "x" },
    ];
    expect(R("Via Roma 1, Torino", o)).toMatchObject({ kind: "pick", option: { text: "Via Roma 1, Torino" } });
    for (const t of ["torino", "roma", "via Verdi 3", "via roma"]) expect(R(t, o), t).toBeNull();
  });

  it("il cancello: scelte vecchie (30 minuti o più), senza data o portate avanti non eseguono mai, nemmeno l'etichetta intera o il nome", () => {
    expect(R("sì", cancelPair(), { ageMs: 31 * 60_000 })).toBeNull();
    expect(R("Annulla la prenotazione", cancelPair(), { ageMs: 31 * 60_000 })).toBeNull();
    expect(R("Olimpia", cards(), { ageMs: 40 * 60_000 })).toBeNull();
    expect(R("la prima", cards(), { ageMs: 40 * 60_000 })).toBeNull();
    expect(resolveOptionReply("sì", cancelPair(), { reask: true })).toBeNull(); // senza data
    expect(id(R("sì", cancelPair(), { ageMs: 29 * 60_000 }))).toBe("y");
    for (const t of ["olimpia", "sì", "no", "la prima", "Annulla la prenotazione", "No, la tengo", "annulla"]) {
      expect(R(t, cards(), { carried: true }), t).toBeNull();
      expect(R(t, cancelPair(), { carried: true }), t).toBeNull();
    }
  });

  it("un solo superstite dopo un ritiro (keepLast) diventa «portato avanti»: un «sì» non lo esegue", () => {
    const left = keepLast({ options: cancelPair(), at: new Date().toISOString() }, [cancelPair()[0]!]);
    expect(left.carried).toBe(true);
    expect(resolveOptionReply("sì", left.options, { carried: left.carried, reask: true, ageMs: 1000 })).toBeNull();
    expect(keepLast(undefined, []).carried).toBeUndefined();
  });

  it("un numero secco vale SOLO sulle scelte vecchie (senza command); sulle nuove va al modello", () => {
    const old: NumberedOption[] = [{ n: 1, actionId: "a", label: "Annulla la prenotazione", yes: true }, { n: 2, actionId: "b", label: "No, la tengo", no: true }];
    expect(id(resolveOptionReply("2", old, { reask: true }))).toBe("b");
    expect(id(resolveOptionReply("1)", old, { reask: true, ageMs: 99 * 60_000 }))).toBe("a");
    expect(resolveOptionReply("7", old, { reask: true })).toBeNull(); // nessuna domanda fissa sul numero
    expect(resolveOptionReply("2", old, { carried: true })).toBeNull();
    expect(R("1", cancelPair())).toBeNull();
    expect(R("2", cards())).toBeNull();
    expect(resolveOptionReply("21", [], fresh)).toBeNull();
    expect(resolveOptionReply("21", old.map((o) => ({ ...o, silent: true as const })), fresh)).toBeNull();
  });

  it("la risposta alla modalità e i saluti non vengono intercettati", () => {
    for (const t of ["manuale", "automatica", "ciao", "grazie", "domani alle 21"]) expect(R(t, cancelPair()), t).toBeNull();
  });
});

describe("resolveOptionReply: difese", () => {
  const rendered = (widgets: ChatWidget[], pending: Record<string, PendingAction>) => renderForText("", widgets, pending).options;
  const fresh = { reask: true, ageMs: 60_000 };
  const R = (txt: string, o: NumberedOption[], extra: object = {}) => resolveOptionReply(txt, o, { ...fresh, ...extra });
  const id = (r: ReturnType<typeof resolveOptionReply>) => (r?.kind === "pick" ? r.option.actionId : r?.kind === "reask" ? r.text : null);
  const cancelPair = () => rendered([{ type: "actions", actions: [act("y", "Annulla la prenotazione"), act("n", "No, la tengo")] }], { y: pend("p_booking_cancel", { yes: true }), n: pend("p_booking_keep", { no: true }) });
  const cardsOf = (...titles: Array<[string, string, string?]>) => rendered(titles.map(([i, t, f]) => searchCard(i, t, f)), searchPending(...titles.filter(([i]) => !i.startsWith("x")).map(([i]) => i)));

  it("emoji, «?» in ogni forma, «…» e altre scritture: mai eseguiti", () => {
    for (const t of ["sì🤔", "ok👎", "sì❓", "sì？", "sì❔", "sì؟", "¿sì", "sì…", "sì...?", "sì нет", "sì 👍", "sì?", "ок"]) {
      expect(R(t, cancelPair()), t).toBeNull();
      expect(isAffirmative(t, "Annulla la prenotazione"), t).toBe(false);
    }
    expect(isAffirmative("annulla la prenotazione?", "Annulla la prenotazione")).toBe(false);
    expect(isAffirmative("sì, fino alle 22:00", "Sì, fino alle 22:00")).toBe(true);
    expect(isAffirmative("sì.", "x")).toBe(true);
  });

  it("gli ordinali si valutano prima dei nomi; i nomi non usano articoli, ordinali, «libero», «altro», «nessuno», parole corte", () => {
    const stella = cardsOf(["a", "Sporting"], ["b", "Seconda Stella"]);
    expect(id(R("la seconda", stella))).toBe("y-b"); // la seconda scheda stampata, non il nome
    const maggio = cardsOf(["a", "Centro Sportivo Primo Maggio"], ["b", "Olimpia"]);
    expect(id(R("il primo", maggio))).toBe("y-a");
    expect(R("primo", maggio)).toBeNull();
    const escluso = cardsOf(["a", "Tutti Insieme Nessuno Escluso"], ["b", "Olimpia"]);
    for (const t of ["nessuno", "tutti", "la", "grazie", "libero", "sì sì", "a", "insieme sì sì", "il", "da", "altro"]) expect(R(t, escluso, { reasked: true }), t).toBeNull();
    expect(id(R("insieme", escluso))).toBe("y-a");
    expect(id(R("escluso", escluso))).toBe("y-a");
  });

  it("l'unicità di un nome si conta su TUTTE le schede stampate, anche quelle che non si possono prenotare", () => {
    const o = cardsOf(["a", "Olimpia", "Campo 2"], ["x", "Olimpia", "Campo 3"], ["b", "Sporting"]);
    expect(o.every((x) => x.printed?.length === 3)).toBe(true);
    expect(R("olimpia", o, { reasked: true })).toBeNull();
    expect(id(R("sporting", o))).toBe("y-b");
    expect(id(R("Olimpia · Campo 2", o))).toBe("y-a");
  });

  it("una data illeggibile (NaN) vale «vecchia»", () => {
    expect(resolveOptionReply("sì", cancelPair(), { ageMs: Number.NaN })).toBeNull();
  });

  it("un numero secco sui suggerimenti testuali NUOVI (con command) va al modello; sui vecchi vale", () => {
    const fresh2 = renderForText("", [{ type: "actions", actions: [{ id: "t1", label: "Via Roma 1", variant: "secondary", action: { type: "text", text: "Via Roma 1" } } as ChatAction, { id: "t2", label: "Via Roma 2", variant: "secondary", action: { type: "text", text: "Via Roma 2" } } as ChatAction] }], {}).options;
    expect(R("1", fresh2)).toBeNull();
    expect(R("Via Roma 2", fresh2)).toMatchObject({ kind: "pick", option: { text: "Via Roma 2" } });
    const legacy: NumberedOption[] = [{ n: 1, actionId: "t", label: "Via Roma", text: "Via Roma" }];
    expect(id(resolveOptionReply("1", legacy, { ageMs: 0 }))).toBe("t");
  });

  it("le chiusure dicono forme che il resolver accetta davvero", () => {
    const quoted = (text: string) => text.match(/«([^»]+)»/g)!.map((q) => q.slice(1, -1));
    // ricerca
    const search = renderForText("", [searchCard("a", "Sporting"), searchCard("b", "Olimpia", "Campo 2")], searchPending("a", "b"));
    expect(id(R(quoted(search.text.split("\n").at(-1)!)[0]!, search.options))).toBe("y-a");
    // alternative
    const alt = (i: string, hint: string): ChatWidget => ({ type: "result_card", state: "available", title: "S · € 1 → X · € 2", subtitle: "Campo 2 · sab 21:00–22:30", hint, actions: [act(i, "Autorizza")] }) as ChatWidget;
    const altR = renderForText("", [alt("c1", "Olimpia · Campo 2"), alt("c2", "Arena · Campo 1"), { type: "actions", actions: [act("d", "Annulla la prenotazione")] } as ChatWidget], { c1: pend("alt_accept"), c2: pend("alt_accept"), d: pend("alt_decline", { no: true }) });
    expect(id(R(quoted(altR.text.split("\n").at(-1)!)[0]!, altR.options))).toBe("c1");
    // verifiche: «{campo} libero»
    const chk = (i: string, f: string): ChatWidget => ({ type: "result_card", state: "pending", title: f, subtitle: "sab · 21:00–22:30", refs: { checkId: `c${i}` }, actions: [act(`y${i}`, "Sì, libero"), act(`n${i}`, "No, occupato")] }) as ChatWidget;
    const chkP = { y1: pend("check_answer", {}, { answer: "yes" }), n1: pend("check_answer", {}, { answer: "no" }), y2: pend("check_answer", {}, { answer: "yes" }), n2: pend("check_answer", {}, { answer: "no" }) };
    const checks = renderForText("", [chk("1", "Campo 1"), chk("2", "Campo 2")], chkP);
    expect(id(R(`${quoted(checks.text.split("\n").at(-1)!)[0]!} libero`, checks.options))).toBe("y1");
    expect(id(R("sì", checks.options))).toBe("Sì a quale? Scrivimi il campo e se è libero o occupato, tipo «Campo 1 libero».");
    expect(id(R("Campo 1 libero", checks.options))).toBe("y1");
    // eventi: «sì {campo}»
    const ev = (i: string, f: string): ChatWidget => ({ type: "result_card", state: "external", title: f, refs: { eventId: `e${i}` }, actions: [act(`r${i}`, "Libera questo evento"), act(`o${i}`, "È un altro evento")] }) as ChatWidget;
    const evR = renderForText("", [ev("1", "Campo 1"), ev("2", "Campo 2")], { r1: pend("external_release"), o1: pend("external_other"), r2: pend("external_release"), o2: pend("external_other") });
    expect(evR.text.split("\n").at(-1)).toBe("Quale libero? Scrivimi «sì» e il campo, tipo «sì Campo 1».");
    expect(id(R(quoted(evR.text.split("\n").at(-1)!)[1]!, evR.options))).toBe("r1");
    expect(id(R("sì", evR.options))).toBe("Sì a quale? Scrivimi «sì» e il campo, tipo «sì Campo 1».");
    // conferme di annullamento: «sì #codice»
    const info = (c: string): ChatWidget => ({ type: "info", text: `Annullo la prenotazione #${c} (Campo 1).` });
    const send = (i: string): ChatWidget => ({ type: "actions", actions: [act(i, "Annulla la prenotazione")] });
    const conf = renderForText("", [info("CC-1AAA"), send("a"), info("CC-2BBB"), send("b")], { a: pend("conflict_report", { yes: true }, { confirm: true }), b: pend("conflict_report", { yes: true }, { confirm: true }) });
    expect(id(R(quoted(conf.text.split("\n").at(-1)!)[0]!, conf.options))).toBe("a");
    expect(id(R("sì", conf.options))).toBe("Sì a quale? Scrivimi «sì» e il codice, tipo «sì #CC-1AAA».");
  });
});

describe("resolveOptionReply: ultime difese", () => {
  const rendered = (widgets: ChatWidget[], pending: Record<string, PendingAction>) => renderForText("", widgets, pending).options;
  const fresh = { reask: true, ageMs: 60_000 };
  const R = (txt: string, o: NumberedOption[], extra: object = {}) => resolveOptionReply(txt, o, { ...fresh, ...extra });
  const id = (r: ReturnType<typeof resolveOptionReply>) => (r?.kind === "pick" ? r.option.actionId : r?.kind === "reask" ? r.text : null);
  const cancelPair = () => rendered([{ type: "actions", actions: [act("y", "Annulla la prenotazione"), act("n", "No, la tengo")] }], { y: pend("p_booking_cancel", { yes: true }), n: pend("p_booking_keep", { no: true }) });

  it("puntini ASCII, lettere «strane», segni combinanti e faccine: mai eseguiti; «sì.», «ok.», «no.» e le forme normali sì", () => {
    const bad = ["sì...", "ok..", "va bene...", "no...", "...sì", "sì..", "ｓｉ", "sì ø", "ß", "sì²", "sì ①", "s̶ì̶", "sì -.-", "sì .-.", "sì :-", "sì :)", "no :)", "sì #", "sì ·", "sì )", "· sì", "sì,.", "sì!!"];
    for (const t of bad) {
      expect(R(t, cancelPair()), t).toBeNull();
      expect(isAffirmative(t, "Annulla la prenotazione"), t).toBe(false);
    }
    for (const t of ["sì.", "ok.", "Sì!", "sì,", "sì, grazie", "va bene.", "SÌ"]) expect(id(R(t, cancelPair())), t).toBe("y");
    expect(id(R("no.", cancelPair()))).toBe("n");
    expect(isAffirmative("sì, fino alle 22:00", "Sì, fino alle 22:00")).toBe(true);
    // un numero legacy con la parentesi resta valido
    const old: NumberedOption[] = [{ n: 1, actionId: "a", label: "x", yes: true }];
    expect(id(resolveOptionReply("1)", old, { ageMs: 0 }))).toBe("a");
  });

  it("«sì #CC-2BBB», «sì CC-2BBB» e «Olimpia · Campo 2» restano validi", () => {
    const info = (c: string): ChatWidget => ({ type: "info", text: `Annullo la prenotazione #${c} (Campo 1).` });
    const send = (i: string): ChatWidget => ({ type: "actions", actions: [act(i, "Annulla la prenotazione")] });
    const o = rendered([info("CC-1AAA"), send("a"), info("CC-2BBB"), send("b")], { a: pend("conflict_report", { yes: true }, { confirm: true }), b: pend("conflict_report", { yes: true }, { confirm: true }) });
    expect(id(R("sì #CC-2BBB", o))).toBe("b");
    expect(id(R("sì CC-2BBB", o))).toBe("b");
    const cards = rendered([searchCard("a", "Sporting"), searchCard("b", "Olimpia", "Campo 2")], searchPending("a", "b"));
    expect(id(R("Olimpia · Campo 2", cards))).toBe("y-b");
    expect(R("Olimpia ·", cards)).toBeNull();
  });

  it("un nome identico su due schede stampate (una prenotabile, una no) non è unico; «la prima» conta le schede stampate", () => {
    const unavailable: ChatWidget = { type: "result_card", state: "unavailable", title: "Olimpia", subtitle: "Calcetto 5", refs: { searchId: "s", structureId: "z" } } as ChatWidget;
    const o = rendered([searchCard("a", "Olimpia"), unavailable, searchCard("b", "Sporting")], searchPending("a", "b"));
    expect(R("olimpia", o, { reasked: true })).toBeNull();
    expect(id(R("sporting", o))).toBe("y-b");
    expect(id(R("la prima", o))).toBe("y-a"); // la prima scheda stampata è prenotabile
    expect(R("il secondo", o)).toBeNull(); // la seconda stampata non ha azioni
  });

  it("due «Annulla la prenotazione» del giocatore: l'esempio della chiusura è il codice e si risolve; mai un esempio vuoto", () => {
    const card = (code: string): ChatWidget => ({ type: "result_card", state: "booked", title: "Sporting · Campo 1", subtitle: "sab · 21:00–22:30", details: [`#${code}`, "€ 80"], refs: { bookingId: code } }) as ChatWidget;
    const acts = (i: string): ChatWidget => ({ type: "actions", actions: [act(`y${i}`, "Annulla la prenotazione"), act(`n${i}`, "No, la tengo")] });
    const r = renderForText("", [card("CC-1AAA"), acts("1"), card("CC-2BBB"), acts("2")], { y1: pend("p_booking_cancel", { yes: true }), n1: pend("p_booking_keep", { no: true }), y2: pend("p_booking_cancel", { yes: true }), n2: pend("p_booking_keep", { no: true }) });
    const last = r.text.split("\n").at(-1)!;
    expect(last).toBe("Quale annullo? Scrivimi sì e il codice, tipo «sì #CC-1AAA».");
    expect(last).not.toContain("«sì »");
    expect(id(R("sì CC-2BBB", r.options))).toBe("y2");
    expect(id(R("sì", r.options))).toBe("Sì a quale? Scrivimi «sì» e il codice, tipo «sì #CC-1AAA».");
    // senza un nome da mostrare non si stampa un esempio vuoto
    const bare: ChatWidget[] = [{ type: "actions", actions: [act("a", "Annulla la prenotazione")] }, { type: "actions", actions: [act("b", "Annulla la prenotazione")] }];
    const b = renderForText("", bare, { a: pend("p_booking_cancel", { yes: true }), b: pend("p_booking_cancel", { yes: true }) });
    expect(b.text).toBe("Quale annullo? Scrivimi «sì» e il codice.");
  });
});

describe("istruzioni e avvisi", () => {
  const ctx = { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "" };
  it("il modello non fa domande di conferma sue quando c'è la scheda del sistema (entrambi i ruoli)", () => {
    for (const role of ["player", "gestore"] as const) {
      const p = systemPrompt(brand, role, { ...ctx, channel: "whatsapp" });
      expect(p).toContain("NON fare una tua domanda di conferma");
      expect(p).toContain("la cui scheda di conferma È la domanda");
      expect(p).toContain("«proponiglielo», «annullala», «mandalo»");
    }
  });
  it("WhatsApp e Telegram: mai scelte numerate; la PWA non ha la regola", () => {
    expect(systemPrompt(brand, "player", { ...ctx, channel: "telegram" })).toContain("non numerare mai le scelte");
    expect(systemPrompt(brand, "gestore", { ...ctx, channel: "whatsapp" })).toContain("non numerare mai le scelte");
    expect(systemPrompt(brand, "player", { ...ctx, channel: "pwa" })).not.toContain("non numerare mai le scelte");
  });
  it("email: «Dimmi sì o no.» come riga intera diventa l'invito all'app, dentro la richiesta di spostamento resta", () => {
    const conflict = renderNotification("player.conflict", { bookingId: "b", code: "CC-7", alternatives: 2 }, brand).text;
    expect(emailTextOf(conflict)).toContain("Apri l'app per decidere.");
    const move = renderNotification("player.move_request", { bookingId: "b", code: "CC-7", counterpartName: "Sporting" }, brand).text;
    expect(emailTextOf(move)).toContain("Ti va bene? Dimmi sì o no. Finché non rispondi resta tutto com'è.");
  });
  it("prima persona: nessun avviso del giocatore nomina l'agente come soggetto", () => {
    const kinds = ["player.option_available", "player.search_exhausted", "player.conflict"] as const;
    for (const k of kinds) expect(renderNotification(k, { bookingId: "b", alternatives: 0 }, brand).text, k).not.toContain(brand.agentName);
    expect(renderNotification("player.option_available", {}, brand).text.split("\n")[0]).toBe("Ho trovato un campo libero!");
  });
});
