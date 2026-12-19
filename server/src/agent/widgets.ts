/**
 * Costruttori di widget e degradazione a testo per i canali che non li mostrano (Telegram/WhatsApp).
 * I testi sono quelli di copy.ts; nessun widget esce senza passare dallo schema condiviso.
 */
import type { ChatAction, ChatResultState, ChatWidget, FootballType, StructureItem } from "@cecampo/shared";
import { ChatWidgetSchema } from "@cecampo/shared";
import type { SearchPreview, SearchView } from "../domain";
import { env } from "../config/env";
import { dayLabel, euro, fieldCountLabel, hhmm, priceRange, slotLabel } from "./format";
import { CONFIRM_BY_REPLY, OPTION_REPLY } from "../channels/templates";
import { MOVE_DECLINE_CONFIRM_LABEL, NOTICE_LINE, copy } from "./copy";
import { noticePeriod, relevantNotices, searchFieldsKey, type NoticeContext, type NoticeMap } from "./notices";
import type { NumberedOption, PendingAction, RecapState } from "./state";
import type { TurnCtx } from "./turn";
import { cleanLines, quoteUntrusted } from "./untrusted";

export function validateWidgets(w: unknown[]): ChatWidget[] {
  return ChatWidgetSchema.array().parse(w);
}

export const sportLabel = (t: number | null | undefined) => (t ? `Calcetto ${t}` : "Calcetto");

type PreviewRow = SearchPreview["list"][number];

const listRow = (footballType: number | null | undefined, f: PreviewRow, i: number, tag: string | undefined) => ({
  indicator: String(i + 1).padStart(2, "0"),
  ...(footballType ? { visual: { footballType: footballType as FootballType, photoUrl: f.photoUrl } } : {}),
  title: f.structureName,
  subtitle: [tag, fieldCountLabel(f.fieldIds.length), priceRange(f.minPriceCents, f.maxPriceCents)].filter(Boolean).join(" · "),
});

type Availability = { availability: "closed" | "unavailable" | null; closedReason: string | null; unavailableReason?: string | null };

/** Etichetta di una struttura non scegliibile in quell'orario («Chiuso», «Chiuso · Ferie», «Non disponibile», «Non disponibile · Lavori al campo»); undefined se c'e' posto. */
export const availabilityStatus = (t: TurnCtx, a: Availability): string | undefined =>
  a.availability === "closed" ? (a.closedReason ? t.c.label.statusClosedReason(a.closedReason) : t.c.label.statusClosed) : a.availability === "unavailable" ? (a.unavailableReason ? t.c.label.statusUnavailableReason(a.unavailableReason) : t.c.label.statusUnavailable) : undefined;

/**
 * One structure card: «N campi · prezzo» (the first/alternative tag is the widget's `labels`, chosen live by position).
 * Con `status` (chiusa o non disponibile nello slot) la scheda non e' spuntata e il sottotitolo e' solo l'etichetta.
 */
export const structureItem = (footballType: number | null | undefined, f: { structureId: string; structureName: string; fieldIds: string[]; minPriceCents: number; maxPriceCents: number; photoUrl: string | null }, checked: boolean, status?: string): StructureItem => ({
  structureId: f.structureId,
  title: f.structureName,
  subtitle: status ?? [fieldCountLabel(f.fieldIds.length), priceRange(f.minPriceCents, f.maxPriceCents)].join(" · "),
  ...(footballType ? { visual: { footballType: footballType as FootballType, photoUrl: f.photoUrl } } : {}),
  checked: status ? false : checked,
  fieldIds: f.fieldIds,
  ...(status ? { status } : {}),
});

/** Step (a): le strutture del giocatore e le alternative del profilo, da includere o meno e da riordinare. */
export function structurePickerWidget(t: TurnCtx, p: SearchPreview, chosen: PreviewRow[], alternatives: PreviewRow[], askId: string): ChatWidget {
  const ft = p.criteria.footballType;
  const item = (f: PreviewRow, locked: boolean) => ({ ...structureItem(ft, f, true, availabilityStatus(t, f)), ...(locked ? { locked: true } : {}) });
  return {
    type: "structure_picker",
    title: t.c.text.alternativesQuestion,
    items: [...chosen.map((f, i) => item(f, i === 0)), ...alternatives.map((f) => item(f, false))],
    slot: { startAt: p.startAt.toISOString(), endAt: p.endAt.toISOString() },
    action: t.act(t.c.label.evaluateAlternatives, "primary", "alternatives_set", { askId }),
  };
}

/**
 * Step (b): modalità (casella «Prenotazione automatica») e conferma. Con `items` (PWA) la lista delle strutture e
 * modificabile sullo schermo; senza, `rows` e una lista in sola lettura.
 */
