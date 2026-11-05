/**
 * /api/chat (task 4): cronologia, messaggi/azioni e trascrizione. Stesso endpoint per giocatore e gestore.
 * Va montato dopo il middleware di sessione: `app.use("/api/chat", chatRouter)`.
 * Importare questo modulo registra anche l'agente sui canali testuali (Telegram/WhatsApp).
 */
import express, { Router, type Request } from "express";
import { ChatPostBodySchema } from "@cecampo/shared";
import type { ChatMessage } from "@cecampo/shared";
import { chatHistory, handleTurn, registerAgentChannels, resetChat, transcribeForUser } from "../../agent";
import type { StoredMessage } from "../../agent/state";
import { copy } from "../../agent/copy";
import { newId } from "../../agent/state";
import { requireUser } from "../../http/auth";
import { transcribeAudio } from "../../metering/providers/openai";

registerAgentChannels();

export const chatRouter: Router = Router();
chatRouter.use(express.json({ limit: "64kb" }));
chatRouter.use(requireUser);

/** ~2 minuti di audio compresso stanno ben sotto: oltre, e abuso (la durata non si misura lato server). */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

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

async function readBody(req: Request, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > max) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** multipart/form-data con un campo `audio` (webm/ogg/mp4/wav...). Restituisce la trascrizione, non la usa. */
chatRouter.post("/transcribe", async (req, res, next) => {
  const type = req.headers["content-type"] ?? "";
  if (!/^multipart\/form-data/i.test(type)) {
    res.status(415).json({ error: "multipart_required" });
    return;
  }
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > MAX_AUDIO_BYTES + 64 * 1024) {
    res.status(413).json({ error: "audio_too_large" });
    return;
  }
  try {
    const raw = await readBody(req, MAX_AUDIO_BYTES + 64 * 1024);
    if (!raw) {
      res.status(413).json({ error: "audio_too_large" });
      return;
    }
    const form = await new Response(new Uint8Array(raw), { headers: { "content-type": type } }).formData();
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
    next(e);
  }
});
