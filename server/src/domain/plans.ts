/**
 * Piani del giocatore e della struttura (Trello #115): prova -> gratuito (senza WhatsApp, con tetto di token) -> a pagamento.
 * Stripe (#116): `billing` viene dall'ultimo abbonamento del soggetto (billing/view.ts); senza chiavi e' `NO_BILLING`.
 */
import { and, asc, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import { planCopy } from "../agent/copy";
import type { BillingInfo, PlayerPlan, PlayerPlanResponse, ServiceState } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { env } from "../config/env";
import { domainConfig } from "./config";
import { enqueueNotification } from "./ports";
import { audit, type Tx } from "./tx";
import { addDays, localToUtc, utcToLocal } from "./time";
import { setPrimaryLink } from "../channels/linking/links";
import { billingView, hadEndedSubscription } from "../billing/view";
import { waWindowOpen } from "../channels/wa-window";

const { users, channelLinks, structures } = schema;
const DAY_MS = 86_400_000;

/** Fine della prova che parte ora: la durata si fissa all'inizio, cambiare l'impostazione non muove le prove in corso. */
export const playerTrialEnd = (start: Date): Date => new Date(start.getTime() + domainConfig.playerTrialDays * DAY_MS);
export const gestoreTrialEnd = (start: Date): Date => new Date(start.getTime() + domainConfig.gestoreTrialDays * DAY_MS);

/**
 * La prova del gestore parte quando la struttura e' `active` E ha un gestore registrato (D61): vale l'evento che arriva per ultimo
 * (attivazione, accettazione dell'invito, assegnazione del gestore). Se il servizio e' ancora `setup` passa a `trial`; durata dall'impostazione
 * admin (unica per tutte le strutture), fissata all'inizio. Da chiamare nella stessa transazione dell'evento.
 */
export async function startStructureTrialIfSetup(tx: Pick<Tx, "update">, structureId: string, now: Date = new Date()): Promise<boolean> {
  const rows = await tx
    .update(structures)
    .set({ serviceState: "trial", serviceStateChangedAt: now, trialStartedAt: now, trialEndsAt: gestoreTrialEnd(now) })
    .where(and(eq(structures.id, structureId), eq(structures.serviceState, "setup"), eq(structures.status, "active"), isNotNull(structures.managerUserId)))
    .returning({ id: structures.id });
  return rows.length > 0;
}

export const NO_BILLING: BillingInfo = { available: false, subscription: null };

/** Il piano comprende WhatsApp? Solo il gratuito no. */
export const planIncludesWhatsApp = (plan: PlayerPlan): boolean => plan !== "free";

export async function playerHasWhatsApp(userId: string): Promise<boolean> {
  const [u] = await db.select({ plan: users.playerPlan }).from(users).where(eq(users.id, userId));
  return u ? planIncludesWhatsApp(u.plan) : false;
}

/** Giocatore il cui piano non comprende WhatsApp (gli altri ruoli: mai escluso). */
export async function whatsappExcluded(userId: string): Promise<boolean> {
  const [u] = await db.select({ role: users.role, plan: users.playerPlan }).from(users).where(eq(users.id, userId));
  return u?.role === "player" && !planIncludesWhatsApp(u.plan);
}

/** Tutte le strutture del gestore hanno il servizio scaduto (nuove operazioni sospese)? Senza strutture: no. */
export async function gestoreServiceExpired(userId: string): Promise<boolean> {
  const { structureMembers } = schema;
  const rows = await db
    .select({ id: structures.id, state: structures.serviceState })
    .from(structures)
    .leftJoin(structureMembers, eq(structureMembers.structureId, structures.id))
    .where(and(inArray(structures.status, ["active", "suspended"]), or(eq(structures.managerUserId, userId), eq(structureMembers.userId, userId))));
  return rows.length > 0 && rows.every((r) => r.state === "expired");
}

/**
 * Testo fisso che sostituisce l'agente su un canale in ingresso (Trello #115), o null se il turno prosegue:
 * giocatore su WhatsApp con piano senza WhatsApp; gestore con il servizio scaduto (qualunque canale).
 */
export async function planBlockText(userId: string, role: "player" | "gestore" | "admin" | string, channel: "whatsapp" | "telegram" | "pwa" = "whatsapp"): Promise<string | null> {
  if (role === "gestore") return (await gestoreServiceExpired(userId)) ? planCopy().gestoreExpiredChat : null;
  if (role === "player" && channel === "whatsapp" && (await whatsappExcluded(userId))) return planCopy().waExcluded;
  return null;
}

type PlanUser = { id: string; playerPlan: PlayerPlan; playerTrialStartedAt: Date | null; playerTrialEndsAt?: Date | null; playerPlanChangedAt: Date | null };

/** Mezzanotte (Europe/Rome) che apre il giorno di `now` e quella che lo chiude. */
export function romeDayBounds(now = new Date()): { start: Date; next: Date } {
  const p = utcToLocal(now);
  const n = addDays(p, 1);
  return { start: localToUtc(p.year, p.month, p.day, 0, 0), next: localToUtc(n.year, n.month, n.day, 0, 0) };
}

/** Token OpenAI consumati oggi (da mezzanotte, ora italiana) dalle operazioni del giocatore: input, input in cache, output e ragionamento sono voci distinte. */
export async function tokensUsedToday(userId: string, now = new Date()): Promise<number> {
  const { usageEvents, operations } = schema;
  const [r] = await db
    .select({ total: sql<number>`coalesce(sum(${usageEvents.quantity}), 0)::float8` })
    .from(usageEvents)
    .innerJoin(operations, eq(operations.id, usageEvents.operationId))
    .where(
      and(
        eq(operations.userId, userId),
        sql`${operations.type} <> 'session_review'`,
        eq(usageEvents.provider, "openai"),
        eq(usageEvents.unit, "token"),
        inArray(usageEvents.metric, ["input_tokens", "cached_input_tokens", "output_tokens", "reasoning_tokens"]),
        gte(usageEvents.occurredAt, romeDayBounds(now).start),
      ),
    );
  return Number(r?.total ?? 0);
}

/**
 * Tetto di sicurezza (ogni piano, gestori compresi): token OpenAI delle ultime 24 ore. Conta chi ha scritto (la sessione), non il titolare
 * dell'operazione: la risposta di un gestore a una verifica finisce sull'operazione di quella verifica.
 */
export async function tokenCeilingReached(userId: string, now = new Date(), conn: Pick<Tx, "select"> = db): Promise<boolean> {
  const { usageEvents, operations, agentSessions } = schema;
  const [r] = await conn
    .select({ total: sql<number>`coalesce(sum(${usageEvents.quantity}), 0)::float8` })
    .from(usageEvents)
    .innerJoin(agentSessions, eq(agentSessions.id, usageEvents.sessionId))
    .innerJoin(operations, eq(operations.id, usageEvents.operationId))
    .where(
      and(
        eq(agentSessions.userId, userId),
        sql`${operations.type} <> 'session_review'`,
        eq(usageEvents.provider, "openai"),
        eq(usageEvents.unit, "token"),
        gte(usageEvents.occurredAt, new Date(now.getTime() - DAY_MS)),
      ),
    );
  return Number(r?.total ?? 0) >= domainConfig.agentTokensPerDay;
}

/** Il giocatore ha esaurito il tetto giornaliero del piano gratuito? Altri piani: mai. */
export async function dailyCapReached(userId: string, now = new Date()): Promise<boolean> {
  const [u] = await db.select({ plan: users.playerPlan }).from(users).where(eq(users.id, userId));
  if (u?.plan !== "free") return false;
  const cap = domainConfig.playerFreeDailyTokens;
  return cap <= 0 || (await tokensUsedToday(userId, now)) >= cap;
}

export async function playerPlanView(u: PlanUser, now = new Date()): Promise<PlayerPlanResponse> {
  const endsAt = u.playerTrialStartedAt ? (u.playerTrialEndsAt ?? playerTrialEnd(u.playerTrialStartedAt)) : null;
  const trialDays = u.playerTrialStartedAt && endsAt ? Math.round((endsAt.getTime() - u.playerTrialStartedAt.getTime()) / DAY_MS) : domainConfig.playerTrialDays;
  let usage: PlayerPlanResponse["usage"] = null;
  if (u.playerPlan === "free") {
    const cap = domainConfig.playerFreeDailyTokens;
    const used = await tokensUsedToday(u.id, now);
    usage = { pct: cap > 0 ? Math.min(100, Math.floor((used * 100) / cap)) : 100, reached: cap <= 0 || used >= cap, resetsAt: romeDayBounds(now).next.toISOString() };
  }
  return {
    plan: u.playerPlan,
    planChangedAt: u.playerPlanChangedAt?.toISOString() ?? null,
    trialStartedAt: u.playerTrialStartedAt?.toISOString() ?? null,
    trialDays,
    trialEndsAt: endsAt?.toISOString() ?? null,
    daysRemaining: u.playerPlan === "trial" && endsAt ? Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS)) : null,
    priceEur: domainConfig.playerPlanPriceEur,
    whatsappIncluded: planIncludesWhatsApp(u.playerPlan),
    dailyTokenCap: u.playerPlan === "free" ? domainConfig.playerFreeDailyTokens : null,
    usage,
    billing: await billingView({ subject: "player", userId: u.id }),
  };
}