export function searchConfirmWidget(t: TurnCtx, p: SearchPreview, recap: RecapState, items?: StructureItem[]): ChatWidget {
  const c = t.c;
  const auto = recap.mode === "auto";
  const open = p.list.filter((f) => !f.availability);
  const unavailable = p.list.filter((f) => f.availability);
  // una sola struttura da cercare (nell'app le spuntate): è la prima scelta e si prenota da sola in ogni modalità, non c'è niente da scegliere
  const single = (items ? items.filter((it) => it.checked && !it.status) : open).length === 1;
  return {
    type: "search_confirm",
    recapId: recap.id,
    slot: { startAt: p.startAt.toISOString(), endAt: p.endAt.toISOString() },
    title: c.title.beforeLeaving,
    subtitle: `${slotLabel(p.startAt, p.endAt)} · ${sportLabel(p.criteria.footballType)} · 90 minuti${recap.profileName ? ` · ${c.text.profileLabel(recap.profileName)}` : ""}`,
    // canali di testo: prima le strutture con posto, numerate e col tag per posizione fra queste sole; le chiuse o non disponibili
    // seguono come `items` con la loro etichetta (senza spunta, senza avvisi)
    rows: items ? [] : open.map((f, i) => listRow(p.criteria.footballType, f, i, single ? undefined : i === 0 ? c.text.firstChoice : c.text.alternative)),
    ...(items
      ? {
          items,
          labels: { first: c.text.firstChoice, other: c.text.alternative, excluded: c.text.excluded },
          hint: c.text.structuresHint,
        }
      : unavailable.length > 0
        ? { items: unavailable.map((f) => structureItem(p.criteria.footballType, f, false, availabilityStatus(t, f))) }
        : {}),
    checkbox: { label: c.label.automaticBooking, checked: auto, editable: true },
    statement: `${single ? c.text.bookingSingle : auto ? c.text.bookingAuto : c.text.bookingManual} ${c.text.isOk}`,
    action: t.act(c.label.startSearch, "primary", "authorize_search", { recapId: recap.id }, { yes: true }),
  };
}

/** UC01 stato 2: accesso incompleto. */
export function completeAccessWidgets(t: TurnCtx, missing: Array<"email" | "phone" | "identity">): ChatWidget[] {
  const labels = { email: "email", phone: "telefono", identity: "identità" } as const;
  return [
    {
      type: "result_card",
      state: "pending",
      title: t.c.title.completeAccess,
      subtitle: `Da verificare: ${missing.map((m) => labels[m]).join(", ")}`,
      refs: { access: true },
    },
    { type: "actions", access: true, actions: [t.navAction(t.c.label.completeAccess, "/account/verifiche", "primary")] },
  ];
}

/** Titolo e destinazione della scheda di accesso: servono a riconoscere quelle salvate prima del marcatore. */
const ACCESS_TARGET = "/account/verifiche";

export const hasAccessWidget = (widgets: ChatWidget[]): boolean => widgets.some((w) => (w.type === "result_card" && w.refs?.access === true) || (w.type === "actions" && w.access === true));

/** Marca come «accesso» le schede di completamento accesso salvate prima del marcatore (titolo e azione di navigazione). */
export function markLegacyAccessWidgets(widgets: ChatWidget[], accessTitle: string): ChatWidget[] {
  if (hasAccessWidget(widgets)) return widgets;
  const i = widgets.findIndex((w) => w.type === "result_card" && w.title === accessTitle);
  if (i < 0) return widgets;
  const next = widgets[i + 1];
  const navs = next?.type === "actions" && next.actions.some((a) => a.action.type === "navigate" && a.action.target === ACCESS_TARGET);
  if (!navs) return widgets;
  return widgets.map((w, k) => (k === i && w.type === "result_card" ? { ...w, refs: { ...w.refs, access: true as const } } : k === i + 1 && w.type === "actions" ? { ...w, access: true as const } : w));
}

/**
 * Cronologia PWA: toglie i pulsanti che non si possono più usare, resta il testo.
 * - `command`: vivo solo se l'id è ancora in `pending` (le azioni di comando nascono tutte da `t.act`, che lo registra);
 * - `text` / `client`: vivi solo finché l'utente non ha scritto dopo il messaggio (`moved` = c'è già un messaggio più recente, pagina precedente);
 * - `navigate`: resta sempre, è un link.
 * Un widget `actions` senza più pulsanti sparisce; un selettore senza azione (`action` omessa) il client lo mostra in sola lettura.
 */
