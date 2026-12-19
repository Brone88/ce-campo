/**
 * Resa dei widget della chat (packages/shared/src/chat.ts) con i componenti del design.
 * I testi dei widget arrivano dal server già risolti ({agentName}/{serviceName} interpolati): si mostrano così come sono.
 */
import { useState } from "react";
import type { ChatAction, ChatActionInput, ChatWidget } from "@cecampo/shared";
import { useCopy } from "../../lib/useCopy";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { CheckField } from "../../components/CheckField/CheckField";
import { FieldBox, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { RadioChoice, RadioChoiceGroup } from "../../components/RadioChoice/RadioChoice";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { StructureList, type StructureListItem } from "../../components/StructureList/StructureList";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { NOTICE_STATES, ResultCard } from "../../components/ResultCard/ResultCard";
import { Row } from "../../components/Row/Row";
import { rowLead } from "../../components/FieldVisual/rowLead";
import { dayOf, euro, priceRange, rangeOf, timeOf } from "../format";
import { relevantNotices, useStructureNotices } from "../notices";
import { chatStateOf, optionFieldLabel, optionProgressLabel } from "../searchOption";
import { useQuery } from "@tanstack/react-query";
import { bookingsQuery } from "../../pages/player/queries";
import { bookingStateOf } from "../bookingStatus";
import { isBookingCard, isEventCard } from "./bookingGroups";
import { buttonsUsable, type LiveCardState, type ResultCardWidget } from "./buttonsUsable";
import { liveStatus } from "./liveStatus";
import { useLiveSearchOption, type Refs } from "./useLiveSearchOption";
import styles from "./Chat.module.css";

/** `refs`: i riferimenti della scheda che ha il pulsante (`eventId` per «Vedi evento»; le schede di ricerca e di prenotazione portano anche gli id della pratica). */
export type ActionHandler = (action: ChatAction, input?: ChatActionInput, refs?: Refs) => void;

interface ActionListProps {
  actions: ChatAction[];
  onAction: ActionHandler;
  input?: ChatActionInput;
  disabled?: boolean;
}

/** Pulsanti di un widget: i controlli a scelta singola (`selected` valorizzato) sono radio, gli altri azioni. */
export function ActionList({ actions, onAction, input, disabled }: ActionListProps) {
  const isChoice = actions.some((a) => a.selected !== undefined);
  const buttons = actions.map((a) => (
    <ActionButton
      key={a.id}
      variant={isChoice ? "radio" : a.variant === "primary" ? "primary" : "secondary"}
      selected={a.selected}
      disabled={disabled || a.disabled}
      onClick={() => onAction(a, input)}
    >
      {a.label}
    </ActionButton>
  ));
  return isChoice ? (
    <div className={styles.actions} role="radiogroup">
      {buttons}
    </div>
  ) : (
    <div className={styles.actions}>{buttons}</div>
  );
}

interface WidgetViewProps {
  widget: ChatWidget;
  onAction: ActionHandler;
  /** Le azioni dei messaggi passati non sono più eseguibili finché c'è una richiesta in corso. */
  disabled?: boolean;
  /** Solo la chat del giocatore: le schede di prenotazione leggono lo stato da `["bookings"]` (un annullamento si vede anche qui). */
  liveBooking?: boolean;
}

function IntervalPicker({ widget, onAction, disabled }: WidgetViewProps & { widget: Extract<ChatWidget, { type: "interval_picker" }> }) {
  const [reason, setReason] = useState(widget.reasons.find((r) => r.selected)?.value ?? widget.reasons[0]?.value);
  const [note, setNote] = useState("");
  const t = useCopy();
  const withNote = reason === "other";
  const input: ChatActionInput = { from: widget.from, to: widget.to, ...(reason ? { reason } : {}), ...(withNote && note.trim() ? { note: note.trim() } : {}) };
  return (
    <section className={styles.block}>
      <h3 className={styles.title}>{widget.title}</h3>
      <p className={styles.subtitle}>{widget.subtitle}</p>
      <div className={styles.actions} role="radiogroup">
        {widget.reasons.map((r) => (
          <ActionButton key={r.value} variant="radio" selected={r.value === reason} disabled={disabled || widget.actions.length === 0} onClick={() => setReason(r.value)}>
            {r.label}
          </ActionButton>
        ))}
      </div>
      {withNote && (
        <FieldBox label={t("gestore.closure.noteLabel")} info={t("gestore.check.otherNoteInfo")} disabled={disabled || widget.actions.length === 0}>
          {(id) => (
            <FieldTextarea
              id={id}
              maxLength={300}
              placeholder={t("gestore.check.otherNotePlaceholder")}
              aria-describedby={`${id}-info`}
              value={note}
              disabled={disabled || widget.actions.length === 0}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </FieldBox>
      )}
      <ActionList actions={widget.actions} onAction={onAction} input={input} disabled={disabled} />
    </section>
  );
}

type PickerWidget = Extract<ChatWidget, { type: "structure_picker" }>;
type ConfirmWidget = Extract<ChatWidget, { type: "search_confirm" }>;

type ChatStructure = { structureId: string; title: string; subtitle?: string; visual?: { footballType: number; photoUrl?: string | null | undefined } | undefined; checked: boolean; status?: string | undefined };
const listItem = (it: ChatStructure & { locked?: boolean | undefined }): StructureListItem => ({
  id: it.structureId,
  title: it.title,
  ...(it.subtitle ? { meta: it.subtitle } : {}),
  ...(it.visual ? { visual: it.visual } : {}),
  // una struttura con stato (chiusa, non disponibile) resta spenta e ferma; il vecchio selettore con `locked` resta spuntato
  checked: it.status ? false : it.checked || !!it.locked,
  ...(it.locked || it.status ? { locked: true } : {}),
  ...(it.status ? { status: it.status } : {}),
});

/**
 * Gli avvisi attivi si aggiungono al render, non allo stato della lista: il widget salvato non li porta.
 * I campi sono quelli candidati del widget (`fieldIds`); nei messaggi vecchi non ci sono: tutti quelli della struttura.
 */
function useWithNotices(items: StructureListItem[], saved: ReadonlyArray<{ structureId: string; fieldIds?: string[] | undefined }>, slot?: { startAt: string; endAt: string } | null): StructureListItem[] {
  const { byStructure } = useStructureNotices(items.map((it) => it.id));
  const fieldsOf = new Map(saved.map((s) => [s.structureId, s.fieldIds ?? null]));
  return items.map((it) => ({ ...it, notices: relevantNotices(byStructure[it.id], fieldsOf.get(it.id) ?? null, slot) }));
}

/** Step (a): le strutture da valutare, spuntate di default, con ordine modificabile (↑ ↓ e drag-and-drop come nelle preferenze). */
function StructurePicker({ widget, onAction, disabled }: WidgetViewProps & { widget: PickerWidget }) {
  const [items, setItems] = useState(() => widget.items.map(listItem));
  const shownItems = useWithNotices(items, widget.items, widget.slot);
  const input: ChatActionInput = { structureIds: items.filter((it) => it.checked).map((it) => it.id) };

  return (
    <section className={styles.block}>
      <h3 className={styles.title}>{widget.title}</h3>
      <StructureList items={shownItems} onChange={setItems} numbering="all" readOnly={widget.spent} disabled={disabled} />
      {!widget.spent && <ActionList actions={[widget.action]} onAction={onAction} input={input} disabled={disabled} />}
    </section>
  );
}

/**
 * Step (b): lista delle strutture, casella «Prenotazione automatica» e avvio. Con `items` la lista si modifica qui
 * (spunte e ordine di questa ricerca) e parte con l'azione; senza (messaggi vecchi) è in sola lettura.
 */
function SearchConfirm({ widget, onAction, disabled }: WidgetViewProps & { widget: ConfirmWidget }) {
  const t = useCopy();
  const [automatic, setAutomatic] = useState(widget.checkbox.checked);
  const [items, setItems] = useState(() => (widget.items ?? []).map(listItem));
  const shownItems = useWithNotices(items, widget.items ?? [], widget.slot);
  const hasItems = widget.items !== undefined;
  // solo le righe aperte contano: se non ce n'è nessuna perché sono tutte chiuse o non disponibili, si dice quello
  const allUnavailable = hasItems && items.length > 0 && items.every((it) => it.status);
  const none = hasItems && items.length > 0 && !items.some((it) => it.checked);
  // una sola struttura scelta: è la prima preferenza e si prenota da sola in ogni modalità, la casella non serve (Trello #159)
  const single = (hasItems ? items.filter((it) => it.checked && !it.status) : widget.rows).length === 1;
  const hint = widget.hint ? <InfoTip title={widget.title ?? ""}>{widget.hint}</InfoTip> : null;
  const input: ChatActionInput = hasItems ? { automatic, structureIds: items.filter((it) => it.checked).map((it) => it.id) } : { automatic };
  const action = none || allUnavailable ? { ...widget.action, disabled: true } : widget.action;
  return (
    <section className={styles.block}>
      {widget.title && (
        <h3 className={styles.title}>
          {widget.title}
          {hint}
        </h3>
      )}
      {!widget.title && hint}
      {widget.subtitle && <p className={styles.subtitle}>{widget.subtitle}</p>}
      {hasItems ? (
        <>
          <StructureList
            items={shownItems}
            onChange={setItems}
            labels={widget.labels ? { first: widget.labels.first, other: widget.labels.other, excluded: widget.labels.excluded ?? "" } : undefined}
            readOnly={widget.editable === false || widget.spent}
            disabled={disabled}
          />
          {allUnavailable ? <InfoNote>{t("search.structures.allUnavailable")}</InfoNote> : none && <InfoNote>{t("search.structures.noneSelected")}</InfoNote>}
        </>
      ) : (
        <div className={styles.rows}>
          {widget.rows.map((r, i) => (
            <Row key={i} {...(r.visual ? rowLead(r.visual.footballType, r.visual.photoUrl ?? null, i) : { indicator: r.indicator ?? "" })} title={r.title} subtitle={r.subtitle} />
          ))}
        </div>
      )}
      {single ? (
        <InfoNote>{t("search.confirm.single")}</InfoNote>
      ) : (
        <CheckField checked={automatic} onChange={setAutomatic} label={widget.checkbox.label} disabled={disabled || !widget.checkbox.editable} />
      )}
      {!widget.spent && <ActionList actions={[action]} onAction={onAction} input={input} disabled={disabled} />}
    </section>
  );
}

/**
 * Scheda di risultato. Quelle di una ricerca (`refs.searchId`) si ridisegnano dallo stato attuale: stato, campo e prezzo
 * vengono dalla ricerca viva. I pulsanti salvati restano solo finché lo stato è quello in cui sono stati offerti: dopo
 * sono vecchi (i nuovi arrivano col messaggio dell'avviso). Senza dati vivi si mostra la scheda salvata.
 */
function ResultCardView({ widget, onAction, disabled, liveBooking }: WidgetViewProps & { widget: ResultCardWidget }) {
  const t = useCopy();
  // il motivo scritto nella scheda di chiusura: parte dal motivo già dato in chat e viaggia con il tocco del pulsante
  const [note, setNote] = useState(widget.noteInput?.value ?? "");
  const live = useLiveSearchOption(widget.refs);
  // la scheda di una prenotazione (non una scheda evento) segue la prenotazione; il gestore e le schede evento restano com'erano
  const wantsBooking = liveBooking === true && isBookingCard(widget) && !isEventCard(widget);
  const bookings = useQuery(bookingsQuery(wantsBooking)).data;
  const booking = wantsBooking ? bookings?.find((b) => b.id === widget.refs?.bookingId) : undefined;
  const structureId = widget.refs?.structureId;
  // la scheda di una prenotazione finita non mostra più avvisi; le altre dipendono dallo stato (anche quello vivo)
  const ended = widget.endsAt !== undefined && Date.parse(widget.endsAt) <= Date.now();
  const showsNotices = NOTICE_STATES.has(live ? chatStateOf(live.option, live.status) : booking ? bookingStateOf(booking) : widget.state) && !ended;
  const { byStructure } = useStructureNotices([structureId], { enabled: showsNotices });
  const fieldIds = live ? (live.option.fieldId ? [live.option.fieldId] : live.option.fieldIds) : widget.refs?.fieldId ? [widget.refs.fieldId] : null;
  const noticeSlot = live ? { startAt: live.option.startAt, endAt: live.option.endAt } : booking ? { startAt: booking.startAt, endAt: booking.endAt } : null;
  const notices = structureId && showsNotices ? relevantNotices(byStructure[structureId], fieldIds, noticeSlot) : [];
  let card = widget;
  let liveState: LiveCardState | undefined;
  let progress: string | undefined;
  const { state: shownState, label: statusLabel } = liveStatus(widget, live ?? (booking ? { booking } : undefined), t);
  if (live) {
    const { option, status } = live;
    const state = shownState;
    // il testo dopo il campo («Il campo è disponibile, ma non riservato…») resta finché la scheda è «disponibile»
    const tail = state === "available" && widget.state === "available" ? widget.subtitle?.split(" · ").slice(1) ?? [] : [];
    const slot = option.alternativeTo ? [`${dayOf(option.startAt)} · ${rangeOf(option.startAt, option.endAt)}`] : [];
    const range = option.priceCents != null ? [] : [priceRange(option.priceMinCents, option.priceMaxCents)];
    card = {
      ...widget,
      state,
      subtitle: [optionFieldLabel(option, t("form.sportOption", { n: option.footballType })), ...tail].join(" · "),
      priceCents: option.priceCents ?? undefined,
      details: slot.length || range.length ? [...slot, ...range] : undefined,
      alternative: option.alternativeTo ? t("progress.alternativeTime", { requestedTime: timeOf(option.alternativeTo) }) : undefined,
    };
    liveState = { state, optionId: option.optionId };
    progress = optionProgressLabel(option, status, t);
  } else if (booking) {
    card = { ...widget, state: shownState };
    liveState = { state: shownState };
  }
  return (
    <ResultCard
      state={card.state}
      statusLabel={statusLabel}
      progress={progress ? { label: progress } : undefined}
      note={card.note}
      // la scheda nuova (con `lines`) ha il campo del motivo: la domanda è per i canali di testo e le app vecchie, anche dopo l'uso
      question={card.lines ? undefined : card.question}
      title={card.title}
      field={card.subtitle}
      dateTime={card.lines ? undefined : card.details?.join(" · ")}
      alternative={card.alternative}
      look={card.look}
      lines={card.lines}
      impact={card.impact}
      form={
        card.noteInput && (
          <FieldBox label={card.noteInput.label} disabled={disabled}>
            {(id) => (
              <FieldTextarea id={id} maxLength={card.noteInput!.maxLength} placeholder={card.noteInput!.placeholder} value={note} disabled={disabled} onChange={(e) => setNote(e.target.value)} />
            )}
          </FieldBox>
        )
      }
      price={card.priceCents !== undefined ? euro(card.priceCents) : undefined}
      visual={card.visual}
      notices={notices}
    >
      {buttonsUsable(widget, liveState) && card.actions && <ActionList actions={card.actions} onAction={(a, i) => onAction(a, i, widget.refs)} input={card.noteInput ? { note } : undefined} disabled={disabled} />}
    </ResultCard>
  );
}

export function WidgetView({ widget, onAction, disabled, liveBooking }: WidgetViewProps) {
  switch (widget.type) {
    case "actions":
      return <ActionList actions={widget.actions} onAction={onAction} disabled={disabled} />;

    case "result_card":
      return <ResultCardView widget={widget} onAction={onAction} disabled={disabled} liveBooking={liveBooking} />;

    case "recap":
      return (
        <section className={styles.block}>
          <h3 className={styles.title}>{widget.title}</h3>
          <p className={styles.subtitle}>{widget.subtitle}</p>
          <div className={styles.mode}>
            <h4 className={styles.question}>{widget.mode.question}</h4>
            <RadioChoiceGroup>
              {widget.mode.options.map((o) => (
                <RadioChoice key={o.id} selected={o.selected ?? false} disabled={disabled || !widget.mode.editable || o.disabled} onClick={() => onAction(o)}>
                  {o.label}
                </RadioChoice>
              ))}
            </RadioChoiceGroup>
            <p className={styles.subtitle}>{widget.mode.description}</p>
            <p className={styles.subtitle}>{widget.mode.scopeNote}</p>
          </div>
          <div className={styles.rows}>
            {widget.rows.map((r, i) => (
              <Row key={i} {...(r.visual ? rowLead(r.visual.footballType, r.visual.photoUrl ?? null, i) : { indicator: r.indicator ?? "" })} title={r.title} subtitle={r.subtitle} />
            ))}
          </div>
          {widget.infoNote && <InfoNote>{widget.infoNote}</InfoNote>}
          <ActionList actions={widget.actions} onAction={onAction} disabled={disabled} />
        </section>
      );

    case "structure_picker":
      return <StructurePicker widget={widget} onAction={onAction} disabled={disabled} />;

    case "search_confirm":
      return <SearchConfirm widget={widget} onAction={onAction} disabled={disabled} />;

    case "rows":
      return (
        <section className={styles.block}>
          {widget.title && <h3 className={styles.title}>{widget.title}</h3>}
          <div className={styles.rows}>
            {widget.rows.map((r, i) => (
              <Row key={i} indicator={r.indicator ?? ""} title={r.title} subtitle={r.subtitle} />
            ))}
          </div>
        </section>
      );

    case "fields":
      return (
        <div className={styles.rows}>
          {widget.items.map((f, i) => (
            <FieldBox key={i} label={f.label} value={f.value} />
          ))}
        </div>
      );

    case "info":
      // la scheda che segue porta già questo testo nel suo blocco delle conseguenze
      if (widget.inCard) return null;
      return <InfoNote>{widget.text}</InfoNote>;

    case "transcript":
      return (
        <section className={styles.block}>
          <FieldBox label={widget.label} value={widget.text} />
          <ActionList actions={widget.actions} onAction={onAction} disabled={disabled} />
        </section>
      );

    case "interval_picker":
      return <IntervalPicker widget={widget} onAction={onAction} disabled={disabled} />;

    case "timeline":
      return (
        <section className={styles.block}>
          {widget.title && <h3 className={styles.title}>{widget.title}</h3>}
          <ol className={styles.timeline}>
            {widget.items.map((it, i) => (
              <li key={i} className={styles.step}>
                <span className={styles.time}>{it.time}</span>
                <span className={styles.stepBody}>
                  <span className={styles.stepTitle}>{it.title}</span>
                  {it.subtitle && <span className={styles.subtitle}>{it.subtitle}</span>}
                </span>
              </li>
            ))}
          </ol>
        </section>
      );
  }
}
