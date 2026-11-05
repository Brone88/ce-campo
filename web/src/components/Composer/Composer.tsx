import { useState, type FormEvent } from "react";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import styles from "./Composer.module.css";

interface ComposerProps {
  onSubmit?: (text: string) => void;
  /** Avvia la dettatura (POST /api/chat/transcribe). */
  onMic?: () => void;
  listening?: boolean;
  /** `info`: variante per chi non può ancora prenotare («Chiedi informazioni a …»). */
  variant?: "default" | "info";
  disabled?: boolean;
  /** Sostituisce la nota sotto il composer (es. «Demo interattiva · …»). */
  note?: string | null;
  /** Sostituisce il segnaposto della variante (es. «Comunica una variazione…» del gestore). */
  placeholder?: string;
}

/** «Area inferiore»: composer persistente + nota «Testo e dettatura · stessa conversazione». */
export function Composer({ onSubmit, onMic, listening, variant = "default", disabled, note, placeholder: custom }: ComposerProps) {
  const t = useCopy();
  const [text, setText] = useState("");
  const placeholder = custom ?? (variant === "info" ? t("composer.placeholderInfo") : t("composer.placeholder"));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || disabled) return;
    onSubmit?.(value);
    setText("");
  };

  return (
    <div className={styles.area}>
      <form className={cx(styles.composer, disabled && styles.disabled)} onSubmit={submit}>
        <input
          className={styles.input}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={disabled}
          enterKeyHint="send"
          autoComplete="off"
        />
        <button type="button" className={cx(styles.round, styles.mic, listening && styles.listening)} onClick={onMic} aria-label={t("composer.mic")} aria-pressed={!!listening} disabled={disabled}>
          <span className={styles.micIcon}>
            <Icon name="mic" />
          </span>
        </button>
        <button type="submit" className={cx(styles.round, styles.send)} aria-label={t("composer.sendLabel")} disabled={disabled}>
          <span className={styles.glyph}>{t("composer.send")}</span>
        </button>
      </form>
      {note !== null && <p className={styles.note}>{note ?? t("composer.note")}</p>}
    </div>
  );
}