export function pruneSpentActions<M extends { role: string; widgets: ChatWidget[] }>(messages: M[], pending: Record<string, unknown>, moved = false): M[] {
  // indice dell'ultimo messaggio dell'utente: i suggerimenti dei messaggi precedenti sono superati
  let lastUser = -1;
  messages.forEach((m, i) => {
    if (m.role === "user") lastUser = i;
  });
  return messages.map((m, i) => {
    if (!m.widgets.length) return m;
    const answered = moved || lastUser > i;
    const alive = (a: ChatAction): boolean => (a.action.type === "navigate" ? true : a.action.type === "command" ? Object.prototype.hasOwnProperty.call(pending, a.id) : !answered);
    const keep = (list: ChatAction[]) => list.filter(alive);
    const widgets: ChatWidget[] = [];
    for (const w of m.widgets) {
      switch (w.type) {
        case "actions": {
          const actions = keep(w.actions);
          if (actions.length) widgets.push({ ...w, actions });
          break;
        }
        case "result_card": {
          if (!w.actions) {
            widgets.push(w);
            break;
          }
          const actions = keep(w.actions);
          // il campo del motivo serve solo finché c'è un pulsante di comando da premere: poi la scheda resta in sola lettura
          if (w.noteInput && !actions.some((a) => a.action.type === "command")) {
            const { noteInput: _spent, ...rest } = w;
            widgets.push({ ...rest, actions });
          } else widgets.push({ ...w, actions });
          break;
        }
        case "transcript":
        case "interval_picker":
          widgets.push({ ...w, actions: keep(w.actions) });
          break;
        case "recap": {
          const options = keep(w.mode.options);
          widgets.push({ ...w, actions: keep(w.actions), mode: options.length === w.mode.options.length ? w.mode : { ...w.mode, editable: false } });
          break;
        }
        // l'azione resta nel widget (le app in cache la richiedono nello schema): `spent` dice all'app di nasconderla
        case "structure_picker":
          widgets.push(alive(w.action) ? w : { ...w, spent: true });
          break;
        case "search_confirm":
          widgets.push(alive(w.action) ? w : { ...w, spent: true, editable: false, checkbox: { ...w.checkbox, editable: false } });
          break;
        default:
          widgets.push(w);
      }
    }
    return { ...m, widgets };
  });
}

const optionState = (s: string): ChatResultState =>
  s === "available" || s === "booked" || s === "unavailable" || s === "lost" || s === "external" || s === "pending" || s === "declined" ? s : "unavailable";

/** UC05 «Risultati progressivi»: una scheda per opzione. */
export function searchWidgets(t: TurnCtx, s: SearchView, opts: { only?: string; hidePending?: boolean } = {}): ChatWidget[] {
  const out: ChatWidget[] = [];
  const manual = s.mode === "manual";
  // a search closed without availability says so instead of the mode and day
  const head = s.status === "NO_AVAILABILITY" ? t.c.title.noAvailability : `${manual ? t.c.label.manual : t.c.label.automatic} · ${dayLabel(s.startAt)} · ${hhmm(s.startAt)}`;
  // `only` (optionId): the single card of a notice, without the search header
  if (!opts.only) out.push({ type: "info", text: head });
  for (const o of s.options) {
    if (opts.only && o.optionId !== opts.only) continue;
    // Telegram (D70): le opzioni in attesa le mostra il messaggio di stato, non le schede
    if (opts.hidePending && o.state === "pending") continue;
    const state = optionState(o.state);
    const actions: ChatAction[] = [];
    if (state === "available" && o.optionId && s.status === "OPTIONS_AVAILABLE") {
      actions.push(
        t.act(t.c.label.yesBook, "primary", "option_accept", { searchId: s.id, optionId: o.optionId! }, { yes: true }),
        t.act(t.c.label.noContinue, "ghost", "option_decline", { searchId: s.id, optionId: o.optionId! }, { no: true }),
      );
    }
    const slot = o.alternativeTo ? [slotLabel(o.startAt, o.endAt)] : [];
    const range = o.priceCents != null ? [] : [priceRange(o.priceMinCents, o.priceMaxCents)];
    out.push({
      type: "result_card",
      state,
      title: o.structureName,
      // until a field is assigned the card shows the format, then the field
      subtitle: [o.fieldName ?? sportLabel(o.footballType), state === "available" ? t.c.text.notReserved : undefined].filter(Boolean).join(" · "),
      // a range while no field is assigned: the single price only when it is known
      ...(o.priceCents != null ? { priceCents: o.priceCents } : {}),
      ...(slot.length || range.length ? { details: [...slot, ...range] } : {}),
      ...(o.alternativeTo ? { alternative: t.c.text.alternativeTime(hhmm(o.alternativeTo)) } : {}),
      visual: { footballType: o.footballType as FootballType, photoUrl: o.photoUrl },
      ...(o.outcome === "closed"
        ? { statusLabel: o.closedReason ? t.c.label.statusClosedReason(o.closedReason) : t.c.label.statusClosed }
        : (o.state === "unavailable" || o.state === "external") && o.unavailableReason
          ? { statusLabel: t.c.label.statusUnavailableReason(o.unavailableReason) }
          : {}),
      refs: { searchId: s.id, structureId: o.structureId, ...(o.optionId ? { optionId: o.optionId } : {}), ...(o.fieldId ? { fieldId: o.fieldId } : {}) },
      ...(actions.length ? { actions } : {}),
    });
  }
  return out;
}

