/**
 * Dettatura (UC02): MediaRecorder -> POST /api/chat/transcribe (multipart `audio`).
 * Un tocco sul microfono avvia la registrazione, il tocco successivo la ferma e invia l'audio.
 * Gli errori (permesso negato, browser senza MediaRecorder, trascrizione fallita) arrivano come chiave di copy.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatTranscribeResponse } from "@cecampo/shared";
import type { CopyKey } from "../../copy/it";
import { chatApi } from "../api";

export type DictationState = "idle" | "recording" | "transcribing";

interface Options {
  onTranscript: (t: ChatTranscribeResponse["transcript"]) => void;
  onError: (key: CopyKey) => void;
}

export const dictationSupported = (): boolean => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

export function useDictation({ onTranscript, onError }: Options) {
  const [state, setState] = useState<DictationState>("idle");
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const cbs = useRef({ onTranscript, onError });
  cbs.current = { onTranscript, onError };

  const release = useCallback(() => {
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
    const rec = new MediaRecorder(stream.current);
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
      } catch {
        cbs.current.onError("dictation.failed");
      } finally {
        setState("idle");
      }
    };
    rec.start();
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
