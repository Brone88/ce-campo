/**
 * Resa dei widget della chat (packages/shared/src/chat.ts) con i componenti del design.
 * I testi dei widget arrivano dal server già risolti ({agentName}/{serviceName} interpolati): si mostrano così come sono.
 */
import { useState } from "react";
import type { ChatAction, ChatActionInput, ChatWidget } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox } from "../../components/FieldBox/FieldBox";
import { RadioChoice, RadioChoiceGroup } from "../../components/RadioChoice/RadioChoice";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { Row } from "../../components/Row/Row";
import { rowLead } from "../../components/FieldVisual/rowLead";
import { euro } from "../format";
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

export function WidgetView({ widget, onAction, disabled }: WidgetViewProps) {
  switch (widget.type) {
    case "actions":
      return <ActionList actions={widget.actions} onAction={onAction} disabled={disabled} />;

    case "result_card":
      return (
        <ResultCard
          state={widget.state}
          title={widget.title}
          field={widget.subtitle}
          dateTime={widget.details?.join(" · ")}
          price={widget.priceCents !== undefined ? euro(widget.priceCents) : undefined}
          visual={widget.visual}
        >
          {widget.actions && widget.actions.length > 0 && <ActionList actions={widget.actions} onAction={onAction} disabled={disabled} />}
        </ResultCard>
      );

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
