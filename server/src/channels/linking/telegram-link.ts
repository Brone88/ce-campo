/**
 * Linking Telegram persistente (docs/02 §5). pending -> claimed -> completed | expired | cancelled.
 * Il claim (webhook) NON crea il link: lo crea confirmTelegramLink dalla sessione PWA, anche in demo.
 */
import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray } from "drizzle-orm";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";
import { sha256Hex } from "../secrets";
import { findActiveLink, findOwnerOfExternal, insertActiveLink } from "./links";

const { channelLinkRequests: reqs } = schema;
export const TELEGRAM_LINK_TTL_SECONDS = 600;

export class LinkError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

export async function createTelegramLinkRequest(userId: string) {
  if (await findActiveLink(userId, "telegram")) throw new LinkError("already_linked");
  const token = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    await tx
      .update(reqs)
      .set({ status: "cancelled" })
      .where(and(eq(reqs.userId, userId), eq(reqs.provider, "telegram"), inArray(reqs.status, ["pending", "claimed"])));
    await tx.insert(reqs).values({
      userId,
      provider: "telegram",
      tokenHash: sha256Hex(token),
      expiresAt: new Date(Date.now() + TELEGRAM_LINK_TTL_SECONDS * 1000),
    });
  });
  const bot = env.TELEGRAM_BOT_USERNAME ?? "";
  return { status: "pending" as const, url: `https://t.me/${bot}?start=${token}`, expiresInSeconds: TELEGRAM_LINK_TTL_SECONDS };
}

/** Stato per la PWA: nessun token nella risposta. */
export async function getTelegramLinkRequest(userId: string) {
  const link = await findActiveLink(userId, "telegram");
  if (link) return { status: "completed" as const };
  const [r] = await db
    .select()
    .from(reqs)
    .where(and(eq(reqs.userId, userId), eq(reqs.provider, "telegram"), inArray(reqs.status, ["pending", "claimed"])))
    .orderBy(reqs.createdAt)
    .limit(1);
  if (!r) return { status: "none" as const };
  if (r.expiresAt.getTime() <= Date.now()) {
    await db.update(reqs).set({ status: "expired" }).where(eq(reqs.id, r.id));
    return { status: "expired" as const };
  }
  return { status: r.status, display: r.claimedDisplay ?? undefined, expiresAt: r.expiresAt };
}

export type ClaimResult = { ok: true; userId: string } | { ok: false; reason: "invalid_token" | "expired_token" | "already_linked" };

/** Webhook: `/start TOKEN` in chat privata. `externalId` = message.from.id (mai dal testo). */
export async function claimTelegramLink(token: string, externalId: string, display: string): Promise<ClaimResult> {
  const [r] = await db
    .select()
    .from(reqs)
    .where(and(eq(reqs.provider, "telegram"), eq(reqs.tokenHash, sha256Hex(token)), eq(reqs.status, "pending")))
    .limit(1);
  if (!r) return { ok: false, reason: "invalid_token" };
  if (r.expiresAt.getTime() <= Date.now()) {
    await db.update(reqs).set({ status: "expired" }).where(eq(reqs.id, r.id));
    return { ok: false, reason: "expired_token" };
  }
  const owner = await findOwnerOfExternal("telegram", externalId);
  if (owner && owner !== r.userId) return { ok: false, reason: "already_linked" };
  // Aggiornamento condizionale: due claim concorrenti non passano entrambi.
  const updated = await db
    .update(reqs)
    .set({ status: "claimed", claimedExternalId: externalId, claimedDisplay: display, attemptCount: r.attemptCount + 1 })
    .where(and(eq(reqs.id, r.id), eq(reqs.status, "pending")))
    .returning({ id: reqs.id });
  if (updated.length === 0) return { ok: false, reason: "invalid_token" };
  return { ok: true, userId: r.userId };
}

export type ConfirmResult = { ok: true } | { ok: false; reason: "no_claim" | "expired" | "already_linked" };

/** PWA: conferma. Transazione senza chiamate esterne. Idempotente sul doppio clic. */
export async function confirmTelegramLink(userId: string): Promise<ConfirmResult> {
  if (await findActiveLink(userId, "telegram")) return { ok: true };
  return db.transaction(async (tx): Promise<ConfirmResult> => {
    const [r] = await tx
      .select()
      .from(reqs)
      .where(and(eq(reqs.userId, userId), eq(reqs.provider, "telegram"), eq(reqs.status, "claimed")))
      .for("update")
      .limit(1);
    if (!r || !r.claimedExternalId) return { ok: false, reason: "no_claim" };
    if (r.expiresAt.getTime() <= Date.now()) {
      await tx.update(reqs).set({ status: "expired" }).where(eq(reqs.id, r.id));
      return { ok: false, reason: "expired" };
    }
    const owner = await findOwnerOfExternal("telegram", r.claimedExternalId, tx);
    if (owner && owner !== userId) return { ok: false, reason: "already_linked" };
    await insertActiveLink(tx, { userId, provider: "telegram", externalUserId: r.claimedExternalId, chatId: r.claimedExternalId });
    await tx.update(reqs).set({ status: "completed", consumedAt: new Date() }).where(eq(reqs.id, r.id));
    return { ok: true };
  });
}

export async function cancelTelegramLink(userId: string): Promise<void> {
  await db
    .update(reqs)
    .set({ status: "cancelled" })
    .where(and(eq(reqs.userId, userId), eq(reqs.provider, "telegram"), inArray(reqs.status, ["pending", "claimed"])));
}

/** Richieste ancora valide (usato dai test e dal job di pulizia). */
export async function countOpenTelegramRequests(userId: string): Promise<number> {
  const rows = await db
    .select({ id: reqs.id })
    .from(reqs)
    .where(and(eq(reqs.userId, userId), eq(reqs.provider, "telegram"), inArray(reqs.status, ["pending", "claimed"]), gt(reqs.expiresAt, new Date())));
  return rows.length;
}
