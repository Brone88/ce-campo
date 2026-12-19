/**
 * Dettatura (UC02): MediaRecorder -> POST /api/chat/transcribe (multipart `audio`).
 * Un tocco sul microfono avvia la registrazione, il tocco successivo la ferma e invia l'audio.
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

export function useDictation({ onTranscript, onError, role }: Options) {
  const [state, setState] = useState<DictationState>("idle");
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const maxTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cbs = useRef({ onTranscript, onError, role });
  cbs.current = { onTranscript, onError, role };

  const release = useCallback(() => {
    if (maxTimer.current) clearTimeout(maxTimer.current);
    maxTimer.current = null;
    stream.current?.getTracks().forEach((tr) => tr.stop());
    stream.current = null;
    recorder.current = null;
  }, []);

  const start = useCallback(async () => {
    if (!dictationSupported()) return cbs.current.onError("dictation.unsupported");
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return cbs.current.onError("dictation.denied");
    }
    chunks.current = [];
    const rec = newRecorder(stream.current);
    recorder.current = rec;
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.current.push(ev.data);
    };
    rec.onstop = async () => {
      const blob = new Blob(chunks.current, { type: rec.mimeType || "audio/webm" });
      release();
      if (blob.size === 0) {
        setState("idle");
        return cbs.current.onError("dictation.failed");
      }
      setState("transcribing");
      try {
        const res = await chatApi.transcribe(blob);
        cbs.current.onTranscript(res.transcript);
      } catch (e) {
        cbs.current.onError(transcribeErrorKey(errorCode(e), cbs.current.role));
      } finally {
        setState("idle");
      }
    };
    rec.start();
    maxTimer.current = setTimeout(() => {
      if (rec.state !== "inactive") rec.stop();
    }, DICTATION_MAX_MS);
    setState("recording");
  }, [release]);

  const stop = useCallback(() => {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  }, []);

  const toggle = useCallback(() => {
    if (state === "recording") stop();
    else if (state === "idle") void start();
  }, [state, start, stop]);

  useEffect(
    () => () => {
      if (recorder.current && recorder.current.state !== "inactive") recorder.current.onstop = null;
      release();
    },
    [release],
  );

  return { state, start: () => void start(), stop, toggle };
}
