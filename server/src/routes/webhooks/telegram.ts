/**
 * POST /webhooks/telegram. Solo chat private. Header segreto verificato a tempo costante, dedupe per
 * update_id nel DB. /start TOKEN -> claim del linking (la conferma e' nella PWA); callback_query ->
 * comandi di dominio (verifica Sì/No, «Segnala variazione»); altro testo -> onInboundText.
 */
import express, { Router } from "express";
import { eq } from "drizzle-orm";
import { brand, env } from "../../config/env";
import { db, schema } from "../../db/client";
import { claimEvent } from "../../channels/events";
import { maintenanceCopy } from "../../agent/copy";
import { planBlockText } from "../../domain/plans";
import { onInboundText } from "../../channels/inbound";
import { startSearchStatus } from "../../channels/search-status";
import { claimTelegramLink, findUserByTelegramId } from "../../channels/linking";
import { inConversation, inShortOperation } from "../../channels/ops";
import { countSessionMessage } from "../../agent/sessions";
import { safeEqual } from "../../channels/secrets";
import { deliverBookedReply } from "../../channels/booking-notice";
import { ASK_CANCEL_REASON, CONFIRM_BY_REPLY, WHAT_CHANGED, checkFieldChoice, conflictConfirmText, conflictReportReply, GESTORE_REASON_EXTERNAL } from "../../channels/templates";
import { resolveGestoreConfirmTap, resolveGestoreOtherTap } from "../../channels/template-taps";
import { answerTypedField } from "./field-reply";
import { domainCommands, type Actor, type NeedsField } from "../../domain/commands";
import { isMaintenance } from "../../domain/maintenance";
import {
  answerCallbackQuery,
  clearKeyboard,
  recordInbound,
  sendChatAction,
  sendMessage,
} from "../../metering/providers/telegram";

export const telegramRouter: Router = Router();

interface TgUpdate {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: string }; from?: { id: number; username?: string; first_name?: string; last_name?: string } };
  callback_query?: {
    id: string;
    data?: string;
    from: { id: number };
    message?: { message_id: number; chat: { id: number; type: string } };
  };
}

const display = (f: { username?: string; first_name?: string; last_name?: string }) =>
  f.username ? `@${f.username}` : [f.first_name, f.last_name].filter(Boolean).join(" ") || "Telegram";

async function roleOf(userId: string): Promise<"player" | "gestore"> {
  const [u] = await db.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return u?.role === "gestore" ? "gestore" : "player";
}

const MSG = {
  claimed: () => `Richiesta ricevuta! Torna su ${brand.serviceName} per confermare il collegamento.`,
  claimFailed: () => "Collegamento non riuscito. Genera un nuovo link.",
  notLinked: () => `Per utilizzare ${brand.serviceName} devi prima collegare Telegram al tuo account.`,
  hello: () => `Ciao! Sono ${brand.agentNameMid}. Come posso aiutarti?`,
  problem: () => "Si è verificato un problema. Riprova tra poco.",
  recorded: () => "Risposta registrata.",
};

const CONFLICT_REASONS: Record<string, { reason: "already_busy" | "closure" | "other"; label: string }> = {
  a: { reason: "already_busy", label: GESTORE_REASON_EXTERNAL },
  c: { reason: "closure", label: "Chiusura" },
  o: { reason: "other", label: "Altro" },
};

/** The reply to a «sì» that booked the slot is the booking notice itself, (no buttons: a variation is written to the agent). */
async function sendRecorded(chatId: string, userId: string, booked?: { bookingId: string }): Promise<void> {
  // a reply that cannot be delivered queues the regular notice instead (the gestore must learn of the booking)
  if (booked && (await deliverBookedReply(booked.bookingId, async (n) => void (await sendMessage(chatId, n.text))))) {
    // la risposta è l'avviso della prenotazione: la chat lo registra, un «annullala» che segue sa di quale si parla
    const { recordNotice } = await import("../../agent");
    await recordNotice({ userId, role: "gestore", kind: "booking.notice", payload: { bookingId: booked.bookingId }, bookingId: booked.bookingId, deliveredOn: { channel: "telegram", externalKey: chatId } });
    return;
  }
  await sendMessage(chatId, MSG.recorded()).catch((e) => {
    if (!booked) throw e;
  });
}

/** «Quale campo?»: un bottone per riga (i nomi dei campi si leggono meglio così). */
async function sendFieldChoice(chatId: string, nf: NeedsField): Promise<void> {
  const { text, buttons } = checkFieldChoice(nf);
  await sendMessage(chatId, text, { keyboard: buttons.map((b) => [{ text: b.title, callback_data: b.id }]) });
}

