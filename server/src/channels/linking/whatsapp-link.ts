/**
 * Linking WhatsApp (docs/02 §6): codice `DM-WA-` + 16 caratteri Base32, solo HMAC salvato, 10 minuti.
 * pending -> used | expired | revoked.
 */
import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";
import { whatsappFromNumber } from "../../metering/providers/telnyx";
import { normalizePhone } from "../phone";
import { hmacHex } from "../secrets";
import { findActiveLink, findOwnerOfExternal, insertActiveLink } from "./links";

const { channelLinkRequests: reqs } = schema;
export const WHATSAPP_LINK_TTL_SECONDS = 600;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateWhatsAppCode(): string {
  const bytes = randomBytes(16);
  let s = "";
  for (const b of bytes) s += B32[b % 32]; // 32 divide 256: nessun bias
  return `DM-WA-${s.match(/.{4}/g)!.join("-")}`;
}

/** Forma canonica: maiuscolo, senza spazi/trattini. null se non ha la forma di un codice. */
export function normalizeWhatsAppCode(text: string): string | null {
  const n = text.toUpperCase().replace(/[\s-]/g, "");
  return /^DMWA[A-Z2-7]{16}$/.test(n) ? n : null;
}

const codeHash = (canonical: string) => hmacHex(env.SESSION_SECRET, `wa-link|${canonical}`);

export async function createWhatsAppLinkRequest(userId: string) {
  const code = generateWhatsAppCode();
  const expiresAt = new Date(Date.now() + WHATSAPP_LINK_TTL_SECONDS * 1000);
  await db.transaction(async (tx) => {
    await tx
      .update(reqs)
      .set({ status: "revoked" })
      .where(and(eq(reqs.userId, userId), eq(reqs.provider, "whatsapp"), eq(reqs.status, "pending")));
    await tx.insert(reqs).values({ userId, provider: "whatsapp", codeHash: codeHash(normalizeWhatsAppCode(code)!), expiresAt });
  });
  const number = (whatsappFromNumber() ?? "").replace(/\D/g, "");
  return { code, expiresAt, linkUrl: `https://wa.me/${number}?text=${encodeURIComponent(code)}` };
}

export async function getWhatsAppLinkStatus(userId: string) {
  const link = await findActiveLink(userId, "whatsapp");
  if (link) return { status: "completed" as const };
  const [r] = await db
    .select()
    .from(reqs)
    .where(and(eq(reqs.userId, userId), eq(reqs.provider, "whatsapp"), eq(reqs.status, "pending")))
    .limit(1);
  if (!r) return { status: "none" as const };
  if (r.expiresAt.getTime() <= Date.now()) {
    await db.update(reqs).set({ status: "expired" }).where(eq(reqs.id, r.id));
    return { status: "expired" as const };
  }
  return { status: "pending" as const, expiresAt: r.expiresAt };
}

/** Chi ha chiesto il codice (richiesta ancora in attesa), senza consumarlo: serve a rifiutarlo prima del collegamento. */
export async function pendingWhatsAppCodeOwner(code: string): Promise<string | null> {
  const canonical = normalizeWhatsAppCode(code);
  if (!canonical) return null;
  const [r] = await db
    .select({ userId: reqs.userId })
    .from(reqs)
    .where(and(eq(reqs.provider, "whatsapp"), eq(reqs.codeHash, codeHash(canonical)), eq(reqs.status, "pending")))
    .limit(1);
  return r?.userId ?? null;
}

export type WhatsAppLinkResult =
  | { ok: true; userId: string; idempotent?: boolean }
  | { ok: false; reason: "invalid" | "invalid_or_expired" | "already_linked" | "user_already_linked" };

export async function completeWhatsAppLink(code: string, phone: string): Promise<WhatsAppLinkResult> {
  const e164 = normalizePhone(phone);
  const canonical = normalizeWhatsAppCode(code);
  if (!e164 || !canonical) return { ok: false, reason: "invalid" };
  const hash = codeHash(canonical);

  return db.transaction(async (tx): Promise<WhatsAppLinkResult> => {
    const [r] = await tx
      .select()
      .from(reqs)
      .where(and(eq(reqs.provider, "whatsapp"), eq(reqs.codeHash, hash), inArray(reqs.status, ["pending", "used"])))
      .for("update")
      .limit(1);
    if (!r) return { ok: false, reason: "invalid_or_expired" };
    if (r.status === "used") {
      // Retry dello stesso messaggio: stesso esito, nessun nuovo link.
      return r.claimedExternalId === e164 ? { ok: true, userId: r.userId, idempotent: true } : { ok: false, reason: "invalid_or_expired" };
    }
    if (r.expiresAt.getTime() <= Date.now()) {
      await tx.update(reqs).set({ status: "expired" }).where(eq(reqs.id, r.id));
      return { ok: false, reason: "invalid_or_expired" };
    }
    const owner = await findOwnerOfExternal("whatsapp", e164, tx);
    if (owner && owner !== r.userId) return { ok: false, reason: "already_linked" };
    const mine = await findActiveLink(r.userId, "whatsapp", tx);
    if (mine && mine.externalUserId !== e164) return { ok: false, reason: "user_already_linked" };
    if (!mine) await insertActiveLink(tx, { userId: r.userId, provider: "whatsapp", externalUserId: e164, chatId: e164 });
    await tx.update(reqs).set({ status: "used", consumedAt: new Date(), claimedExternalId: e164 }).where(eq(reqs.id, r.id));
    return { ok: true, userId: r.userId, idempotent: !!mine };
  });
}