export interface DemoteResult {
  wasWhatsAppPrimary: boolean;
  newPrimary: "telegram" | "pwa" | null;
}

/**
 * Il giocatore passa al piano gratuito: WhatsApp non puo' restare il canale principale. Il link non si revoca.
 * Con Telegram collegato diventa lui il principale; altrimenti nessun link e' principale (il canale e' la PWA).
 */
export async function demoteWhatsAppPrimary(userId: string): Promise<DemoteResult> {
  const links = await db.select().from(channelLinks).where(and(eq(channelLinks.userId, userId), eq(channelLinks.status, "active")));
  const primary = links.find((l) => l.isPrimary);
  if (!primary || primary.provider !== "whatsapp") return { wasWhatsAppPrimary: false, newPrimary: null };
  if (links.some((l) => l.provider === "telegram") && (await setPrimaryLink(userId, "telegram"))) return { wasWhatsAppPrimary: true, newPrimary: "telegram" };
  await db.update(channelLinks).set({ isPrimary: false }).where(and(eq(channelLinks.userId, userId), eq(channelLinks.isPrimary, true)));
  return { wasWhatsAppPrimary: true, newPrimary: null };
}

export interface SetPlanResult {
  changed: boolean;
  demote: DemoteResult | null;
}

/** Cambia il piano. `opts.from`: cambia solo se il piano attuale e' uno di questi (guardia contro i doppi passaggi). */
export async function setPlayerPlan(userId: string, plan: PlayerPlan, actor: "admin" | "system" | "billing", opts: { from?: PlayerPlan | PlayerPlan[]; now?: Date } = {}): Promise<SetPlanResult> {
  const now = opts.now ?? new Date();
  const changed = await db.transaction(async (tx) => {
    const [before] = await tx.select({ plan: users.playerPlan }).from(users).where(and(eq(users.id, userId), eq(users.role, "player"))).for("update");
    if (!before || (opts.from && ![opts.from].flat().includes(before.plan))) return false;
    await tx
      .update(users)
      .set({ playerPlan: plan, playerPlanChangedAt: now, ...(plan === "trial" ? { playerTrialStartedAt: now, playerTrialEndsAt: playerTrialEnd(now) } : {}) })
      .where(eq(users.id, userId));
    await audit(tx, {
      type: "player.plan_changed",
      entityType: "user",
      entityId: userId,
      actorRole: actor === "admin" ? "admin" : "system",
      payload: { from: before.plan, to: plan, actor },
    });
    return true;
  });
  if (!changed) return { changed: false, demote: null };
  return { changed, demote: plan === "free" ? await demoteWhatsAppPrimary(userId) : null };
}