async function handleCallback(update: TgUpdate): Promise<void> {
  const cb = update.callback_query!;
  const chatId = String(cb.message?.chat.id ?? cb.from.id);
  const userId = await findUserByTelegramId(String(cb.from.id));
  if (!userId) {
    await answerCallbackQuery(cb.id);
    await sendMessage(chatId, isMaintenance("player") ? maintenanceCopy().chat.player : MSG.notLinked());
    return;
  }
  const role = await roleOf(userId);
  // manutenzione del ruolo (Trello #130): nessun comando, testo fisso
  if (isMaintenance(role)) {
    await answerCallbackQuery(cb.id);
    await sendMessage(chatId, maintenanceCopy().chat[role]);
    return;
  }
  // servizio del gestore scaduto (Trello #115): testo fisso, nessun comando
  const planBlock = await planBlockText(userId, role, "telegram");
  if (planBlock) {
    await answerCallbackQuery(cb.id);
    await sendMessage(chatId, planBlock);
    return;
  }
  const actor: Actor = { userId, role, channel: "telegram" };
  const data = cb.data ?? "";
  const key = `tg:cb:${cb.id}`;
  const done = async (text?: string) => {
    await answerCallbackQuery(cb.id, text);
    if (cb.message) await clearKeyboard(chatId, cb.message.message_id).catch(() => undefined);
  };

  // il tocco e' un messaggio ricevuto e una risposta nella sessione dell'utente (consumi della risposta inclusi)
  await inConversation({ userId, actorRole: role, channel: "telegram", externalKey: chatId }, async () => {
  await countSessionMessage("in");
  try {
    let m: RegExpExecArray | null;
    if ((m = /^chk:([0-9a-f-]{36}):([yn])$/.exec(data))) {
      const res = await domainCommands.answerCheck({ checkId: m[1]!, answer: m[2] === "y" ? "yes" : "no", actor, idempotencyKey: key });
      await done();
      if (res.needsField && res.status !== "stale" && res.status !== "rejected") await sendFieldChoice(chatId, res.needsField);
      else if (res.status === "stale" || res.status === "rejected") await sendMessage(chatId, "Verifica non più attiva.");
      else await sendRecorded(chatId, userId, res.booked);
    } else if ((m = /^chf:([0-9a-f-]{36}):(\d{1,2})$/.exec(data))) {
      const res = await domainCommands.answerCheck({ checkId: m[1]!, answer: "yes", fieldOrd: Number(m[2]), actor, idempotencyKey: key });
      await done();
      if (res.needsField && res.status === "stale") {
        await sendMessage(chatId, "Quel campo non è più disponibile.");
        await sendFieldChoice(chatId, res.needsField);
      } else if (res.needsField && res.status === "duplicate") await sendFieldChoice(chatId, res.needsField);
      else if (res.status === "stale" || res.status === "rejected") await sendMessage(chatId, "Verifica non più attiva.");
      else await sendRecorded(chatId, userId, res.booked);
    } else if ((m = /^cfl:([0-9a-f-]{36})$/.exec(data))) {
      // niente bottoni dei motivi: si scrive all'agente, che sa di quale prenotazione si parla (`lastNotice`)
      const r = await resolveGestoreConfirmTap(m[1]!, userId, role, "telegram");
      await done();
      if (r.kind === "confirm") {
        const { recordGestoreVariationPrompt } = await import("../../agent");
        await recordGestoreVariationPrompt(userId, "telegram", chatId, { bookingId: m[1]!, code: r.code });
        await sendMessage(chatId, WHAT_CHANGED);
      } else await sendMessage(chatId, conflictReportReply({ status: r.kind === "duplicate" ? "duplicate" : "rejected", reason: "booking_not_active" }));
    } else if ((m = /^cfr:([0-9a-f-]{36}):o$/.exec(data))) {
      // «Altro»: niente segnalazione senza motivo. Domanda fissa al gestore e nota per il modello: il suo prossimo messaggio la trova
      const r = await resolveGestoreOtherTap(m[1]!, userId, role, "telegram");
      await done();
      if (r.kind === "ask") {
        const { recordGestoreNote } = await import("../../agent");
        await recordGestoreNote(userId, "telegram", chatId, r.note);
        await sendMessage(chatId, ASK_CANCEL_REASON);
      } else await sendMessage(chatId, conflictReportReply({ status: r.kind === "duplicate" ? "duplicate" : "rejected", reason: "booking_not_active" }));
    } else if ((m = /^cfr:([0-9a-f-]{36}):([ac])$/.exec(data))) {
      // il tocco non annulla (irreversibile): conferma con un «sì» scritto
      const reason = CONFLICT_REASONS[m[2]!]!.reason;
      const r = await resolveGestoreConfirmTap(m[1]!, userId, role, "telegram");
      await done();
      if (r.kind === "confirm") {
        const { armGestoreConflictConfirmation } = await import("../../agent");
        await armGestoreConflictConfirmation(userId, "telegram", chatId, { bookingId: m[1]!, code: r.code, reason });
        await sendMessage(chatId, `${conflictConfirmText(r.code, { reason })}. ${CONFIRM_BY_REPLY}`);
      } else await sendMessage(chatId, conflictReportReply({ status: r.kind === "duplicate" ? "duplicate" : "rejected", reason: "booking_not_active" }));
    } else {
      await done();
    }
  } catch (e) {
    console.error("[telegram] callback failed:", (e as Error).message);
    await answerCallbackQuery(cb.id).catch(() => undefined);
    await sendMessage(chatId, MSG.problem()).catch(() => undefined);
  }
  await countSessionMessage("out");
  });
}

