/**
 * OTP email (Resend) e telefono (Telnyx Verify), persistiti in `verifications` (docs/02 §2.2).
 * Contratto per le route /api/auth/{email,phone}/otp/* (task 5):
 *   requestEmailOtp / verifyEmailOtp / requestPhoneOtp / verifyPhoneOtp
 * Ogni esito e' un oggetto { ok, reason? }; le route scelgono lo status HTTP.
 */
import { randomInt } from "node:crypto";
import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";
import { brand, features } from "../../config/env";
import { db, schema } from "../../db/client";
import { ProviderError } from "../../metering/providers/errors";
import { sendEmail } from "../../metering/providers/resend";
import { checkVerification, sendVerification } from "../../metering/providers/telnyx-verify";
import { inShortOperation } from "../ops";
import { normalizePhone } from "../phone";
import { hmacHex, safeEqual } from "../secrets";
import { env } from "../../config/env";

const { verifications: v, users } = schema;

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_COOLDOWN_MS = 60_000;
export const OTP_MAX_ATTEMPTS = 5;

export type OtpRequestResult =
  | { ok: true; expiresAt: Date }
  | { ok: false; reason: "invalid_target" | "cooldown" | "phone_in_use" | "send_failed"; retryAfterSeconds?: number };
export type OtpVerifyResult = { ok: true } | { ok: false; reason: "invalid_code" | "expired" | "locked" | "not_found" | "email_in_use" | "send_failed" };

const generateCode = () => randomInt(0, 1_000_000).toString().padStart(6, "0");
const hashCode = (userId: string, kind: string, target: string, code: string) =>
  hmacHex(env.SESSION_SECRET, `${kind}|${userId}|${target}|${code}`);

async function cooldownLeft(userId: string, kind: "email_otp" | "phone_otp", target: string): Promise<number> {
  const [last] = await db
    .select({ at: v.lastSentAt })
    .from(v)
    .where(and(eq(v.userId, userId), eq(v.kind, kind), eq(v.target, target)))
    .orderBy(desc(v.createdAt))
    .limit(1);
  if (!last?.at) return 0;
  return Math.max(0, OTP_COOLDOWN_MS - (Date.now() - last.at.getTime()));
}

/** Un nuovo invio (o un cambio di indirizzo) invalida i codici precedenti dello stesso scopo. */
async function invalidatePrevious(userId: string, kind: "email_otp" | "phone_otp") {
  await db
    .update(v)
    .set({ consumedAt: new Date(), meta: { invalidated: true } })
    .where(and(eq(v.userId, userId), eq(v.kind, kind), isNull(v.consumedAt)));
}

async function verifyRow(
  userId: string,
  kind: "email_otp" | "phone_otp",
  target: string,
  check: (row: typeof v.$inferSelect) => Promise<boolean>,
): Promise<OtpVerifyResult> {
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
  return done.length ? { ok: true } : { ok: false, reason: "invalid_code" };
}

/* ───────────────────────── Email ───────────────────────── */

const isEmail = (e: string) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function requestEmailOtp(userId: string, emailRaw: string): Promise<OtpRequestResult> {
  const email = emailRaw.trim().toLowerCase();
  if (!isEmail(email)) return { ok: false, reason: "invalid_target" };
  const left = await cooldownLeft(userId, "email_otp", email);
  if (left > 0) return { ok: false, reason: "cooldown", retryAfterSeconds: Math.ceil(left / 1000) };

  return inShortOperation({ type: "verification", userId, actorRole: "player", channel: "email" }, async () => {
    const code = generateCode();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);
    const subject = `${brand.serviceName} - Verifica email`;
    try {
      await sendEmail({
        to: email,
        subject,
        html: `<h2>Verifica il tuo indirizzo email</h2><p>Il tuo codice di verifica è:</p><h1>${code}</h1><p>Il codice scade tra 10 minuti.</p>`,
      });
    } catch (e) {
      console.error("[otp] email send failed:", (e as Error).message);
      return { ok: false as const, reason: "send_failed" as const };
    }
    await invalidatePrevious(userId, "email_otp");
    await db.insert(v).values({
      userId,
      kind: "email_otp",
      target: email,
      codeHash: hashCode(userId, "email_otp", email, code),
      maxAttempts: OTP_MAX_ATTEMPTS,
      expiresAt,
      lastSentAt: new Date(),
      method: "email",
    });
    return { ok: true as const, expiresAt };
  }, (r) => r.ok);
}

export async function verifyEmailOtp(userId: string, emailRaw: string, code: string): Promise<OtpVerifyResult> {
  const email = emailRaw.trim().toLowerCase();
  if (!isEmail(email) || !/^\d{6}$/.test(code)) return { ok: false, reason: "invalid_code" };
  const r = await verifyRow(userId, "email_otp", email, async (row) =>
    safeEqual(row.codeHash, hashCode(userId, "email_otp", email, code)),
  );
  if (!r.ok) return r;
  // The address switches only now, with the proof of ownership; a taken address is a 409, not a 500.
  try {
    await db.transaction(async (tx) => {
      await tx.update(users).set({ email, emailVerifiedAt: new Date() }).where(eq(users.id, userId));
    });
  } catch (e) {
    const x = e as { code?: string; cause?: { code?: string } };
    if ((x.cause?.code ?? x.code) === "23505") return { ok: false, reason: "email_in_use" };
    throw e;
  }
  return r;
}

/* ───────────────────────── Telefono ───────────────────────── */

export async function requestPhoneOtp(userId: string, phoneRaw: string): Promise<OtpRequestResult> {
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

  return inShortOperation({ type: "verification", userId, actorRole: "player", channel: "system" }, async () => {
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);
    let providerRef: string;
    try {
      providerRef = (await sendVerification(phone)).providerRef;
    } catch (e) {
      console.error("[otp] phone send failed:", (e as Error).message);
      return { ok: false as const, reason: "send_failed" as const, retryable: e instanceof ProviderError && e.retryable };
    }
    await invalidatePrevious(userId, "phone_otp");
    await db.insert(v).values({
      userId,
      kind: "phone_otp",
      target: phone,
      maxAttempts: OTP_MAX_ATTEMPTS,
      expiresAt,
      lastSentAt: new Date(),
      method: "telnyx_verify",
      meta: { providerRef },
    });
    return { ok: true as const, expiresAt };
  }, (r) => r.ok);
}

export async function verifyPhoneOtp(userId: string, phoneRaw: string, code: string): Promise<OtpVerifyResult> {
  const phone = normalizePhone(phoneRaw);
  if (!phone || !/^\d{4,8}$/.test(code)) return { ok: false, reason: "invalid_code" };
  let r: OtpVerifyResult;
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
  if (r.ok) await db.update(users).set({ phoneE164: phone, phoneVerifiedAt: new Date() }).where(eq(users.id, userId));
  return r;
}

export const phoneOtpProviderEnabled = () => features.providers.telnyxVerify;
