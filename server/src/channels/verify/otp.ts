/**
 * OTP email (Resend) e telefono (Telnyx Verify), persistiti in `verifications` (docs/02 §2.2).
 * Contratto per le route /api/auth/{email,phone}/otp/* (task 5):
 *   requestEmailOtp / verifyEmailOtp / requestPhoneOtp / verifyPhoneOtp
 * Ogni esito e' un oggetto { ok, reason? }; le route scelgono lo status HTTP.
 */
import { randomInt } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import type { ActorRole } from "@cecampo/shared";
import { brand, features } from "../../config/env";
import { db, schema } from "../../db/client";
import { audit } from "../../domain/tx";
import { structureIdsOf } from "../../http/session";
import { findActiveLink, findOwnerOfExternal, linkVerifiedEmail, revokeLink } from "../linking/links";
import { ProviderError } from "../../metering/providers/errors";
import { sendEmail } from "../../metering/providers/resend";
import { checkVerification, sendVerification } from "../../metering/providers/telnyx-verify";
import { inShortOperation } from "../ops";
import { normalizePhone } from "../phone";
import { hmacHex, safeEqual } from "../secrets";
import { env } from "../../config/env";

const { verifications: v, users, structures } = schema;

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_COOLDOWN_MS = 60_000;
export const OTP_MAX_ATTEMPTS = 5;

export type OtpRequestResult =
  | { ok: true; expiresAt: Date }
  | { ok: false; reason: "invalid_target" | "cooldown" | "phone_in_use" | "send_failed"; retryAfterSeconds?: number };
/** `changed`: c'era un recapito verificato diverso dal nuovo; `previous`: vecchia email (solo per l'email); `unlinked`: il canale legato era attivo ed e' stato scollegato (telefono sempre, email solo se il nuovo indirizzo e' di un altro utente: altrimenti il canale email passa al nuovo indirizzo). */
export type OtpVerifyResult = { ok: true; changed: boolean; previous: string | null; unlinked: boolean } | { ok: false; reason: "invalid_code" | "expired" | "locked" | "not_found" | "email_in_use" | "phone_in_use" | "send_failed" | "reauth_required" };
type Kind = "email_otp" | "phone_otp" | "reauth_otp";
type RowResult = { ok: true; row: typeof v.$inferSelect } | { ok: false; reason: Extract<OtpVerifyResult, { ok: false }>["reason"] };

const generateCode = () => randomInt(0, 1_000_000).toString().padStart(6, "0");
const hashCode = (userId: string, kind: string, target: string, code: string) =>
  hmacHex(env.SESSION_SECRET, `${kind}|${userId}|${target}|${code}`);

async function cooldownLeft(userId: string, kind: Kind, target: string): Promise<number> {
  const [last] = await db
    .select({ at: v.lastSentAt })
    .from(v)
    .where(and(eq(v.userId, userId), eq(v.kind, kind), eq(v.target, target)))
    .orderBy(desc(v.createdAt))
    .limit(1);
  if (!last?.at) return 0;
  return Math.max(0, OTP_COOLDOWN_MS - (Date.now() - last.at.getTime()));
}

/** Ruolo dell'utente per l'operazione di consumo (i ruoli utente sono un sottoinsieme di ActorRole). */
async function roleOf(userId: string): Promise<ActorRole> {
  const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return u?.role ?? "player";
}

/**
 * Un nuovo invio (o un cambio di indirizzo) invalida i codici precedenti dello stesso scopo. Invalidazione e
 * inserimento stanno in una transazione con la riga utente bloccata: due richieste simultanee non lasciano due codici aperti.
 */
async function storeCode(userId: string, kind: Kind, values: Omit<typeof v.$inferInsert, "userId" | "kind">) {
  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    await tx
      .update(v)
      .set({ consumedAt: new Date(), meta: { invalidated: true } })
      .where(and(eq(v.userId, userId), eq(v.kind, kind), isNull(v.consumedAt)));
    await tx.insert(v).values({ ...values, userId, kind });
  });
}

