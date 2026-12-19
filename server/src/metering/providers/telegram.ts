/** Client Telegram Bot API misurato: message_out / message_in, costo 0 ma conteggiato. */
import { env } from "../../config/env";
import { recordUsage } from "../index";
import { ProviderError } from "./errors";

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}
export type InlineKeyboard = InlineButton[][];

async function call<T>(method: string, payload: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new ProviderError(`Telegram ${method} network error: ${(e as Error).message}`, "telegram", true);
  }
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!res.ok || !body.ok) {
    throw new ProviderError(
      `Telegram ${method} ${res.status}: ${body.description ?? "failed"}`,
      "telegram",
      res.status === 429 || res.status >= 500,
      String(res.status),
    );
  }
  return body.result as T;
}

export interface SendResult {
  providerRef: string;
}

/** Invia testo (spezzato oltre 4000 caratteri). */
export async function sendMessage(
  chatId: string,
  text: string,
  opts: { keyboard?: InlineKeyboard } = {},
): Promise<SendResult> {
  const chunks = text.match(/[\s\S]{1,4000}/g) ?? [];
  let ref = "";
  for (const [i, chunk] of chunks.entries()) {
    const last = i === chunks.length - 1;
    const msg = await call<{ message_id: number }>("sendMessage", {
      chat_id: chatId,
      text: chunk,
      ...(last && opts.keyboard ? { reply_markup: { inline_keyboard: opts.keyboard } } : {}),
    });
    ref = `${chatId}:${msg.message_id}`;
    await recordUsage({ provider: "telegram", metric: "message_out", quantity: 1, unit: "message", providerRef: ref, zeroCostIfNoPrice: true });
  }
  return { providerRef: ref };
}

export async function sendChatAction(chatId: string, action = "typing"): Promise<void> {
  await call("sendChatAction", { chat_id: chatId, action });
}

export async function answerCallbackQuery(id: string, text?: string): Promise<void> {
  await call("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) });
}

/** Rimuove la tastiera inline dopo la risposta (best effort). */
export async function clearKeyboard(chatId: string, messageId: number): Promise<void> {
  await call("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
}

/** Modifica sul posto un messaggio inviato dal bot. «Message is not modified» (testo uguale) vale come riuscito; nessun costo registrato. */
export async function editMessageText(chatId: string, messageId: number, text: string): Promise<void> {
  try {
    await call("editMessageText", { chat_id: chatId, message_id: messageId, text });
  } catch (e) {
    if (e instanceof ProviderError && /message is not modified/i.test(e.message)) return;
    throw e;
  }
}

export async function recordInbound(updateId: number): Promise<void> {
  await recordUsage({ provider: "telegram", metric: "message_in", quantity: 1, unit: "message", providerRef: `in:${updateId}`, zeroCostIfNoPrice: true });
}