export function bookingCard(
  t: TurnCtx,
  b: { id: string; code: string; fieldName: string; structureName: string; structureId?: string; fieldId?: string; startAt: Date; endAt: Date; priceCents: number; status: string },
  /** Esito dell'avviso: etichetta di stato, motivo e domanda sotto la scheda. */
  extra: { statusLabel?: string; note?: string; question?: string } = {},
): ChatWidget {
  const conflict = b.status === "CONFLICT_REPORTED";
  return {
    type: "result_card",
    state: conflict ? "conflict" : b.status === "BOOKED" ? "booked" : "unavailable",
    title: `${b.structureName} · ${b.fieldName}`,
    subtitle: slotLabel(b.startAt, b.endAt),
    details: [`#${b.code}`, euro(b.priceCents)],
    priceCents: b.priceCents,
    ...(b.status === "CANCELLED" ? { statusLabel: t.c.label.statusCancelled } : {}),
    ...extra,
    startsAt: b.startAt.toISOString(),
    endsAt: b.endAt.toISOString(),
    refs: { bookingId: b.id, ...(b.structureId ? { structureId: b.structureId } : {}), ...(b.fieldId ? { fieldId: b.fieldId } : {}) },
  };
}

/** Stati della scheda che mostrano gli avvisi attivi (come nell'app: non su non disponibile, persa, rifiutata, esterna). */
const NOTICE_STATES = new Set<ChatResultState>(["pending", "available", "booked", "conflict"]);

/** Righe degli avvisi di una struttura, al massimo `cap`; il resto in una riga sola. Testo compattato, mai tagliato. */
function noticeLines(notices: NoticeMap | undefined, structureId: string | undefined, fieldIds: readonly string[] | null, cap: number, slot?: { startAt: Date | string; endAt: Date | string } | null): string[] {
  if (!notices || !structureId) return [];
  const list = relevantNotices(notices.get(structureId), fieldIds, slot);
  const compact = (s: string) => s.replace(/\s+/g, " ").trim();
  const lines = list.slice(0, cap).map((n) => {
    const period = noticePeriod(n);
    return n.fieldName ? NOTICE_LINE.field(n.fieldName, compact(n.text), period) : NOTICE_LINE.structure(compact(n.text), period);
  });
  if (list.length > cap) lines.push(NOTICE_LINE.more(list.length - cap));
  return lines;
}

/**
 * Le stesse schede per la memoria del modello: i campi che possono portare testo di un altro utente (nomi, motivi, avvisi) fra ⟦ e ⟧,
 * come nel resto del contesto; le frasi nostre solo ripulite. Ciò che la persona legge non passa di qui.
 */