async function verifyRow(
  userId: string,
  kind: Kind,
  target: string,
  check: (row: typeof v.$inferSelect) => Promise<boolean>,
): Promise<RowResult> {
  const [row] = await db
    .select()
    .from(v)
    .where(and(eq(v.userId, userId), eq(v.kind, kind), eq(v.target, target), isNull(v.consumedAt)))
    .orderBy(desc(v.createdAt))
    .limit(1);
  if (!row) return { ok: false, reason: "not_found" };
  if (row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired" };
  // Incremento atomico: i tentativi si contano anche in parallelo.
  const [bumped] = await db
    .update(v)
    .set({ attempts: row.attempts + 1 })
    .where(and(eq(v.id, row.id), eq(v.attempts, row.attempts), isNull(v.consumedAt)))
    .returning({ attempts: v.attempts });
  if (!bumped || row.attempts >= row.maxAttempts) return { ok: false, reason: "locked" };
  let valid: boolean;
  try {
    valid = await check(row);
  } catch (e) {
    // Errore tecnico del provider: non e' un codice sbagliato, quindi il tentativo non va consumato.
    await db.update(v).set({ attempts: row.attempts }).where(and(eq(v.id, row.id), eq(v.attempts, row.attempts + 1), isNull(v.consumedAt)));
    throw e;
  }
  if (!valid) return { ok: false, reason: "invalid_code" };
  const done = await db.update(v).set({ consumedAt: new Date() }).where(and(eq(v.id, row.id), isNull(v.consumedAt))).returning({ id: v.id });
  return done.length ? { ok: true, row } : { ok: false, reason: "invalid_code" };
}

/* ───────────────────────── Email ───────────────────────── */

const isEmail = (e: string) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

/** Invio del codice via email per `email_otp` (verifica del nuovo indirizzo) e `reauth_otp` (conferma d'identita'). */
async function requestEmailCode(userId: string, kind: "email_otp" | "reauth_otp", email: string, subject: string, title: string, intro = "Il tuo codice di verifica è:", outro = "Il codice scade tra 10 minuti."): Promise<OtpRequestResult> {
  if (!isEmail(email)) return { ok: false, reason: "invalid_target" };
  const left = await cooldownLeft(userId, kind, email);
  if (left > 0) return { ok: false, reason: "cooldown", retryAfterSeconds: Math.ceil(left / 1000) };

  const actorRole = await roleOf(userId);
  return inShortOperation({ type: "verification", userId, actorRole, channel: "email" }, async () => {
    const code = generateCode();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);
    try {
      await sendEmail({
        to: email,
        subject,
        html: `<h2>${title}</h2><p>${intro}</p><h1>${code}</h1><p>${outro}</p>`,
      });
    } catch (e) {
      console.error("[otp] email send failed:", (e as Error).message);
      return { ok: false as const, reason: "send_failed" as const };
    }
    await storeCode(userId, kind, {
      target: email,
      codeHash: hashCode(userId, kind, email, code),
      maxAttempts: OTP_MAX_ATTEMPTS,
      expiresAt,
      lastSentAt: new Date(),
      method: "email",
    });
    return { ok: true as const, expiresAt };
  }, (r) => r.ok);
}

export async function requestEmailOtp(userId: string, emailRaw: string): Promise<OtpRequestResult> {
  return requestEmailCode(userId, "email_otp", emailRaw.trim().toLowerCase(), `${brand.serviceName} - Verifica email`, "Verifica il tuo indirizzo email");
}

/** Codice per confermare l'identita' di chi non ha la password: va all'email attuale dell'account. */
export async function requestReauthOtp(userId: string, emailRaw: string): Promise<OtpRequestResult> {
  return requestEmailCode(userId, "reauth_otp", emailRaw.trim().toLowerCase(), `${brand.serviceName} - Codice di conferma`, "Conferma che sei tu", "Hai chiesto di cambiare un recapito del tuo account. Il codice di conferma è:", "Il codice scade tra 10 minuti. Se non sei stato tu, ignora questa email: senza il codice non cambia nulla.");
}

const checkEmailCode = (userId: string, kind: "email_otp" | "reauth_otp", email: string, code: string) =>
  verifyRow(userId, kind, email, async (row) => safeEqual(row.codeHash, hashCode(userId, kind, email, code)));

/** Verifica il codice di conferma d'identita': non modifica alcun dato dell'utente. */
export async function verifyReauthOtp(userId: string, emailRaw: string, code: string): Promise<OtpVerifyResult> {
  const email = emailRaw.trim().toLowerCase();
  if (!isEmail(email) || !/^\d{6}$/.test(code)) return { ok: false, reason: "invalid_code" };
  const r = await checkEmailCode(userId, "reauth_otp", email, code);
  return r.ok ? { ok: true, changed: false, previous: null, unlinked: false } : r;
}

export async function verifyEmailOtp(userId: string, emailRaw: string, code: string): Promise<OtpVerifyResult> {
  const email = emailRaw.trim().toLowerCase();
  if (!isEmail(email) || !/^\d{6}$/.test(code)) return { ok: false, reason: "invalid_code" };
  const r = await checkEmailCode(userId, "email_otp", email, code);
  if (!r.ok) return r;
  // The address switches only now, with the proof of ownership; a taken address is a 409, not a 500.
  try {
    return await db.transaction(async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      if (!u) return { ok: false as const, reason: "not_found" as const };
      const differs = u.email !== email;
      const changed = differs && u.emailVerifiedAt !== null;
      let unlinked = false;
      await tx.update(users).set({ email, emailVerifiedAt: new Date() }).where(eq(users.id, userId));
      const link = await findActiveLink(userId, "email", tx);
      if (differs && link) {
        // il canale email segue l'indirizzo (conserva principale e data); se l'indirizzo e' attivo su un altro utente si scollega
        const owner = await findOwnerOfExternal("email", email, tx);
        if (owner && owner !== userId) unlinked = await revokeLink(userId, "email", tx);
        else await tx.update(schema.channelLinks).set({ externalUserId: email, chatId: email }).where(eq(schema.channelLinks.id, link.id));
      } else if (!link && u.emailVerifiedAt === null) {
        // prima verifica: il canale email si collega da solo, non principale
        await linkVerifiedEmail(tx, userId, email);
      }
      if (differs) {
        // i link di recupero password vecchi non si usano piu'
        await tx
          .update(v)
          .set({ consumedAt: new Date() })
          .where(and(eq(v.userId, userId), eq(v.kind, "password_reset"), isNull(v.consumedAt)));
        if (changed) await audit(tx, { type: "account.email_changed", entityType: "user", entityId: userId, actorUserId: userId, actorRole: u.role, payload: { unlinked: unlinked ? ["email"] : [] } });
      }
      return { ok: true as const, changed, previous: u.email, unlinked };
    });
  } catch (e) {
    const x = e as { code?: string; cause?: { code?: string } };
    if ((x.cause?.code ?? x.code) === "23505") return { ok: false, reason: "email_in_use" };
    throw e;
  }
}