/**
 * Canale forzato dell'avviso di uscita dal piano: WhatsApp se era il principale e il messaggio puo' partire (template configurato
 * o finestra di 24h aperta), altrimenti null (il canale principale nuovo).
 */
export async function planExitChannel(userId: string, demote: DemoteResult | null, now: Date, hasTemplate: boolean): Promise<string | null> {
  if (!demote?.wasWhatsAppPrimary) return null;
  const [wa] = await db
    .select({ chatId: channelLinks.chatId, externalUserId: channelLinks.externalUserId })
    .from(channelLinks)
    .where(and(eq(channelLinks.userId, userId), eq(channelLinks.provider, "whatsapp"), eq(channelLinks.status, "active")))
    .limit(1);
  const address = wa?.chatId ?? wa?.externalUserId;
  return address && (hasTemplate || (await waWindowOpen(db, address, now).catch(() => false))) ? "whatsapp" : null;
}

/**
 * Prove dei giocatori scadute -> piano gratuito, con UN avviso finale. Il passaggio condizionato (`from: "trial"`) e' la guardia:
 * un secondo giro non trova piu' la riga. Con WhatsApp principale l'avviso parte su WhatsApp se la finestra di 24h e' aperta
 * (messaggio libero) o se il template `TELNYX_WA_TEMPLATE_TRIAL_ENDED` e' configurato (template a finestra chiusa); altrimenti sul nuovo
 * canale principale.
 */
