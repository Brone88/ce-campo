import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { ChatTranscribeResponse } from "@cecampo/shared";
import type { CopyKey } from "../../copy/it";
import { dictationSupported, useDictation } from "../../core/chat/useDictation";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import { useToast } from "../Toast/Toast";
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
  /**
   * Dettatura (Trello #158): chi la passa ha il pulsante microfono accanto all'invio, se il browser sa registrare.
   * Il ruolo sceglie il testo degli errori (il limite del piano è diverso per il gestore).
   */
  dictation?: "player" | "gestore";
}

/** Durata della registrazione, «m:ss». */
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Il testo dettato si accoda a quello già scritto, staccato da uno spazio (o lasciato sulla riga nuova). */
export function appendDictation(current: string, dictated: string): string {
  const add = dictated.trim();
  if (!add) return current;
  if (!current.trim()) return add;
  return /\s$/.test(current) ? current + add : `${current} ${add}`;
}

/** Dove `field-sizing: content` manca, l'altezza segue `scrollHeight` (il tetto di 3 righe resta nel CSS). */
const autoSizes = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");

/** «Area inferiore»: composer persistente. */
export function Composer({ onSubmit, variant = "default", disabled, placeholder: custom, initialText, onTextChange, dictation: role }: ComposerProps) {
  const t = useCopy();
  const toast = useToast();
  const [text, setText] = useState(initialText ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const placeholder = custom ?? (variant === "info" ? t("composer.placeholderInfo") : t("composer.placeholder"));

  // Dettatura: la trascrizione entra nel campo, in coda al testo, e il campo prende il fuoco. Non si invia mai da sola.
  const [canDictate] = useState(dictationSupported);
  const [dictated, setDictated] = useState(0);
  const mic = useDictation({
    role,
    onTranscript: (tr: ChatTranscribeResponse["transcript"]) => {
      setText((cur) => appendDictation(cur, tr.text));
      setDictated((n) => n + 1);
    },
    onError: (key: CopyKey) => toast(t(key)),
  });
  const recording = mic.state === "recording";
  const transcribing = mic.state === "transcribing";
  const showMic = !!role && canDictate;

  // Dopo una trascrizione: fuoco nel campo, cursore in fondo, ultima riga in vista.
  useEffect(() => {
    const el = field.current;
    if (!dictated || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop = el.scrollHeight;
  }, [dictated]);

  // Secondi di registrazione, mostrati accanto al microfono.
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!recording) return;
    setElapsed(0);
    const startedAt = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 500);
    return () => clearInterval(timer);
  }, [recording]);

  // Il composer si spegne mentre si registra: il microfono si rilascia, l'audio non parte.
  const cancelMic = mic.cancel;
  useEffect(() => {
    if (disabled) cancelMic();
  }, [disabled, cancelMic]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || disabled) return;
    // Inviare mentre si registra chiude il microfono senza inviare l'audio.
    mic.cancel();
    onSubmit?.(value);
    setText("");
  };

  const onMic = () => {
    // In trascrizione il pulsante resta a fuoco ma non fa niente (`aria-disabled`): nessun doppio invio.
    if (disabled || transcribing) return;
    mic.toggle();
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
          placeholder={recording ? t("dictation.listening") : transcribing ? t("dictation.transcribing") : placeholder}
          aria-label={placeholder}
          disabled={disabled}
          enterKeyHint="send"
          autoComplete="off"
        />
        {showMic && (
          <>
            {recording && (
              <span className={styles.timer} aria-hidden="true">
                {clock(elapsed)}
              </span>
            )}
            <button
              type="button"
              className={cx(styles.round, styles.mic, recording && styles.recording, transcribing && styles.transcribing)}
              onClick={onMic}
              aria-label={recording ? t("composer.micStop") : transcribing ? t("dictation.transcribing") : t("composer.mic")}
              aria-pressed={recording}
              aria-disabled={transcribing || undefined}
              disabled={disabled}
            >
              <span className={cx(styles.micGlyph, recording && styles.stopGlyph, transcribing && styles.spin)}>
                <Icon name={recording ? "stop" : transcribing ? "loader" : "mic"} />
              </span>
            </button>
            {/* Stato della dettatura per i lettori di schermo. */}
            <span className={styles.srOnly} role="status">
              {recording ? t("dictation.recording") : transcribing ? t("dictation.transcribing") : null}
            </span>
          </>
        )}
        <button type="submit" className={cx(styles.round, styles.send)} aria-label={t("composer.sendLabel")} disabled={disabled}>
          <span className={styles.glyph}><Icon name="send" /></span>
        </button>
      </form>
    </div>
  );
}
