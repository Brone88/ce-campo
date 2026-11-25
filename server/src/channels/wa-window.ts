/**
 * Finestra di 24 ore di Meta, per numero WhatsApp. Si apre (e si rinnova) solo con un messaggio che il contatto ci scrive:
 * `channel_links.last_inbound_at` la registra, i nostri invii non la toccano. Il dispatcher la usa per scegliere tra
 * messaggio libero (dentro) e template approvato (fuori), D36.
 */
import { and, eq, or, sql } from "drizzle-orm";
import { env } from "../config/env";
import { db as defaultDb, schema } from "../db/client";

type Db = Pick<typeof defaultDb, "select" | "update">;

const { channelLinks } = schema;
export const WA_WINDOW_MS = 24 * 3600_000;

/** Il link WhatsApp attivo con questo numero (`chat_id` o `external_user_id`). */
const activeWaLink = (address: string) =>
  and(
    eq(channelLinks.provider, "whatsapp"),
    eq(channelLinks.status, "active"),
    or(eq(channelLinks.chatId, address), eq(channelLinks.externalUserId, address)),
  );

/** Un messaggio ricevuto da `chatId` all'istante `at`: la finestra non torna mai indietro. */
export async function touchWaInbound(db: Db, chatId: string, at: Date): Promise<void> {
  await db
    .update(channelLinks)
    .set({ lastInboundAt: sql`GREATEST(coalesce(${channelLinks.lastInboundAt}, ${at}), ${at})` })
    .where(activeWaLink(chatId));
}

/** True se l'ultimo messaggio ricevuto da questo numero e' piu' recente di 24 ore meno il margine (`WA_WINDOW_MARGIN_MINUTES`). */
export async function waWindowOpen(db: Db, address: string, now: Date): Promise<boolean> {
  const rows = await db.select({ at: channelLinks.lastInboundAt }).from(channelLinks).where(activeWaLink(address));
  const limit = WA_WINDOW_MS - env.WA_WINDOW_MARGIN_MINUTES * 60_000;
  return rows.some((r) => r.at !== null && now.getTime() - r.at.getTime() < limit);
}
