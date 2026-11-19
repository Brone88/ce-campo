/**
 * Resa dei widget della chat (packages/shared/src/chat.ts) con i componenti del design.
 * I testi dei widget arrivano dal server già risolti ({agentName}/{serviceName} interpolati): si mostrano così come sono.
 */
import { useState } from "react";
import type { ChatAction, ChatActionInput, ChatWidget } from "@cecampo/shared";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { CheckField } from "../../components/CheckField/CheckField";
import { FieldBox } from "../../components/FieldBox/FieldBox";
import { RadioChoice, RadioChoiceGroup } from "../../components/RadioChoice/RadioChoice";
import { Icon } from "../../components/Icon/Icon";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { Row } from "../../components/Row/Row";
import { rowLead } from "../../components/FieldVisual/rowLead";
import { euro, priceRange } from "../format";
import { chatStateOf, optionFieldLabel } from "../searchOption";
import { useLiveSearchOption } from "./useLiveSearchOption";
import styles from "./Chat.module.css";

export type ActionHandler = (action: ChatAction, input?: ChatActionInput) => void;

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
}

function IntervalPicker({ widget, onAction, disabled }: WidgetViewProps & { widget: Extract<ChatWidget, { type: "interval_picker" }> }) {
  const [reason, setReason] = useState(widget.reasons.find((r) => r.selected)?.value ?? widget.reasons[0]?.value);
  const input: ChatActionInput = { from: widget.from, to: widget.to, ...(reason ? { reason } : {}) };
  return (
    <section className={styles.block}>
      <h3 className={styles.title}>{widget.title}</h3>
      <p className={styles.subtitle}>{widget.subtitle}</p>
      <div className={styles.actions} role="radiogroup">
        {widget.reasons.map((r) => (
          <ActionButton key={r.value} variant="radio" selected={r.value === reason} disabled={disabled} onClick={() => setReason(r.value)}>
            {r.label}
          </ActionButton>
        ))}
      </div>
      <ActionList actions={widget.actions} onAction={onAction} input={input} disabled={disabled} />
    </section>
  );
}

type PickerWidget = Extract<ChatWidget, { type: "structure_picker" }>;
type ConfirmWidget = Extract<ChatWidget, { type: "search_confirm" }>;

/** Step (a): le strutture da valutare, spuntate di default, con ordine modificabile (↑ ↓ e drag-and-drop come nelle preferenze). */
function StructurePicker({ widget, onAction, disabled }: WidgetViewProps & { widget: PickerWidget }) {
  const t = useCopy();
  const [order, setOrder] = useState(() => widget.items.map((it) => it.structureId));
  const [checked, setChecked] = useState(() => new Set(widget.items.filter((it) => it.checked || it.locked).map((it) => it.structureId)));
  const [dragging, setDragging] = useState<number | null>(null);
  const byId = new Map(widget.items.map((it) => [it.structureId, it]));
  const locked = (i: number) => !!byId.get(order[i]!)?.locked;

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to || locked(from) || locked(to)) return;
    const next = [...order];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    setOrder(next);
  };
  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChecked(next);
  };
  const input: ChatActionInput = { structureIds: order.filter((id) => checked.has(id)) };

  return (
    <section className={styles.block}>
      <h3 className={styles.title}>{widget.title}</h3>
      <ol className={styles.rows}>
        {order.map((id, i) => {
          const it = byId.get(id)!;
          const on = checked.has(id);
          return (
            <li
              key={id}
              draggable={!disabled && !it.locked}
              className={cx(dragging === i && styles.dragging)}
              onDragStart={() => setDragging(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragging !== null) move(dragging, i);
                setDragging(null);
              }}
              onDragEnd={() => setDragging(null)}
            >
              <Row
                {...(it.visual ? rowLead(it.visual.footballType, it.visual.photoUrl ?? null, i) : { indicator: String(i + 1).padStart(2, "0") })}
                title={it.title}
                subtitle={it.subtitle}
                muted={!on}
                controls={
                  <>
                    <button type="button" className={styles.controlsBtn} onClick={() => move(i, i - 1)} disabled={disabled || it.locked || i === 0 || locked(i - 1)} aria-label={t("prefs.up")}>
                      <span className={styles.controlsIcon}>
                        <Icon name="arrow-up" />
                      </span>
                    </button>
                    <button type="button" className={styles.controlsBtn} onClick={() => move(i, i + 1)} disabled={disabled || it.locked || i === order.length - 1} aria-label={t("prefs.down")}>
                      <span className={styles.controlsIcon}>
                        <Icon name="arrow-down" />
                      </span>
                    </button>
                    <CheckField checked={on} disabled={disabled || it.locked} label={it.title} hideLabel onChange={() => toggle(id)} />
                  </>
                }
              />
            </li>
          );
        })}
      </ol>
      <ActionList actions={[widget.action]} onAction={onAction} input={input} disabled={disabled} />
    </section>
  );
}

