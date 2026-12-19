/**
 * OTP email (Resend) e telefono (Telnyx Verify), persistiti in `verifications` (docs/02 §2.2).
 * Contratto per le route /api/auth/{email,phone}/otp/* (task 5):
 *   requestEmailOtp / verifyEmailOtp / requestPhoneOtp / verifyPhoneOtp
 * Ogni esito e' un oggetto { ok, reason? }; le route scelgono lo status HTTP.
 */
import { randomInt } from "node:crypto";
import { or, and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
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
import { EMAIL_ADDRESS_DAILY_MAX, EMAIL_ADDRESS_USER_DAILY_MAX, PHONE_NUMBER_USER_DAILY_MAX, SEND_CAPS, SEND_DAY_MS, sendLimits } from "./send-limits";
import { isOtpDestinationAllowed, normalizePhone } from "../phone";
import { hmacHex, safeEqual } from "../secrets";
import { env } from "../../config/env";

const { verifications: v, users, structures } = schema;

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_COOLDOWN_MS = 60_000;
export const OTP_MAX_ATTEMPTS = 5;

export type OtpRequestResult =
  | { ok: true; expiresAt: Date }
  | { ok: false; reason: "invalid_target" | "cooldown" | "phone_in_use" | "send_failed"; retryAfterSeconds?: number };
/** `changed`: c'era un recapito verificato diverso dal nuovo; `previous`: vecchia email (solo per l'email); `unlinked`: il canale legato era attivo ed e' stato scollegato (solo WhatsApp: il canale email passa al nuovo indirizzo). */
export type OtpVerifyResult = { ok: true; changed: boolean; previous: string | null; unlinked: boolean } | { ok: false; reason: "invalid_code" | "expired" | "locked" | "not_found" | "email_in_use" | "phone_in_use" | "send_failed" | "reauth_required" };
type Kind = "email_otp" | "phone_otp" | "reauth_otp";
type RowResult = { ok: true; row: typeof v.$inferSelect } | { ok: false; reason: Extract<OtpVerifyResult, { ok: false }>["reason"] };

const generateCode = () => randomInt(0, 1_000_000).toString().padStart(6, "0");
const hashCode = (userId: string, kind: string, target: string, code: string) =>
  hmacHex(env.SESSION_SECRET, `${kind}|${userId}|${target}|${code}`);

/** Ruolo dell'utente per l'operazione di consumo (i ruoli utente sono un sottoinsieme di ActorRole). */
async function roleOf(userId: string): Promise<ActorRole> {
  const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return u?.role ?? "player";
}

type SendKind = Kind | "password_reset";
type Reservation = { ok: true; id: string; expiresAt: Date } | { ok: false; reason: "cooldown"; retryAfterSeconds: number };

/**
 * Prenota un invio prima di chiamare il provider: controlli e riga stanno nella stessa transazione con la riga utente
 * bloccata, cosi' richieste simultanee non superano attesa e limiti. La riga nasce gia' consumata (codice inutilizzabile):
 * la apre `activateSend` a invio riuscito; fino ad allora resta valido il codice precedente.
 */
export async function reserveSend(userId: string, kind: SendKind, values: { target: string; ttlMs: number; codeHash?: string; method: string }): Promise<Reservation> {
  return db.transaction(async (tx) => {
    const [u] = await tx.select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).for("update");
    const now = Date.now();
    const rows = await tx
      .select({ at: v.createdAt, sentAt: v.lastSentAt, target: v.target })
      .from(v)
      .where(and(eq(v.userId, userId), eq(v.kind, kind), gt(v.createdAt, new Date(now - SEND_DAY_MS))))
      .orderBy(desc(v.createdAt));
    // il telefono ha una sola attesa per utente, qualunque sia il numero; l'email una per indirizzo
    const perTarget = kind === "email_otp" || kind === "reauth_otp";
    let wait = 0;
    for (const r of rows) if (r.sentAt && (!perTarget || r.target === values.target)) wait = Math.max(wait, r.sentAt.getTime() + OTP_COOLDOWN_MS - now);
    for (const c of SEND_CAPS[kind]) {
      const nth = rows[c.max - 1];
      if (nth) wait = Math.max(wait, nth.at.getTime() + c.windowMs - now);
    }
    if (kind === "phone_otp") {
      const own = rows.filter((r) => r.target === values.target)[PHONE_NUMBER_USER_DAILY_MAX - 1];
      if (own) wait = Math.max(wait, own.at.getTime() + SEND_DAY_MS - now);
    }
    if (wait <= 0 && kind === "phone_otp") {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('otp:phone:global'))`);
      const sentInDay = and(eq(v.kind, "phone_otp"), gt(v.createdAt, new Date(now - SEND_DAY_MS)), sql`${v.meta}->>'unsent' is distinct from 'true'`);
      const nthSend = (where: typeof sentInDay, max: number) => tx.select({ at: v.createdAt }).from(v).where(where).orderBy(desc(v.createdAt)).offset(max - 1).limit(1);
      const [sameNumber] = await nthSend(and(sentInDay, eq(v.target, values.target)), sendLimits.phoneNumberDailyMax);
      if (sameNumber) wait = Math.max(1, sameNumber.at.getTime() + SEND_DAY_MS - now);
      const [nth] = await nthSend(sentInDay, sendLimits.phoneGlobalDailyMax);
      if (nth) {
        console.error(`[otp] tetto globale raggiunto: ${sendLimits.phoneGlobalDailyMax} SMS di verifica in 24 ore, invii sospesi`);
        wait = Math.max(wait, 1, nth.at.getTime() + SEND_DAY_MS - now);
      }
    }
    // email verso un indirizzo che nessuno ha ancora dimostrato suo: tetti per indirizzo e per tutto il servizio
    if (kind !== "phone_otp" && !(u?.emailVerifiedAt && u.email === values.target)) {
      const own = rows.filter((r) => r.target === values.target)[EMAIL_ADDRESS_USER_DAILY_MAX - 1];
      if (own) wait = Math.max(wait, own.at.getTime() + SEND_DAY_MS - now);
      if (wait <= 0) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('otp:email:global'))`);
        const unproven = and(
          inArray(v.kind, ["email_otp", "reauth_otp", "password_reset"]),
          gt(v.createdAt, new Date(now - SEND_DAY_MS)),
          sql`${v.meta}->>'unsent' is distinct from 'true'`,
          or(isNull(users.emailVerifiedAt), sql`${v.target} is distinct from ${users.email}`),
        );
        const nthSend = (where: typeof unproven, max: number) =>
          tx.select({ at: v.createdAt }).from(v).innerJoin(users, eq(users.id, v.userId)).where(where).orderBy(desc(v.createdAt)).offset(max - 1).limit(1);
        const [sameAddress] = await nthSend(and(unproven, eq(v.target, values.target)), EMAIL_ADDRESS_DAILY_MAX);
        if (sameAddress) wait = Math.max(1, sameAddress.at.getTime() + SEND_DAY_MS - now);
        const [nth] = await nthSend(unproven, sendLimits.emailGlobalDailyMax);
        if (nth) {
          console.error(`[otp] tetto globale raggiunto: ${sendLimits.emailGlobalDailyMax} email in 24 ore verso indirizzi non verificati, invii sospesi`);
          wait = Math.max(wait, 1, nth.at.getTime() + SEND_DAY_MS - now);
        }
      }
    }
    if (wait > 0) return { ok: false as const, reason: "cooldown" as const, retryAfterSeconds: Math.ceil(wait / 1000) };
    const at = new Date(now);
    const expiresAt = new Date(now + values.ttlMs);
    const [row] = await tx
      .insert(v)
      .values({ userId, kind, target: values.target, codeHash: values.codeHash ?? null, method: values.method, maxAttempts: OTP_MAX_ATTEMPTS, expiresAt, createdAt: at, lastSentAt: at, consumedAt: at, meta: { reserved: true } })
      .returning({ id: v.id });
    return { ok: true as const, id: row!.id, expiresAt };
  });
}

