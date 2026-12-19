/**
 * Dettatura (UC02): MediaRecorder -> POST /api/chat/transcribe (multipart `audio`).
 * Un tocco sul microfono avvia la registrazione, il tocco successivo la ferma e invia l'audio.
 * Lasciare la chat, annullare o inviare un messaggio mentre si registra rilascia il microfono senza inviare l'audio.
 * Gli errori (permesso negato, browser senza MediaRecorder, trascrizione fallita o rifiutata dai limiti) arrivano come chiave di copy.
 *
 * Il server accetta al massimo 3 MB (Trello #155). Si chiede al browser un audio a 32 kbit/s (~0,5 MB in 2 minuti); se il browser
 * ignora la richiesta e registra a 128-192 kbit/s, 2 minuti restano sotto i 3 MB: per questo la registrazione si ferma da sola a 2 minuti.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatTranscribeResponse } from "@cecampo/shared";
import type { CopyKey } from "../../copy/it";
import { chatApi, errorCode } from "../api";

export type DictationState = "idle" | "recording" | "transcribing";

interface Options {
  onTranscript: (t: ChatTranscribeResponse["transcript"]) => void;
  onError: (key: CopyKey) => void;
  /** Ruolo di chi detta: il limite del piano ha un testo diverso per il gestore (servizio sospeso). */
  role?: "player" | "gestore";
}

export const DICTATION_BITS_PER_SECOND = 32_000;
/** Durata massima di una registrazione: allo scadere si ferma e si invia quanto registrato. */
export const DICTATION_MAX_MS = 120_000;

/** Il testo per un rifiuto di POST /api/chat/transcribe. */
export function transcribeErrorKey(code: string | undefined, role: "player" | "gestore" = "player"): CopyKey {
  switch (code) {
    case "transcription_limit":
      return "dictation.limit";
    case "transcription_in_progress":
      return "dictation.inProgress";
    case "transcription_plan_limit":
      return role === "gestore" ? "dictation.serviceSuspended" : "dictation.planLimit";
    case "audio_too_large":
      return "dictation.tooLong";
    default:
      return "dictation.failed";
  }
}

/** Alcuni browser rifiutano le opzioni che non conoscono: in quel caso si registra coi loro valori. */
function newRecorder(stream: MediaStream): MediaRecorder {
  try {
    return new MediaRecorder(stream, { audioBitsPerSecond: DICTATION_BITS_PER_SECOND });
  } catch {
    return new MediaRecorder(stream);
  }
}

export const dictationSupported = (): boolean => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

/** `starting`: permesso del microfono chiesto, risposta non ancora arrivata. Fuori dall'hook vale come `idle`. */
type Phase = DictationState | "starting";

export function useDictation({ onTranscript, onError, role }: Options) {
  const [state, setState] = useState<DictationState>("idle");
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const maxTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cbs = useRef({ onTranscript, onError, role });
  cbs.current = { onTranscript, onError, role };
  // La fase vera sta in un ref: due tocchi ravvicinati la leggono prima che React ridisegni.
  const phase = useRef<Phase>("idle");
  // Cambia a ogni avvio, annullamento e smontaggio: un passo asincrono partito prima se ne accorge e si ferma.
  const session = useRef(0);

  const setPhase = useCallback((next: Phase) => {
    phase.current = next;
    setState(next === "starting" ? "idle" : next);
  }, []);

  const release = useCallback(() => {
    if (maxTimer.current) clearTimeout(maxTimer.current);
    maxTimer.current = null;
    stream.current?.getTracks().forEach((tr) => tr.stop());
    stream.current = null;
    recorder.current = null;
  }, []);

  /** Chiude microfono e registrazione senza consegnare niente. */
  const discard = useCallback(() => {
    session.current++;
    const rec = recorder.current;
    if (rec) {
      rec.onstop = null;
      rec.ondataavailable = null;
      if (rec.state !== "inactive") rec.stop();
    }
    chunks.current = [];
    release();
  }, [release]);

  const start = useCallback(async () => {
    // Un secondo tocco mentre il browser chiede il permesso (o a registrazione avviata) non apre un'altra registrazione.
    if (phase.current !== "idle") return;
    if (!dictationSupported()) return cbs.current.onError("dictation.unsupported");
    const run = ++session.current;
    phase.current = "starting";
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (session.current !== run) return;
      setPhase("idle");
      return cbs.current.onError("dictation.denied");
    }
    // Permesso arrivato dopo un annullamento o dopo che la chat è stata chiusa: il microfono si rilascia subito.
    if (session.current !== run) {
      media.getTracks().forEach((tr) => tr.stop());
      return;
    }
    stream.current = media;
    chunks.current = [];
    let rec: MediaRecorder;
    try {
      rec = newRecorder(media);
      recorder.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.current.push(ev.data);
      };
      rec.onstop = async () => {
        const blob = new Blob(chunks.current, { type: rec.mimeType || "audio/webm" });
        chunks.current = [];
        release();
        if (session.current !== run) return;
        if (blob.size === 0) {
          setPhase("idle");
          return cbs.current.onError("dictation.failed");
        }
        setPhase("transcribing");
        try {
          const res = await chatApi.transcribe(blob);
          if (session.current === run) cbs.current.onTranscript(res.transcript);
        } catch (e) {
          if (session.current === run) cbs.current.onError(transcribeErrorKey(errorCode(e), cbs.current.role));
        } finally {
          if (session.current === run) setPhase("idle");
        }
      };
      rec.start();
    } catch {
      discard();
      setPhase("idle");
      return cbs.current.onError("dictation.failed");
    }
    maxTimer.current = setTimeout(() => {
      if (rec.state !== "inactive") rec.stop();
    }, DICTATION_MAX_MS);
    setPhase("recording");
  }, [release, discard, setPhase]);

  const stop = useCallback(() => {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  }, []);

  /**
   * Annulla la richiesta del permesso o la registrazione in corso: il microfono si rilascia e l'audio non parte.
   * Una trascrizione già inviata al server va avanti.
   */
  const cancel = useCallback(() => {
    if (phase.current !== "starting" && phase.current !== "recording") return;
    discard();
    setPhase("idle");
  }, [discard, setPhase]);

  const toggle = useCallback(() => {
    if (phase.current === "recording") stop();
    else if (phase.current === "idle") void start();
  }, [start, stop]);

  // Smontaggio (si lascia la chat, si chiude la chat fissa): niente audio inviato, niente callback, microfono rilasciato.
  useEffect(
    () => () => {
      discard();
      phase.current = "idle";
    },
    [discard],
  );

  return { state, start: () => void start(), stop, cancel, toggle };
}
