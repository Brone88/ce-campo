/**
 * Registra il webhook del bot Telegram: `pnpm --filter @cecampo/server telegram:set-webhook`.
 * Chiama setWebhook con `${PUBLIC_BASE_URL}/webhooks/telegram` e TELEGRAM_WEBHOOK_SECRET come secret_token, poi
 * stampa getWebhookInfo. Telegram è facoltativo: senza le sue variabili lo script esce con un errore.
 */
import { env } from "../config/env";

const token = env.TELEGRAM_BOT_TOKEN;
const secret = env.TELEGRAM_WEBHOOK_SECRET;
if (!token || !secret) {
  console.error("[telegram] servono TELEGRAM_BOT_TOKEN e TELEGRAM_WEBHOOK_SECRET");
  process.exit(1);
}

async function call(method: string, payload?: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: string };
  if (!res.ok || !body.ok) throw new Error(`Telegram ${method} ${res.status}: ${body.description ?? "failed"}`);
  return body.result;
}

const url = `${env.PUBLIC_BASE_URL.replace(/\/$/, "")}/webhooks/telegram`;
try {
  await call("setWebhook", { url, secret_token: secret, allowed_updates: ["message", "callback_query"] });
  console.log(`[telegram] webhook impostato su ${url}`);
  console.log(JSON.stringify(await call("getWebhookInfo"), null, 2));
} catch (e) {
  console.error(`[telegram] ${(e as Error).message}`);
  process.exit(1);
}