async function handleMessage(update: TgUpdate): Promise<void> {
  const message = update.message!;
  if (!message.text || !message.from?.id || message.chat.type !== "private") return;
  const chatId = String(message.chat.id);
  const telegramUserId = String(message.from.id);
  const text = message.text.trim();

  const start = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]+)$/.exec(text);
  if (start) {
    const result = await inShortOperation({ type: "linking", channel: "telegram" }, async () => {
      await recordInbound(update.update_id);
      const r = await claimTelegramLink(start[1]!, telegramUserId, display(message.from!));
      await sendMessage(chatId, r.ok ? MSG.claimed() : MSG.claimFailed());
      return r;
    }, (r) => r.ok);
    void result;
    return;
  }

  const userId = await findUserByTelegramId(telegramUserId);
  if (!userId) {
    // mittente sconosciuto = giocatore (Trello #130)
    await sendMessage(chatId, isMaintenance("player") ? maintenanceCopy().chat.player : MSG.notLinked());
    return;
  }
  const role = await roleOf(userId);
  // manutenzione del ruolo (Trello #130): testo fisso, anche per /start e prima di campo scritto e agente
  if (isMaintenance(role)) {
    await sendMessage(chatId, maintenanceCopy().chat[role]);
    return;
  }
  const planBlock = await planBlockText(userId, role, "telegram");
  if (planBlock) {
    await sendMessage(chatId, planBlock);
    return;
  }
  if (text === "/start") {
    await sendMessage(chatId, MSG.hello());
    return;
  }
  await inConversation({ userId, actorRole: role, channel: "telegram", externalKey: chatId, text }, async () => {
    await recordInbound(update.update_id);
    if (role === "gestore") {
      // a field name typed by hand after the «sì»: resolved before the chat agent
      const r = await answerTypedField(userId, text, { userId, role, channel: "telegram" }, `tg:msg:${update.update_id}`, { channel: "telegram", externalKey: chatId });
      if (r.kind !== "none") {
        await countSessionMessage("in");
        await countSessionMessage("out");
        if (r.kind === "answered") await sendRecorded(chatId, userId, r.booked);
        else if (r.kind === "reask") await sendFieldChoice(chatId, r.needsField);
        else if (r.needsField) {
          await sendMessage(chatId, "Quel campo non è più disponibile.");
          await sendFieldChoice(chatId, r.needsField);
        } else await sendMessage(chatId, "Verifica non più attiva.");
        return;
      }
    }
    await sendChatAction(chatId, "typing").catch(() => undefined);
    const reply = await onInboundText({ channel: "telegram", user: { id: userId, role }, externalKey: chatId, text });
    const out = reply && "text" in reply ? reply.text : null;
    if (out) {
      const links = reply && "links" in reply ? reply.links : undefined;
      await sendMessage(chatId, out, links?.length ? { keyboard: links.map((l) => [{ text: l.label, url: l.url }]) } : {});
    }
    // D70: il messaggio di stato della ricerca segue la risposta (anche vuota)
    if (reply && "searchStarted" in reply && reply.searchStarted) await startSearchStatus(reply.searchStarted, chatId);
  });
}

async function processUpdate(update: TgUpdate): Promise<void> {
  if (!(await claimEvent("telegram", `upd:${update.update_id}`, update.callback_query ? "callback" : "message"))) return;
  if (update.callback_query) return handleCallback(update);
  if (update.message) return handleMessage(update);
}

telegramRouter.post("/", express.json({ limit: "256kb" }), (req, res) => {
  if (!env.TELEGRAM_WEBHOOK_SECRET || !safeEqual(req.get("X-Telegram-Bot-Api-Secret-Token"), env.TELEGRAM_WEBHOOK_SECRET)) {
    return res.sendStatus(403);
  }
  const update = req.body as TgUpdate | undefined;
  if (!update || !Number.isSafeInteger(update.update_id)) return res.sendStatus(400);
  res.sendStatus(200);
  void processUpdate(update).catch(async (e) => {
    console.error("[telegram] processing failed:", (e as Error).message);
    const chat = update.message?.chat;
    if (chat?.type === "private") await sendMessage(String(chat.id), MSG.problem()).catch(() => undefined);
  });
});