/* ───────────────────────── Telefono ───────────────────────── */

export async function requestPhoneOtp(userId: string, phoneRaw: string, changeConfirmed = false): Promise<OtpRequestResult> {
  const phone = normalizePhone(phoneRaw);
  if (!phone) return { ok: false, reason: "invalid_target" };
  // Numero gia' verificato su un altro account: rifiuto senza dire quale.
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.phoneE164, phone), ne(users.id, userId), gt(users.phoneVerifiedAt, new Date(0))))
    .limit(1);
  if (taken) return { ok: false, reason: "phone_in_use" };
  const left = await cooldownLeft(userId, "phone_otp", phone);
  if (left > 0) return { ok: false, reason: "cooldown", retryAfterSeconds: Math.ceil(left / 1000) };

  const actorRole = await roleOf(userId);
  return inShortOperation({ type: "verification", userId, actorRole, channel: "system" }, async () => {
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);
    let providerRef: string;
    try {
      providerRef = (await sendVerification(phone)).providerRef;
    } catch (e) {
      console.error("[otp] phone send failed:", (e as Error).message);
      return { ok: false as const, reason: "send_failed" as const, retryable: e instanceof ProviderError && e.retryable };
    }
    await storeCode(userId, "phone_otp", {
      target: phone,
      maxAttempts: OTP_MAX_ATTEMPTS,
      expiresAt,
      lastSentAt: new Date(),
      method: "telnyx_verify",
      meta: { providerRef, changeConfirmed },
    });
    return { ok: true as const, expiresAt };
  }, (r) => r.ok);
}

export async function verifyPhoneOtp(userId: string, phoneRaw: string, code: string): Promise<OtpVerifyResult> {
  const phone = normalizePhone(phoneRaw);
  if (!phone || !/^\d{4,8}$/.test(code)) return { ok: false, reason: "invalid_code" };
  let r: RowResult;
  try {
    r = await verifyRow(userId, "phone_otp", phone, async () =>
      checkVerification(phone, code).catch((e) => {
        // Rifiuto definitivo del provider (4xx non ritentabile, es. codice scaduto/sconosciuto) = codice non valido;
        // errore tecnico (rete, 429, 5xx) = si propaga e il tentativo non viene contato.
        if (e instanceof ProviderError && !e.retryable) {
          console.error("[otp] phone verify rejected:", e.message);
          return false;
        }
        throw e;
      }),
    );
  } catch (e) {
    console.error("[otp] phone verify failed:", (e as Error).message);
    return { ok: false, reason: "send_failed" };
  }
  if (!r.ok) return r;
  return db.transaction(async (tx) => {
    // un numero alla volta: chi lo verifica per primo lo prende, l'altro trova il numero gia' occupato
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"phone:" + phone}))`);
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!u) return { ok: false as const, reason: "not_found" as const };
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.phoneE164, phone), ne(users.id, userId), gt(users.phoneVerifiedAt, new Date(0))))
      .limit(1);
    if (taken) return { ok: false as const, reason: "phone_in_use" as const };
    const changed = u.phoneVerifiedAt !== null && u.phoneE164 !== null && u.phoneE164 !== phone;
    // il cambio di un numero verificato vale solo se la richiesta del codice era stata fatta con la conferma d'identita'
    if (changed && (r.row.meta as { changeConfirmed?: boolean } | null)?.changeConfirmed !== true) return { ok: false as const, reason: "reauth_required" as const };
    let unlinked = false;
    await tx.update(users).set({ phoneE164: phone, phoneVerifiedAt: new Date() }).where(eq(users.id, userId));
    // il telefono del gestore e' il contatto di tutte le sue strutture
    if (u.role === "gestore") {
      const ids = await structureIdsOf(userId, tx);
      if (ids.length) await tx.update(structures).set({ contactPhoneE164: phone, updatedAt: new Date() }).where(inArray(structures.id, ids));
    }
    if (changed) {
      unlinked = await revokeLink(userId, "whatsapp", tx);
      await audit(tx, { type: "account.phone_changed", entityType: "user", entityId: userId, actorUserId: userId, actorRole: u.role, payload: { unlinked: unlinked ? ["whatsapp"] : [] } });
    }
    return { ok: true as const, changed, previous: null, unlinked };
  });
}

export const phoneOtpProviderEnabled = () => features.providers.telnyxVerify;
