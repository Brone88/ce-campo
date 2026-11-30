import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import styles from "./Composer.module.css";

interface ComposerProps {
  onSubmit?: (text: string) => void;
  /** `info`: variante per chi non può ancora prenotare («Chiedi informazioni a …»). */
  variant?: "default" | "info";
  disabled?: boolean;
  /** Sostituisce il segnaposto della variante (es. «Comunica una variazione…» del gestore). */
  placeholder?: string;
  /** Testo con cui parte il campo (bozza conservata altrove). Letto solo al montaggio. */
  initialText?: string;
  /** Avvisata a ogni cambio del testo (e al montaggio): chi la passa tiene la bozza. Deve essere stabile. */
  onTextChange?: (text: string) => void;
}

/** Dove `field-sizing: content` manca, l'altezza segue `scrollHeight` (il tetto di 3 righe resta nel CSS). */
const autoSizes = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");

/** «Area inferiore»: composer persistente. */
export function Composer({ onSubmit, variant = "default", disabled, placeholder: custom, initialText, onTextChange }: ComposerProps) {
  const t = useCopy();
  const [text, setText] = useState(initialText ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const placeholder = custom ?? (variant === "info" ? t("composer.placeholderInfo") : t("composer.placeholder"));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || disabled) return;
    onSubmit?.(value);
    setText("");
  };

  // Anche quando la callback compare dopo (si passa da una larghezza all'altra) la bozza riceve il testo di adesso.
  useEffect(() => {
    onTextChange?.(text);
  }, [text, onTextChange]);

  useLayoutEffect(() => {
    const el = field.current;
    if (autoSizes || !el) return;
    // Vuoto (anche dopo l'invio): niente misura, `rows={1}` lo riporta a una riga.
    el.style.height = "";
    if (!text) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  // Invio manda il messaggio (anche dalla tastiera del telefono, `enterKeyHint="send"`); Maiusc+Invio va a capo.
  // L'Invio che conferma una composizione IME no: Safari la chiude prima, e resta solo il keyCode 229.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  };

  return (
    <div className={styles.area}>
      <form className={cx(styles.composer, disabled && styles.disabled)} onSubmit={submit}>
        <textarea
          ref={field}
          className={styles.input}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={disabled}
          enterKeyHint="send"
          autoComplete="off"
        />
        <button type="submit" className={cx(styles.round, styles.send)} aria-label={t("composer.sendLabel")} disabled={disabled}>
          <span className={styles.glyph}><Icon name="send" /></span>
        </button>
      </form>
    </div>
  );
}