export function widgetsForModel(widgets: ChatWidget[], pending: Record<string, PendingAction>): ChatWidget[] {
  const q = <T extends string | undefined>(s: T): T => (s === undefined ? s : quoteUntrusted(s)) as T;
  const row = <T extends { title: string; subtitle?: string }>(r: T): T => ({ ...r, title: q(r.title), subtitle: q(r.subtitle) });
  const item = (it: StructureItem) => ({ ...row(it), status: q(it.status) });
  return widgets.map((w): ChatWidget => {
    switch (w.type) {
      case "result_card":
        return {
          ...row(w),
          // il nome della scheda si ricava prima di segnare i pezzi; il codice (#…) resta leggibile a chi compone il testo
          hint: q(cardHintOf(w, pending)),
          details: w.details?.map((d) => (/^#[A-Za-z0-9][\w-]*$/.test(d) ? d : q(d))),
          note: q(w.note),
          ...(w.impact ? { impact: { ...w.impact, rows: w.impact.rows?.map(q) } } : {}),
        };
      case "recap":
      case "rows":
        return { ...w, rows: w.rows.map(row) };
      case "structure_picker":
        return { ...w, items: w.items.map(item) };
      case "search_confirm":
        return { ...w, rows: w.rows.map(row), items: w.items?.map(item) };
      case "fields":
        return { ...w, items: w.items.map((i) => ({ ...i, value: q(i.value) })) };
      case "timeline":
        return { ...w, items: w.items.map(row) };
      case "info":
        return { ...w, text: cleanLines(w.text) };
      default:
        return w;
    }
  });
}

/** Gli avvisi delle strutture con testo e campo segnati, per la memoria del modello. */
export const noticesForModel = (n: NoticeContext | undefined): NoticeContext | undefined =>
  n && {
    ...n,
    byStructure: new Map([...n.byStructure].map(([id, list]) => [id, list.map((x) => ({ ...x, text: quoteUntrusted(x.text), fieldName: x.fieldName ? quoteUntrusted(x.fieldName) : x.fieldName }))])),
  };

/** Chiusure dei messaggi di testo: la domanda e come si risponde, a parole (D37). Nessun numero. */
const CLOSING = {
  yesNo: "Dimmi sì o no.",
  confirm: CONFIRM_BY_REPLY,
  pair: {
    option_accept: OPTION_REPLY,
    search_stop: "Fermo la ricerca e ne preparo una nuova? Dimmi sì, oppure no e tengo quella di adesso.",
    p_booking_cancel: "La annullo? Dimmi sì, oppure no e resta com'è.",
    p_move_answer: "Ti va bene? Dimmi sì o no.",
    g_move_answer: "Ti va bene? Dimmi sì o no.",
    p_move_send: "La mando? Dimmi sì o no.",
    g_move_send: "La mando? Dimmi sì o no.",
    g_note_send: "Confermi? Dimmi sì o no.",
    delegation_confirm: "Confermi? Dimmi sì o no.",
    closure_confirm: "Confermi? Dimmi sì o no.",
    check_no_confirm: "Confermi? Dimmi sì o no.",
    closure_reopen: "Rendo disponibile la struttura? Dimmi sì, oppure no se è un altro evento.",
    check_answer: "È libero? Dimmi sì o no.",
    external_release: "Lo libero? Dimmi sì, oppure no se è un altro.",
    external_confirm: "Va bene così? Dimmi sì, oppure scrivimi fino a che ora.",
    alt_accept: "Ti va bene? Dimmi sì e ti sposto lì, oppure no e annullo la prenotazione.",
  } as Record<string, string>,
  several: {
    option_accept: (h: string) => `Quale prenotiamo? Scrivimi il nome, tipo «${h}». Se non ti va nessuno dimmi no e continuo a cercare.`,
    alt_accept: (h: string) => `Quale ti va? Scrivimi il nome, tipo «${h}». Se non ti va nessuna dimmi no e annullo la prenotazione.`,
    check_answer: (h: string) => `Quali sono liberi? Scrivimi il campo, tipo «${h}», e se è libero o occupato.`,
    closure_reopen: (h: string) => `Quale rendo disponibile? Scrivimi «sì» e il nome, tipo «sì ${h}».`,
    external_release: (h: string) => `Quale libero? Scrivimi «sì» e il campo, tipo «sì ${h}».`,
    conflict_report: (h: string) => `Quale annullo? Scrivimi sì e il codice, tipo «sì ${h}».`,
    p_booking_cancel: (h: string) => `Quale annullo? Scrivimi sì e il codice, tipo «sì ${h}».`,
  } as Record<string, (h: string) => string>,
  which: "Dimmi quale.",
  reason: "Qual è il motivo? Scrivimelo.",
  suggestion: "Quale intendi? Scrivimelo, basta la via.",
  order: "Sono in ordine di preferenza.",
  picker: "Dimmi sì, no, oppure quali togliere.",
  whichBooking: "Quale? Scrivimi il codice, oppure il campo e il giorno.",
  modeSingle: "Dimmi sì e parto.",
  modeManual: "Dimmi sì e parto. Se preferisci che prenoti subito anche le altre, scrivimi «automatica».",
  modeAuto: "Dimmi sì e parto. Se per le altre preferisci decidere tu, scrivimi «manuale».",
  recap: "Dimmi sì e parto, oppure scrivimi «automatica» o «manuale» per cambiare.",
};

/** Il «sì» / «no» di un'azione: i flag salvati, oppure quello del comando quando la scheda ne ha piu d'una e l'azione non e marcata (verifiche, eventi, alternative). */
const polarityOf = (p: PendingAction | undefined): "yes" | "no" | undefined => {
  if (p?.yes) return "yes";
  if (p?.no) return "no";
  if (!p) return undefined;
  if (p.command === "check_answer") return p.args.answer === "yes" ? "yes" : p.args.answer === "no" ? "no" : undefined;
  if (p.command === "alt_accept" || p.command === "external_release" || p.command === "closure_reopen") return "yes";
  if (p.command === "external_other") return "no";
  return undefined;
};

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
/** Un indicatore numerico («01») diventa un punto elenco; un codice («CC-7K4M») resta. */
const bulletOf = (indicator: string | undefined, fallback: string): string => (indicator && !/^\d+$/.test(indicator) ? indicator : fallback);

/** Una scheda con azioni: il nome con cui si sceglie e le sue opzioni. */
interface Card {
  hint: string;
  time?: string;
  opts: NumberedOption[];
}

const hhmmIn = (s: string | undefined): string | undefined => s?.match(/\b\d{1,2}[:.]\d{2}\b/)?.[0];

/** Il nome con cui si sceglie una scheda: «Struttura · Campo» (il campo solo se e noto), per i gestori il campo; mai prezzo, stato o codici. */
function cardHintOf(w: Extract<ChatWidget, { type: "result_card" }>, pending: Record<string, PendingAction>): string | undefined {
  if (w.hint) return w.hint;
  const cmds = new Set((w.actions ?? []).map((a) => pending[a.id]?.command));
  if (cmds.has("check_answer") || cmds.has("external_release") || cmds.has("closure_reopen") || cmds.has("external_other") || w.refs?.checkId || w.refs?.eventId) return w.title;
  if (cmds.has("option_accept") || cmds.has("option_decline") || w.refs?.searchId) return [w.title, w.refs?.fieldId ? w.subtitle?.split(" · ")[0] : undefined].filter(Boolean).join(" · ");
  return undefined;
}

/**
 * Degradazione a testo (Telegram/WhatsApp): righe, un punto elenco per le scelte senza sì/no e una chiusura che dice come rispondere A PAROLE (D37).
 * Restituisce il testo da inviare e le scelte da ricordare: `n` resta nelle scelte ma non si stampa mai (serve solo ai messaggi gia consegnati con i numeri).
 * `notices`: avvisi attivi delle strutture dei widget (e campi candidati delle ricerche), letti una volta sola dal chiamante (`prefetchNotices`); i widget non li portano.
 */
export function renderForText(
  text: string,
  widgets: ChatWidget[],
  pending: Record<string, PendingAction>,
  notices?: NoticeContext,
): { text: string; options: NumberedOption[] } {
  const lines: string[] = [];
  const options: NumberedOption[] = [];
  const cards: Card[] = [];
  /** Schede stampate (con o senza azioni): gli ordinali contano su queste, nell'ordine in cui si leggono. */
  const printedCards: Array<{ hint: string; card?: Card }> = [];
  /** Ultimo testo informativo: porta il codice della prenotazione delle conferme che non hanno una scheda. */
  let lastInfo = "";
  const numbered = () => options.filter((o) => !o.silent).length;
  /** `silent`: l'azione si conferma con «sì» ma non e stampata. `card`: la scheda a cui appartiene (si sceglie per nome). */
  const push = (acts: ChatAction[] | undefined, silent = false, card?: Card, cardIdx?: number) => {
    for (const a of acts ?? []) {
      if (a.action.type === "navigate" || a.action.type === "client") continue;
      const p = pending[a.id];
      const pol = polarityOf(p);
      const o: NumberedOption = {
        n: silent ? 0 : numbered() + 1,
        ...(silent ? { silent: true as const } : {}),
        actionId: a.id,
        label: a.label,
        ...(pol === "yes" ? { yes: true } : {}),
        ...(pol === "no" ? { no: true } : {}),
        ...(p?.args.series === "from" ? { series: true as const } : {}),
        ...(a.action.type === "text" ? { text: a.action.text, command: "text" } : {}),
        ...(p ? { command: p.command } : {}),
        ...(cardIdx !== undefined ? { card: cardIdx } : {}),
      };
      options.push(o);
      card?.opts.push(o);
    }
  };
  // i collegamenti interni dell'app `[etichetta](/percorso)` sui canali di testo restano la sola etichetta
  const plain = text.replace(/\[([^\]\n]+)\]\((\/(?!\/)[^)\s]*)\)/g, "$1");
  if (plain.trim()) lines.push(plain.trim());
  for (const w of widgets) {
    switch (w.type) {
      case "result_card": {
        const bits = [w.title, w.subtitle, ...(w.details ?? []), w.priceCents != null ? euro(w.priceCents) : undefined, w.statusLabel].filter(Boolean);
        lines.push(`• ${bits.join(" · ")}`);
        if (w.alternative) lines.push(w.alternative);
        const ended = w.endsAt !== undefined && Date.parse(w.endsAt) <= Date.now();
        if (NOTICE_STATES.has(w.state) && !ended) {
          const r = w.refs;
          const fieldIds = r?.fieldId ? [r.fieldId] : r?.searchId && r.structureId ? (notices?.searchFields.get(searchFieldsKey(r.searchId, r.structureId)) ?? null) : null;
          const slot =
            r?.searchId && r.structureId
              ? (notices?.searchSlots?.get(searchFieldsKey(r.searchId, r.structureId)) ?? null)
              : w.startsAt && w.endsAt
                ? { startAt: w.startsAt, endAt: w.endsAt }
                : null;
          lines.push(...noticeLines(notices?.byStructure, r?.structureId, fieldIds, 3, slot));
        }
        if (w.note) lines.push(w.note);
        if (w.question) lines.push(w.question);
        // le conseguenze della conferma stanno nella scheda: sui canali di testo si leggono dopo la domanda, come l'info che le ripete
        if (w.impact) {
          const impactText = [w.impact.title, ...(w.impact.rows ?? []), ...(w.impact.foot ? [w.impact.foot] : [])].join("\n");
          lines.push(impactText);
          lastInfo = impactText;
        }
        // il codice della prenotazione della scheda: nomina le conferme che le seguono (due «Annulla la prenotazione»)
        const detailCode = (w.details ?? []).find((d) => /^#[A-Za-z0-9]/.test(d));
        if (detailCode) lastInfo = detailCode;
        // una conferma con le conseguenze nella scheda si nomina dal codice della prenotazione, come quando i pulsanti erano a parte
        const impactCode = w.impact && w.actions?.some((a) => polarityOf(pending[a.id]) === "yes") ? lastInfo.match(/#[A-Za-z0-9][\w-]*/)?.[0] : undefined;
        const hint = w.actions?.length ? (cardHintOf(w, pending) ?? impactCode) : undefined;
        const card: Card | undefined = hint ? { hint, time: hhmmIn(w.subtitle), opts: [] } : undefined;
        if (card) cards.push(card);
        const isPrinted = !!(w.hint || w.refs?.searchId || w.refs?.checkId || w.refs?.eventId);
        push(w.actions, false, card, isPrinted ? printedCards.length : undefined);
        if (isPrinted) printedCards.push({ hint: cardHintOf(w, pending) ?? "", ...(card ? { card } : {}) });
        break;
      }
      case "recap":
        lines.push(`${w.title}: ${w.subtitle}`);
        lines.push(`${w.mode.question} Adesso è ${w.mode.value === "auto" ? "automatica" : "manuale"}: ${w.mode.description}`);
        for (const r of w.rows) lines.push(`${bulletOf(r.indicator, "•")} ${r.title}${r.subtitle ? ` (${r.subtitle})` : ""}`);
        if (w.infoNote) lines.push(w.infoNote);
        // il sì conferma, la modalita si cambia scrivendola: le opzioni della modalita non si stampano
        push(w.actions, true);
        lines.push(CLOSING.recap);
        break;
      case "structure_picker":
        lines.push(w.title);
        for (const it of w.items) {
          lines.push(`• ${it.title}${it.subtitle ? ` (${it.subtitle})` : ""}`);
          if (!it.status) lines.push(...noticeLines(notices?.byStructure, it.structureId, it.fieldIds ?? null, 2, w.slot));
        }
        lines.push(CLOSING.order, "", CLOSING.picker);
        break;
      case "search_confirm": {
        if (w.title || w.subtitle) lines.push([w.title, w.subtitle].filter(Boolean).join(": "));
        let listed = 0;
        if (w.items) {
          // only what will be searched, in order: the first checked is the effective first choice
          const chosen = w.items.filter((it) => it.checked && !it.status);
          chosen.forEach((it, i) => {
            const tag = w.labels && chosen.length > 1 ? (i === 0 ? w.labels.first : w.labels.other) : undefined;
            const sub = [tag, it.subtitle].filter(Boolean).join(" · ");
            lines.push(`• ${it.title}${sub ? ` (${sub})` : ""}`);
            listed++;
            lines.push(...noticeLines(notices?.byStructure, it.structureId, it.fieldIds ?? null, 2, w.slot));
          });
        }
        for (const r of w.rows) {
          lines.push(`${bulletOf(r.indicator, "•")} ${r.title}${r.subtitle ? ` (${r.subtitle})` : ""}`);
          listed++;
        }
        // le strutture senza posto in quell'orario: una riga con l'etichetta, senza avvisi e fuori dal conteggio dell'ordine
        const unavailable = (w.items ?? []).filter((it) => !!it.status);
        for (const it of unavailable) lines.push(`• ${it.title} (${it.status})`);
        // nessuna struttura con posto: niente conferma, si chiede un altro orario
        if (unavailable.length > 0 && w.rows.length === 0 && (w.items ?? []).every((it) => !!it.status)) {
          lines.push(copy().text.allUnavailable);
          break;
        }
        if (listed >= 3) lines.push(CLOSING.order);
        lines.push(w.statement, listed === 1 ? CLOSING.modeSingle : w.checkbox.checked ? CLOSING.modeAuto : CLOSING.modeManual);
        push([w.action], true);
        break;
      }
      case "rows":
        if (w.title) lines.push(w.title);
        for (const r of w.rows) lines.push(`${bulletOf(r.indicator, "•")} ${r.title}${r.subtitle ? ` — ${r.subtitle}` : ""}`);
        if (w.title && w.title === copy().text.whichBooking) lines.push(CLOSING.whichBooking);
        break;
      case "fields":
        for (const i of w.items) lines.push(`${i.label}: ${i.value}`);
        break;
      case "info":
        // la scheda che segue porta questo testo in `impact`: lo stampa lei, dopo la sua domanda
        if (w.inCard) break;
        lines.push(w.text);
        lastInfo = w.text;
        break;
      case "transcript":
        lines.push(`${w.label}: ${w.text}`);
        push(w.actions);
        break;
      case "interval_picker":
        lines.push(`${w.title}: ${w.subtitle}`);
        lines.push("Scrivimi l’intervallo realmente occupato e il motivo.");
        break;
      case "timeline":
        if (w.title) lines.push(w.title);
        for (const i of w.items) lines.push(`${i.time} · ${i.title}${i.subtitle ? ` — ${i.subtitle}` : ""}`);
        break;
      case "actions":
        // sui canali di testo il pulsante di navigazione dell'accesso diventa il collegamento
        if (w.access) for (const a of w.actions) if (a.action.type === "navigate") lines.push(`${a.label}: ${env.WEB_BASE_URL.replace(/\/$/, "")}${a.action.target}`);
        {
          // una conferma senza scheda (due «Annulla la prenotazione» nello stesso messaggio): si nomina dal codice della prenotazione che la precede
          const code = lastInfo.match(/#[A-Za-z0-9][\w-]*/)?.[0];
          const confirms = w.actions.filter((a) => polarityOf(pending[a.id]) === "yes");
          const card: Card | undefined = code && confirms.length > 0 ? { hint: code, opts: [] } : undefined;
          if (card) cards.push(card);
          push(w.actions, false, card);
        }
        break;
    }
  }
  // due schede con lo stesso nome si distinguono dall'ora
  for (const c of cards) {
    const same = cards.filter((x) => x.hint === c.hint).length > 1;
    const hint = same && c.time ? `${c.hint} delle ${c.time}` : c.hint;
    for (const o of c.opts) o.hint = hint;
  }
  // i nomi di tutte le schede stampate, con l'ora dove serve a distinguerle (anche quelle senza azioni: contano per l'unicita di un nome)
  const printedHints = printedCards.map((pc) => pc.card?.opts[0]?.hint ?? pc.hint);
  for (const o of options) if (o.card !== undefined) o.printed = printedHints;
  const closing = closingOf(options.filter((o) => !o.silent));
  if (closing.length > 0) lines.push("", ...closing);
  return { text: lines.join("\n").trim(), options };
}

/** Le righe finali: l'elenco puntato delle scelte (se non c'e un sì/no) e la frase che dice come rispondere. */
function closingOf(shown: NumberedOption[]): string[] {
  if (shown.length === 0) return [];
  const yes = shown.filter((o) => o.yes);
  const no = shown.filter((o) => o.no);
  const yesCmd = yes[0]?.command ?? "";
  // un'azione senza sì né no con lo stesso comando del «sì» (es. «Conferma occupazione esterna») lo ripete: non si stampa
  const rest = shown.filter((o) => !o.yes && !o.no && !(yes.length > 0 && o.command === yesCmd));
  const texts = shown.filter((o) => o.text !== undefined);
  if (texts.length > 0) return [...texts.map((o) => `• ${o.label}`), CLOSING.suggestion];
  if (yes.length >= 2) {
    const several = CLOSING.several[yesCmd];
    const hint = yes[0]!.hint ?? "";
    // senza un nome da mostrare come esempio non si stampa un esempio vuoto
    if (!hint) return [yesCmd === "conflict_report" || yesCmd === "p_booking_cancel" || yesCmd === "external_release" ? "Quale annullo? Scrivimi «sì» e il codice." : "Quale? Scrivimi il nome."];
    return [several ? several(hint) : CLOSING.yesNo];
  }
  // la domanda «… Confermi?» del rifiuto che annulla si chiude da sola
  if (yes.length === 1 && no.length === 0 && rest.length === 0 && yes[0]!.label === MOVE_DECLINE_CONFIRM_LABEL) return [];
  if (yes.length === 1) {
    const closing = no.length === 0 && rest.length === 0 ? CLOSING.confirm : (CLOSING.pair[yesCmd] ?? CLOSING.yesNo);
    // altre azioni oltre al sì (e al no): non si nascondono, si elencano perché si possano nominare
    return [...(yes[0]!.series ? [`• ${yes[0]!.label}`] : []), ...(no.length === 0 ? rest : []).map((o) => `• ${o.label}`), closing];
  }
  if (rest.length === 0) return no.length > 0 ? [`Per andare avanti scrivimi «${lowerFirst(no[0]!.label)}».`] : [];
  if (rest.length === 1 && no.length === 0) return [`Per andare avanti scrivimi «${lowerFirst(rest[0]!.label)}».`];
  const reasons = rest.every((o) => o.command === "conflict_report");
  return [...rest.map((o) => `• ${o.label}`), reasons ? CLOSING.reason : CLOSING.which];
}