export async function sweepExpiredPlayerTrials(now = new Date()): Promise<string[]> {
  const days = domainConfig.playerTrialDays;
  const rows = await db
    .select({ id: users.id, firstName: users.firstName })
    .from(users)
    .where(
      and(
        eq(users.role, "player"),
        eq(users.playerPlan, "trial"),
        isNotNull(users.playerTrialStartedAt),
        sql`coalesce(${users.playerTrialEndsAt}, ${users.playerTrialStartedAt} + make_interval(days => ${days})) <= ${now}`,
      ),
    )
    .orderBy(asc(users.playerTrialStartedAt));
  const moved: string[] = [];
  for (const { id, firstName } of rows) {
    const r = await setPlayerPlan(id, "free", "system", { from: "trial", now });
    if (!r.changed) continue;
    moved.push(id);
    const channel = await planExitChannel(id, r.demote, now, Boolean(env.TELNYX_WA_TEMPLATE_TRIAL_ENDED));
    await enqueueNotification(db, { kind: "player.trial_ended", userId: id, channel, payload: { firstName, newPrimary: r.demote?.newPrimary ?? null, movedFromWhatsApp: r.demote?.wasWhatsAppPrimary ?? false } });
  }
  return moved;
}

/* ───────────── Struttura ───────────── */

type TrialStructure = { id: string; serviceState: ServiceState; serviceStateChangedAt: Date | null; trialStartedAt: Date | null; trialEndsAt?: Date | null };

const trialEndOf = (startedAt: Date, endsAt: Date | null | undefined): Date => endsAt ?? gestoreTrialEnd(startedAt);
const remainingDays = (endsAt: Date, now: Date) => Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS);

export interface StructureBilling {
  billing: BillingInfo;
  endedAfterPaid: boolean;
}

export function structureTrialView(s: TrialStructure, now = new Date(), extra: StructureBilling = { billing: NO_BILLING, endedAfterPaid: false }) {
  const endsAt = s.trialStartedAt ? trialEndOf(s.trialStartedAt, s.trialEndsAt) : null;
  return {
    structureId: s.id,
    serviceState: s.serviceState,
    changedAt: s.serviceStateChangedAt?.toISOString() ?? null,
    trialStartedAt: s.trialStartedAt?.toISOString() ?? null,
    trialDays: s.trialStartedAt && endsAt ? Math.round((endsAt.getTime() - s.trialStartedAt.getTime()) / DAY_MS) : domainConfig.gestoreTrialDays,
    daysRemaining: endsAt ? Math.max(0, remainingDays(endsAt, now)) : null,
    trialEndsAt: endsAt?.toISOString() ?? null,
    endedAfterPaid: extra.endedAfterPaid,
    priceEur: domainConfig.gestorePlanPriceEur,
    billing: extra.billing,
  };
}

/** Come `structureTrialView`, con abbonamento Stripe e «terminato dopo un pagamento» letti dal DB. */
export async function structureServiceView(s: TrialStructure, now = new Date()) {
  return structureTrialView(s, now, {
    billing: await billingView({ subject: "structure", structureId: s.id }),
    endedAfterPaid: s.serviceState === "expired" && (await hadEndedSubscription(s.id)),
  });
}

/** `trial` con 3 giorni o meno -> `ending`; `trial`/`ending` a 0 giorni -> `expired` (con avviso al gestore). Ritorna gli id spostati. */
export async function sweepStructureTrials(now = new Date()): Promise<{ ending: string[]; expired: string[] }> {
  const rows = await db
    .select({ id: structures.id, state: structures.serviceState, startedAt: structures.trialStartedAt, endsAt: structures.trialEndsAt, managerUserId: structures.managerUserId, name: structures.name })
    .from(structures)
    .where(and(inArray(structures.serviceState, ["trial", "ending"]), isNotNull(structures.trialStartedAt)));
  const out = { ending: [] as string[], expired: [] as string[] };
  for (const s of rows) {
    const left = remainingDays(trialEndOf(s.startedAt!, s.endsAt), now);
    const next: "ending" | "expired" | null = left <= 0 ? "expired" : s.state === "trial" && left <= 3 ? "ending" : null;
    if (!next) continue;
    const moved = await db.transaction(async (tx) => {
      const [u] = await tx
        .update(structures)
        .set({ serviceState: next, serviceStateChangedAt: now })
        .where(and(eq(structures.id, s.id), eq(structures.serviceState, s.state)))
        .returning({ id: structures.id });
      if (!u) return false;
      if (next === "ending" && s.managerUserId) {
        await enqueueNotification(tx, { kind: "gestore.trial_ending", userId: s.managerUserId, structureId: s.id, payload: { structureName: s.name, daysLeft: Math.max(1, left) } });
      }
      if (next === "expired" && s.managerUserId) {
        await enqueueNotification(tx, { kind: "gestore.trial_expired", userId: s.managerUserId, structureId: s.id, payload: { structureName: s.name } });
      }
      return true;
    });
    if (moved) out[next].push(s.id);
  }
  return out;
}
