/**
 * Costruttori di widget e degradazione a testo per i canali che non li mostrano (Telegram/WhatsApp).
 * I testi sono quelli del Figma (copy.ts); nessun widget esce senza passare dallo schema condiviso.
 */
import type { ChatAction, ChatResultState, ChatWidget, FootballType } from "@cecampo/shared";
import { ChatWidgetSchema } from "@cecampo/shared";
import type { SearchPreview, SearchView } from "../domain";
import { dayLabel, euro, fieldCountLabel, hhmm, priceRange, slotLabel } from "./format";
import type { NumberedOption, PendingAction, RecapState } from "./state";
import type { TurnCtx } from "./turn";

export function validateWidgets(w: unknown[]): ChatWidget[] {
  return ChatWidgetSchema.array().parse(w);
}

const sportLabel = (t: number | null | undefined) => (t ? `Calcetto ${t}` : "Calcetto");

/** UC03 «Prima di partire». */
export function recapWidget(t: TurnCtx, p: SearchPreview, recap: RecapState): ChatWidget {
  const c = t.c;
  const editable = p.recapEditable;
  const mode = recap.mode;
  const modeOptions: ChatAction[] = editable
    ? [
        t.act(c.label.automatic, "secondary", "set_search_mode", { recapId: recap.id, mode: "auto" }, { selected: mode === "auto" }),
        t.act(c.label.manual, "secondary", "set_search_mode", { recapId: recap.id, mode: "manual" }, { selected: mode === "manual" }),
      ]
    : [];
  const actions: ChatAction[] = [t.act(c.label.authorize, "primary", "authorize_search", { recapId: recap.id }, { yes: true })];
  if (editable) {
    if (mode === "auto") actions.push(t.act(c.label.saveDefault, "secondary", "save_search_default", { recapId: recap.id }));
    actions.push(t.act(c.label.edit, "ghost", "edit_search", { recapId: recap.id }));
  }
  const end = p.endAt;
  return {
    type: "recap",
    title: c.title.beforeLeaving,
    subtitle: `${slotLabel(p.startAt, end)} · ${sportLabel(p.criteria.footballType)} · 90 minuti`,
    recapId: recap.id,
    mode: {
      question: c.title.modeQuestion,
      value: mode,
      editable,
      options: modeOptions,
      description: mode === "auto" ? c.text.modeAuto : c.text.modeManual,
      scopeNote: c.text.scopeNote,
    },
    rows: p.list.map((f, i) => ({
      indicator: String(i + 1).padStart(2, "0"),
      ...(p.criteria.footballType ? { visual: { footballType: p.criteria.footballType as FootballType, photoUrl: f.photoUrl } } : {}),
      title: f.structureName,
      subtitle: [i === 0 ? c.text.firstChoice : c.text.alternative, fieldCountLabel(f.fieldIds.length), priceRange(f.minPriceCents, f.maxPriceCents)].join(" · "),
    })),
    infoNote: mode === "auto" ? c.text.infoAuto : c.text.infoExcluded,
    actions,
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
    },
    { type: "actions", actions: [t.navAction(t.c.label.completeAccess, "/account/verifiche", "primary")] },
  ];
}

const optionState = (s: string): ChatResultState =>
  s === "available" || s === "booked" || s === "unavailable" || s === "lost" || s === "external" || s === "pending" ? s : "unavailable";

/** UC05 «Risultati progressivi»: una scheda per opzione. */
export function searchWidgets(t: TurnCtx, s: SearchView): ChatWidget[] {
  const out: ChatWidget[] = [];
  const manual = s.mode === "manual";
  const head = `${manual ? t.c.label.manual : t.c.label.automatic} · ${dayLabel(s.startAt)} · ${hhmm(s.startAt)}`;
  out.push({ type: "info", text: head });
  for (const o of s.options) {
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
  b: { id: string; code: string; fieldName: string; structureName: string; startAt: Date; endAt: Date; priceCents: number; status: string },
): ChatWidget {
  const conflict = b.status === "CONFLICT_REPORTED";
  return {
    type: "result_card",
    state: conflict ? "conflict" : b.status === "BOOKED" ? "booked" : "unavailable",
    title: `${b.structureName} · ${b.fieldName}`,
    subtitle: slotLabel(b.startAt, b.endAt),
    details: [`#${b.code}`, euro(b.priceCents)],
    priceCents: b.priceCents,
    refs: { bookingId: b.id },
  };
}

/** Degradazione a testo (Telegram/WhatsApp): righe + opzioni numerate. Restituisce il testo da inviare e le opzioni numerate da ricordare. */
export function renderForText(
  text: string,
  widgets: ChatWidget[],
  pending: Record<string, PendingAction>,
): { text: string; options: NumberedOption[] } {
  const lines: string[] = [];
  const options: NumberedOption[] = [];
  const push = (acts: ChatAction[] | undefined) => {
    for (const a of acts ?? []) {
      if (a.action.type === "navigate" || a.action.type === "client") continue;
      const p = pending[a.id];
      const n = options.length + 1;
      options.push({
        n,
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
        const bits = [w.title, w.subtitle, ...(w.details ?? []), w.priceCents != null ? euro(w.priceCents) : undefined].filter(Boolean);
        lines.push(`• ${bits.join(" · ")}`);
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
        push(w.actions);
        break;
    }
  }
  if (options.length > 0) {
    lines.push("");
    for (const o of options) lines.push(`${o.n}) ${o.label}`);
    lines.push("Rispondi con il numero.");
  }
  return { text: lines.join("\n").trim(), options };
}
