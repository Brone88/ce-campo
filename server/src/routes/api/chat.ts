/**
 * /api/chat (task 4): cronologia, messaggi/azioni e trascrizione. Stesso endpoint per giocatore e gestore.
 * Va montato dopo il middleware di sessione: `app.use("/api/chat", chatRouter)`.
 * Importare questo modulo registra anche l'agente sui canali testuali (Telegram/WhatsApp).
 */
import express, { Router, type Request, type RequestHandler } from "express";
import { ChatPostBodySchema } from "@cecampo/shared";
import type { ChatDraft, ChatMessage } from "@cecampo/shared";
import { chatHistory, handleTurn, registerAgentChannels, resetChat, transcribeForUser } from "../../agent";
import type { StoredMessage } from "../../agent/state";
import { copy } from "../../agent/copy";
import { newId, peekScope } from "../../agent/state";
import { TranscriptionRefused, claimTranscription } from "../../agent/transcription";
import { requireUser } from "../../http/auth";
import { readMultipart } from "../../http/multipart";
import { limiter } from "../../http/ratelimit";
import { transcribeAudio } from "../../metering/providers/openai";

registerAgentChannels();

/** 60 richieste al minuto per utente su messaggi, cronologia e nuova chat (insieme). Si monta davanti a `chatRouter`, che risponde 401 a chi non ha sessione. */
export function chatLimiter(enabled: boolean): RequestHandler {
  const perUser = limiter(enabled, 60_000, 60, "rate_limited", { keyGenerator: (r) => r.user!.id });
  return (req, res, next) => (req.user && /^\/(messages|history|reset)\/?$/i.test(req.path) ? perUser(req, res, next) : next());
}

export const chatRouter: Router = Router();
chatRouter.use(express.json({ limit: "64kb" }));
chatRouter.use(requireUser);

/**
 * La PWA registra coi valori del browser (128 kbit/s, fino a 192 su Safari): 2 minuti sono al massimo ~2,9 MB. La durata non si misura lato
 * server (i contenitori di MediaRecorder non la dichiarano, e sarebbe un dato del client): un audio a basso bitrate può durare di più, lo
 * limitano la quota di `transcription.ts` e il tetto di token.
 */
export const MAX_AUDIO_BYTES = 3 * 1024 * 1024;

const toDto = (m: StoredMessage): ChatMessage => ({
  id: m.id,
  role: m.role,
  text: m.text,
  widgets: m.widgets,
  createdAt: m.createdAt.toISOString(),
});

const who = (req: Request) => ({ id: req.user!.id, role: req.user!.role });

chatRouter.get("/history", async (req, res, next) => {
  try {
    const before = typeof req.query.before === "string" ? new Date(req.query.before) : undefined;
    if (before && Number.isNaN(before.getTime())) {
      res.status(400).json({ error: "invalid_before" });
      return;
    }
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const h = await chatHistory(who(req), { before, limit: Number.isFinite(limit) ? limit : undefined });
    res.json({ messages: h.messages.map(toDto), nextBefore: h.nextBefore ? h.nextBefore.toISOString() : null });
  } catch (e) {
    next(e);
  }
});

chatRouter.post("/messages", async (req, res, next) => {
  const body = ChatPostBodySchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "invalid_body" });
    return;
  }
  try {
    const u = who(req);
    const b = body.data;
    const result = await handleTurn({
      userId: u.id,
      role: u.role,
      channel: "pwa",
      externalKey: u.id,
      input: "text" in b ? { text: b.text } : { actionId: b.actionId, input: b.input },
    });
    res.json({ messages: result.messages.map(toDto) });
  } catch (e) {
    next(e);
  }
});

/** La bozza di ricerca della chat, per precompilare il modulo (sola lettura: non crea la conversazione). */
chatRouter.get("/draft", async (req, res, next) => {
  try {
    const u = who(req);
    const d = (await peekScope("pwa", u.id, u.id))?.draft;
    const out: ChatDraft = {};
    if (d) {
      if (d.date) out.date = d.date;
      if (d.time) out.time = d.time;
      if (d.footballType !== undefined) out.footballType = d.footballType;
      if (d.environment) out.environment = d.environment;
      if (d.maxPriceCents !== undefined) out.maxPriceCents = d.maxPriceCents;
      if (d.radiusKm !== undefined) out.radiusKm = d.radiusKm;
      if (d.mode) out.mode = d.mode;
    }
    res.json(out);
  } catch (e) {
    next(e);
  }
});

/** Nuova chat: cancella la cronologia e riparte da zero (nessun messaggio di conferma: la PWA mostra l'intro). */
chatRouter.post("/reset", async (req, res, next) => {
  try {
    const u = who(req);
    await resetChat({ userId: u.id, role: u.role, channel: "pwa", externalKey: u.id });
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

/** multipart/form-data con un campo `audio` (webm/ogg/mp4/wav...). Restituisce la trascrizione, non la usa. */
chatRouter.post("/transcribe", async (req, res, next) => {
  // una alla volta, già prima di leggere il corpo
  const release = claimTranscription(req.user!.id);
  if (!release) {
    res.status(429).json({ error: "transcription_in_progress" });
    return;
  }
  try {
    const mp = await readMultipart(req, MAX_AUDIO_BYTES);
    if (!mp.ok) {
      res.status(mp.status).json({ error: mp.error === "too_large" ? "audio_too_large" : mp.error });
      return;
    }
    const form = mp.form;
    const file = form.get("audio");
    if (!(file instanceof File) || file.size === 0) {
      res.status(400).json({ error: "audio_required" });
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      res.status(413).json({ error: "audio_too_large" });
      return;
    }
    if (file.type && !/^(audio|video)\//i.test(file.type)) {
      res.status(415).json({ error: "unsupported_media_type" });
      return;
    }
    const u = who(req);
    const text = await transcribeForUser(u, file, transcribeAudio);
    if (!text) {
      res.status(422).json({ error: "empty_transcript" });
      return;
    }
    const c = copy();
    res.json({
      transcript: {
        type: "transcript",
        label: c.label.transcription,
        text,
        actions: [
          { id: newId(), label: c.label.useTranscript, variant: "primary", action: { type: "text", text } },
          { id: newId(), label: c.label.recordAgain, variant: "ghost", action: { type: "client", op: "record_again" } },
        ],
      },
    });
  } catch (e) {
    if (e instanceof TranscriptionRefused) res.status(429).json({ error: e.code });
    else next(e);
  } finally {
    release();
  }
});