/** Invio riuscito: il nuovo codice diventa l'unico aperto del suo scopo (riga utente bloccata, mai due codici aperti). */
export async function activateSend(userId: string, kind: SendKind, id: string, meta: Record<string, unknown> | null = null): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    await tx
      .update(v)
      .set({ consumedAt: new Date(), meta: { invalidated: true } })
      .where(and(eq(v.userId, userId), eq(v.kind, kind), isNull(v.consumedAt)));
    await tx.update(v).set({ consumedAt: null, meta }).where(eq(v.id, id));
  });
}

/**
 * Invio fallito: nessun codice utilizzabile e nessuna attesa di 60 s, ma il tentativo conta nei limiti dell'utente.
 * `unsent` (rifiuto esplicito del provider, nessun SMS partito) lo toglie dal tetto globale: un guasto non lo esaurisce.
 */
export async function failSend(id: string, unsent = false): Promise<void> {
  await db.update(v).set({ lastSentAt: null, meta: { failed: true, unsent } }).where(eq(v.id, id));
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
  const code = generateCode();
  const slot = await reserveSend(userId, kind, { target: email, ttlMs: OTP_TTL_MS, codeHash: hashCode(userId, kind, email, code), method: "email" });
  if (!slot.ok) return slot;

  const actorRole = await roleOf(userId);
  return inShortOperation({ type: "verification", userId, actorRole, channel: "email" }, async () => {
    try {
      await sendEmail({
        to: email,
        subject,
        html: `<h2>${title}</h2><p>${intro}</p><h1>${code}</h1><p>${outro}</p>`,
      });
    } catch (e) {
      console.error("[otp] email send failed:", (e as Error).message);
      await failSend(slot.id);
      return { ok: false as const, reason: "send_failed" as const };
    }
    await activateSend(userId, kind, slot.id);
    return { ok: true as const, expiresAt: slot.expiresAt };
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
      // il nuovo indirizzo e' gia' il canale email attivo di un altro utente: il cambio fallisce e non modifica nulla
      const owner = differs ? await findOwnerOfExternal("email", email, tx) : null;
      if (owner && owner !== userId) return { ok: false as const, reason: "email_in_use" as const };
      const changed = differs && u.emailVerifiedAt !== null;
      await tx.update(users).set({ email, emailVerifiedAt: new Date() }).where(eq(users.id, userId));
      const link = await findActiveLink(userId, "email", tx);
      if (differs && link) {
        // il canale email segue l'indirizzo (conserva principale e data)
        await tx.update(schema.channelLinks).set({ externalUserId: email, chatId: email }).where(eq(schema.channelLinks.id, link.id));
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
        if (changed) await audit(tx, { type: "account.email_changed", entityType: "user", entityId: userId, actorUserId: userId, actorRole: u.role, payload: { unlinked: [] } });
      }
      return { ok: true as const, changed, previous: u.email, unlinked: false };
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
  if (!phone || !isOtpDestinationAllowed(phone)) return { ok: false, reason: "invalid_target" };
  // Numero gia' verificato su un altro account: rifiuto senza dire quale.
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.phoneE164, phone), ne(users.id, userId), gt(users.phoneVerifiedAt, new Date(0))))
    .limit(1);
  if (taken) return { ok: false, reason: "phone_in_use" };
  const slot = await reserveSend(userId, "phone_otp", { target: phone, ttlMs: OTP_TTL_MS, method: "telnyx_verify" });
  if (!slot.ok) return slot;

  const actorRole = await roleOf(userId);
  return inShortOperation({ type: "verification", userId, actorRole, channel: "system" }, async () => {
    let providerRef: string;
    try {
      providerRef = (await sendVerification(phone)).providerRef;
    } catch (e) {
      console.error("[otp] phone send failed:", (e as Error).message);
      // `code` c'e' solo se Telnyx ha risposto con un errore; dopo un timeout l'SMS potrebbe essere partito
      await failSend(slot.id, e instanceof ProviderError && e.code !== undefined);
      return { ok: false as const, reason: "send_failed" as const, retryable: e instanceof ProviderError && e.retryable };
    }
    await activateSend(userId, "phone_otp", slot.id, { providerRef, changeConfirmed });
    return { ok: true as const, expiresAt: slot.expiresAt };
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