/** Step (b): lista delle strutture, casella «Prenotazione automatica» e avvio. */
function SearchConfirm({ widget, onAction, disabled }: WidgetViewProps & { widget: ConfirmWidget }) {
  const [automatic, setAutomatic] = useState(widget.checkbox.checked);
  return (
    <section className={styles.block}>
      {widget.title && <h3 className={styles.title}>{widget.title}</h3>}
      {widget.subtitle && <p className={styles.subtitle}>{widget.subtitle}</p>}
      <div className={styles.rows}>
        {widget.rows.map((r, i) => (
          <Row key={i} {...(r.visual ? rowLead(r.visual.footballType, r.visual.photoUrl ?? null, i) : { indicator: r.indicator ?? "" })} title={r.title} subtitle={r.subtitle} />
        ))}
      </div>
      <CheckField checked={automatic} onChange={setAutomatic} label={widget.checkbox.label} disabled={disabled || !widget.checkbox.editable} />
      <ActionList actions={[widget.action]} onAction={onAction} input={{ automatic }} disabled={disabled} />
    </section>
  );
}

type ResultCardWidget = Extract<ChatWidget, { type: "result_card" }>;

/**
 * Scheda di risultato. Quelle di una ricerca (`refs.searchId`) si ridisegnano dallo stato attuale: stato, campo e prezzo
 * vengono dalla ricerca viva. I pulsanti salvati restano solo finché lo stato è quello in cui sono stati offerti: dopo
 * sono vecchi (i nuovi arrivano col messaggio dell'avviso). Senza dati vivi si mostra la scheda salvata.
 */
function ResultCardView({ widget, onAction, disabled }: WidgetViewProps & { widget: ResultCardWidget }) {
  const t = useCopy();
  const live = useLiveSearchOption(widget.refs);
  let card = widget;
  let showActions = true;
  if (live) {
    const { option, status } = live;
    const state = chatStateOf(option, status);
    // il testo dopo il campo («Il campo è disponibile, ma non riservato…») resta finché la scheda è «disponibile»
    const tail = state === "available" && widget.state === "available" ? widget.subtitle?.split(" · ").slice(1) ?? [] : [];
    card = {
      ...widget,
      state,
      subtitle: [optionFieldLabel(option, t("form.sportOption", { n: option.footballType })), ...tail].join(" · "),
      priceCents: option.priceCents ?? undefined,
      details: option.priceCents != null ? undefined : [priceRange(option.priceMinCents, option.priceMaxCents)],
    };
    showActions = state === widget.state && (!widget.refs?.optionId || option.optionId === widget.refs.optionId);
  }
  return (
    <ResultCard
      state={card.state}
      title={card.title}
      field={card.subtitle}
      dateTime={card.details?.join(" · ")}
      price={card.priceCents !== undefined ? euro(card.priceCents) : undefined}
      visual={card.visual}
    >
      {showActions && card.actions && card.actions.length > 0 && <ActionList actions={card.actions} onAction={onAction} disabled={disabled} />}
    </ResultCard>
  );
}

export function WidgetView({ widget, onAction, disabled }: WidgetViewProps) {
  switch (widget.type) {
    case "actions":
      return <ActionList actions={widget.actions} onAction={onAction} disabled={disabled} />;

    case "result_card":
      return <ResultCardView widget={widget} onAction={onAction} disabled={disabled} />;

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
