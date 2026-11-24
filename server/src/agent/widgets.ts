/**
 * Costruttori di widget e degradazione a testo per i canali che non li mostrano (Telegram/WhatsApp).
 * I testi sono quelli di copy.ts; nessun widget esce senza passare dallo schema condiviso.
 */
import type { ChatAction, ChatResultState, ChatWidget, FootballType, StructureItem } from "@cecampo/shared";
import { ChatWidgetSchema } from "@cecampo/shared";
import type { SearchPreview, SearchView } from "../domain";
import { env } from "../config/env";
import { dayLabel, euro, fieldCountLabel, hhmm, priceRange, slotLabel } from "./format";
import { NOTICE_LINE } from "./copy";
import { relevantNotices, searchFieldsKey, type NoticeContext, type NoticeMap } from "./notices";
import type { NumberedOption, PendingAction, RecapState } from "./state";
import type { TurnCtx } from "./turn";

export function validateWidgets(w: unknown[]): ChatWidget[] {
  return ChatWidgetSchema.array().parse(w);
}

const sportLabel = (t: number | null | undefined) => (t ? `Calcetto ${t}` : "Calcetto");

type PreviewRow = SearchPreview["list"][number];

const listRow = (footballType: number | null | undefined, f: PreviewRow, i: number, tag: string) => ({
  indicator: String(i + 1).padStart(2, "0"),
  ...(footballType ? { visual: { footballType: footballType as FootballType, photoUrl: f.photoUrl } } : {}),
  title: f.structureName,
  subtitle: [tag, fieldCountLabel(f.fieldIds.length), priceRange(f.minPriceCents, f.maxPriceCents)].join(" · "),
});

/** One structure card: «N campi · prezzo» (the first/alternative tag is the widget's `labels`, chosen live by position). */
export const structureItem = (footballType: number | null | undefined, f: { structureId: string; structureName: string; fieldIds: string[]; minPriceCents: number; maxPriceCents: number; photoUrl: string | null }, checked: boolean): StructureItem => ({
  structureId: f.structureId,
  title: f.structureName,
  subtitle: [fieldCountLabel(f.fieldIds.length), priceRange(f.minPriceCents, f.maxPriceCents)].join(" · "),
  ...(footballType ? { visual: { footballType: footballType as FootballType, photoUrl: f.photoUrl } } : {}),
  checked,
  fieldIds: f.fieldIds,
});

/** Step (a): le strutture del giocatore e le alternative del profilo, da includere o meno e da riordinare. */
export function structurePickerWidget(t: TurnCtx, p: SearchPreview, chosen: PreviewRow[], alternatives: PreviewRow[], askId: string): ChatWidget {
  const ft = p.criteria.footballType;
  const item = (f: PreviewRow, locked: boolean) => ({ ...structureItem(ft, f, true), ...(locked ? { locked: true } : {}) });
  return {
    type: "structure_picker",
    title: t.c.text.alternativesQuestion,
    items: [...chosen.map((f, i) => item(f, i === 0)), ...alternatives.map((f) => item(f, false))],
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
  return {
    type: "search_confirm",
    recapId: recap.id,
    title: c.title.beforeLeaving,
    subtitle: `${slotLabel(p.startAt, p.endAt)} · ${sportLabel(p.criteria.footballType)} · 90 minuti`,
    rows: items ? [] : p.list.map((f, i) => listRow(p.criteria.footballType, f, i, i === 0 ? c.text.firstChoice : c.text.alternative)),
    ...(items
      ? {
          items,
          labels: { first: c.text.firstChoice, other: c.text.alternative, excluded: c.text.excluded },
          hint: c.text.structuresHint,
        }
      : {}),
    checkbox: { label: c.label.automaticBooking, checked: auto, editable: true },
    statement: `${auto ? c.text.bookingAuto : c.text.bookingManual} ${c.text.isOk}`,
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

const optionState = (s: string): ChatResultState =>
  s === "available" || s === "booked" || s === "unavailable" || s === "lost" || s === "external" || s === "pending" || s === "declined" ? s : "unavailable";

/** UC05 «Risultati progressivi»: una scheda per opzione. */
export function searchWidgets(t: TurnCtx, s: SearchView, opts: { only?: string } = {}): ChatWidget[] {
  const out: ChatWidget[] = [];
  const manual = s.mode === "manual";
  // a search closed without availability says so instead of the mode and day
  const head = s.status === "NO_AVAILABILITY" ? t.c.title.noAvailability : `${manual ? t.c.label.manual : t.c.label.automatic} · ${dayLabel(s.startAt)} · ${hhmm(s.startAt)}`;
  // `only` (optionId): the single card of a notice, without the search header
  if (!opts.only) out.push({ type: "info", text: head });
  for (const o of s.options) {
    if (opts.only && o.optionId !== opts.only) continue;
    const state = optionState(o.state);
    const actions: ChatAction[] = [];
    if (state === "available" && o.optionId && s.status === "OPTIONS_AVAILABLE") {
      actions.push(
        t.act(t.c.label.yesBook, "primary", "option_accept", { searchId: s.id, optionId: o.optionId! }, { yes: true }),
        t.act(t.c.label.noContinue, "ghost", "option_decline", { searchId: s.id, optionId: o.optionId! }, { no: true }),
      );
    }
    out.push({
      type: "result_card",
      state,
      title: o.structureName,
      // until a field is assigned the card shows the format, then the field
      subtitle: [o.fieldName ?? sportLabel(o.footballType), state === "available" ? t.c.text.notReserved : undefined].filter(Boolean).join(" · "),
      // a range while no field is assigned: the single price only when it is known
      ...(o.priceCents != null
        ? { priceCents: o.priceCents }
        : { details: [priceRange(o.priceMinCents, o.priceMaxCents)] }),
      visual: { footballType: o.footballType as FootballType, photoUrl: o.photoUrl },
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
    endsAt: b.endAt.toISOString(),
    refs: { bookingId: b.id, ...(b.structureId ? { structureId: b.structureId } : {}), ...(b.fieldId ? { fieldId: b.fieldId } : {}) },
  };
}

/** Stati della scheda che mostrano gli avvisi attivi (come nell'app: non su non disponibile, persa, rifiutata, esterna). */
const NOTICE_STATES = new Set<ChatResultState>(["pending", "available", "booked", "conflict"]);

/** Righe degli avvisi di una struttura, al massimo `cap`; il resto in una riga sola. Testo compattato, mai tagliato. */
function noticeLines(notices: NoticeMap | undefined, structureId: string | undefined, fieldIds: readonly string[] | null, cap: number): string[] {
  if (!notices || !structureId) return [];
  const list = relevantNotices(notices.get(structureId), fieldIds);
  const compact = (s: string) => s.replace(/\s+/g, " ").trim();
  const lines = list.slice(0, cap).map((n) => (n.fieldName ? NOTICE_LINE.field(n.fieldName, compact(n.text)) : NOTICE_LINE.structure(compact(n.text))));
  if (list.length > cap) lines.push(NOTICE_LINE.more(list.length - cap));
  return lines;
}

/**
 * Degradazione a testo (Telegram/WhatsApp): righe + opzioni numerate. Restituisce il testo da inviare e le opzioni numerate da ricordare.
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
  const numbered = () => options.filter((o) => !o.silent).length;
  /** `silent`: l'azione si conferma con «sì» ma non e stampata ne numerata. */
  const push = (acts: ChatAction[] | undefined, silent = false) => {
    for (const a of acts ?? []) {
      if (a.action.type === "navigate" || a.action.type === "client") continue;
      const p = pending[a.id];
      const n = silent ? 0 : numbered() + 1;
      options.push({
        n,
        ...(silent ? { silent: true as const } : {}),
        actionId: a.id,
        label: a.label,
        ...(p?.yes ? { yes: true } : {}),
        ...(p?.no ? { no: true } : {}),
        ...(a.action.type === "text" ? { text: a.action.text } : {}),
      });
    }
  };
  if (text.trim()) lines.push(text.trim());
  for (const w of widgets) {
    switch (w.type) {
      case "result_card": {
        const bits = [w.title, w.subtitle, ...(w.details ?? []), w.priceCents != null ? euro(w.priceCents) : undefined, w.statusLabel].filter(Boolean);
        lines.push(`• ${bits.join(" · ")}`);
        const ended = w.endsAt !== undefined && Date.parse(w.endsAt) <= Date.now();
        if (NOTICE_STATES.has(w.state) && !ended) {
          const r = w.refs;
          const fieldIds = r?.fieldId ? [r.fieldId] : r?.searchId && r.structureId ? (notices?.searchFields.get(searchFieldsKey(r.searchId, r.structureId)) ?? null) : null;
          lines.push(...noticeLines(notices?.byStructure, r?.structureId, fieldIds, 3));
        }
        if (w.note) lines.push(w.note);
        if (w.question) lines.push(w.question);
        push(w.actions);
        break;
      }
      case "recap":
        lines.push(`${w.title}: ${w.subtitle}`);
        lines.push(`${w.mode.question} ${w.mode.value === "auto" ? "Automatica" : "Scelta manuale"} — ${w.mode.description}`);
        for (const r of w.rows) lines.push(`${r.indicator ?? "-"} ${r.title}${r.subtitle ? ` (${r.subtitle})` : ""}`);
        if (w.infoNote) lines.push(w.infoNote);
        push(w.actions);
        push(w.mode.options.filter((o) => !o.selected).map((o) => ({ ...o, label: `${w.mode.question} ${o.label}` })));
        break;
      case "structure_picker":
        lines.push(w.title);
        w.items.forEach((it, i) => {
          lines.push(`${String(i + 1).padStart(2, "0")} ${it.title}${it.subtitle ? ` (${it.subtitle})` : ""}`);
          lines.push(...noticeLines(notices?.byStructure, it.structureId, it.fieldIds ?? null, 2));
        });
        break;
      case "search_confirm":
        if (w.title || w.subtitle) lines.push([w.title, w.subtitle].filter(Boolean).join(": "));
        if (w.items) {
          // only what will be searched, in order: the first checked is the effective first choice
          w.items
            .filter((it) => it.checked)
            .forEach((it, i) => {
              const tag = w.labels ? (i === 0 ? w.labels.first : w.labels.other) : undefined;
              const sub = [tag, it.subtitle].filter(Boolean).join(" · ");
              lines.push(`${String(i + 1).padStart(2, "0")} ${it.title}${sub ? ` (${sub})` : ""}`);
              lines.push(...noticeLines(notices?.byStructure, it.structureId, it.fieldIds ?? null, 2));
            });
        }
        for (const r of w.rows) lines.push(`${r.indicator ?? "-"} ${r.title}${r.subtitle ? ` (${r.subtitle})` : ""}`);
        lines.push(w.statement);
        push([w.action], true);
        break;
      case "rows":
        if (w.title) lines.push(w.title);
        for (const r of w.rows) lines.push(`${r.indicator ? `${r.indicator} ` : "• "}${r.title}${r.subtitle ? ` — ${r.subtitle}` : ""}`);
        break;
      case "fields":
        for (const i of w.items) lines.push(`${i.label}: ${i.value}`);
        break;
      case "info":
        lines.push(w.text);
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
        push(w.actions);
        break;
    }
  }
  const shown = options.filter((o) => !o.silent);
  if (shown.length > 0) {
    lines.push("");
    for (const o of shown) lines.push(`${o.n}) ${o.label}`);
    lines.push("Rispondi con il numero.");
  }
  return { text: lines.join("\n").trim(), options };
}
