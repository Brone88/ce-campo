/**
 * Abbonamenti Stripe -> stato locale (Trello #116): riga in `subscriptions` e conseguenze sul piano del giocatore o sul servizio
 * della struttura. L'avviso parte solo quando lo stato derivato cambia davvero (le consegne doppie di Stripe non ne mandano due).
 */
import { and, eq, ne, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { db, schema } from "../db/client";
import { enqueueNotification } from "../domain/ports";
import { planExitChannel, setPlayerPlan } from "../domain/plans";
import { getStripe } from "./stripe";
import { ACCESS_STATUSES, liveSubscription, type SubscriptionRow } from "./view";

const { subscriptions, structures, users } = schema;

export { ACCESS_STATUSES };
const ENDED = new Set(["canceled", "unpaid", "incomplete_expired"]);

export type SubscriptionHint = { subject?: string; userId?: string; structureId?: string };

type Loose = { current_period_end?: number | null; price?: { id: string; unit_amount?: number | null } };

/** Campi della riga da un oggetto Subscription (la fine del periodo sta sugli item nelle versioni recenti dell'API). */
export function subscriptionFields(sub: Stripe.Subscription) {
  const item = sub.items?.data?.[0] as unknown as Loose | undefined;
  const end = item?.current_period_end ?? (sub as unknown as Loose).current_period_end ?? null;
  return {
    stripePriceId: item?.price?.id ?? null,
    status: sub.status as string,
    priceCents: item?.price?.unit_amount ?? null,
    currentPeriodEnd: end != null ? new Date(end * 1000) : null,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end || (sub as unknown as { cancel_at?: number | null }).cancel_at),
  };
}

/** Inserisce o aggiorna la riga dell'abbonamento; null se non si sa a chi appartiene. */
export async function upsertSubscription(sub: Stripe.Subscription, hint: SubscriptionHint = {}): Promise<SubscriptionRow | null> {
  const md = { ...hint, ...(sub.metadata ?? {}) } as SubscriptionHint;
  const [existing] = await db.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, sub.id));
  const subject = existing?.subject ?? md.subject;
  const userId = existing?.userId ?? md.userId;
  const structureId = existing?.structureId ?? md.structureId ?? null;
  if ((subject !== "player" && subject !== "structure") || !userId || (subject === "structure" && !structureId)) {
    console.error("[billing] abbonamento senza soggetto, ignorato:", sub.id);
    return null;
  }
  const fields = subscriptionFields(sub);
  const [row] = await db
    .insert(subscriptions)
    .values({ subject, userId, structureId: subject === "structure" ? structureId : null, stripeSubscriptionId: sub.id, ...fields })
    .onConflictDoUpdate({ target: subscriptions.stripeSubscriptionId, set: { ...fields, updatedAt: new Date() } })
    .returning();
  return row ?? null;
}

/**
 * Rilegge l'abbonamento da Stripe e lo applica. Gli eventi possono arrivare fuori ordine: il payload serve solo per l'id, lo stato
 * e' sempre quello fresco, e le elaborazioni dello stesso abbonamento si serializzano (lock di advisory).
 */
export async function syncSubscription(subscriptionId: string, hint: SubscriptionHint = {}): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${subscriptionId}))`);
    const sub = await getStripe().subscriptions.retrieve(subscriptionId);
    const row = await upsertSubscription(sub, hint);
    if (row) await applySubscriptionState(row);
  });
}

/** Stato locale derivato dallo stato Stripe: `paid`, `ended` o null (nessun cambio, es. `incomplete`). */
export const derivedState = (status: string): "paid" | "ended" | null => ((ACCESS_STATUSES as readonly string[]).includes(status) ? "paid" : ENDED.has(status) ? "ended" : null);

/** Applica lo stato della riga al piano del giocatore o al servizio della struttura. */
export async function applySubscriptionState(row: SubscriptionRow, now = new Date()): Promise<void> {
  const state = derivedState(row.status);
  if (!state) return;
  if (row.subject === "player") return applyPlayer(row, state, now);
  return applyStructure(row, state, now);
}

async function applyPlayer(row: SubscriptionRow, state: "paid" | "ended", now: Date): Promise<void> {
  if (state === "paid") {
    // pagare durante la prova la chiude: il piano diventa a pagamento subito
    await setPlayerPlan(row.userId, "paid", "billing", { from: ["trial", "free"], now });
    return;
  }
  // un abbonamento vecchio che finisce non toglie il piano se ne esiste uno nuovo in corso
  if (await liveSubscription({ subject: "player", userId: row.userId })) return;
  const r = await setPlayerPlan(row.userId, "free", "billing", { from: "paid", now });
  if (!r.changed) return;
  const [u] = await db.select({ firstName: users.firstName }).from(users).where(eq(users.id, row.userId));
  const channel = await planExitChannel(row.userId, r.demote, now, false);
  await enqueueNotification(db, {
    kind: "player.subscription_ended",
    userId: row.userId,
    channel,
    payload: { firstName: u?.firstName ?? null, newPrimary: r.demote?.newPrimary ?? null, movedFromWhatsApp: r.demote?.wasWhatsAppPrimary ?? false },
  });
}

async function applyStructure(row: SubscriptionRow, state: "paid" | "ended", now: Date): Promise<void> {
  const structureId = row.structureId;
  if (!structureId) return;
  if (state === "paid") {
    await db.update(structures).set({ serviceState: "active", serviceStateChangedAt: now }).where(and(eq(structures.id, structureId), ne(structures.serviceState, "active")));
    return;
  }
  if (await liveSubscription({ subject: "structure", structureId })) return;
  const [moved] = await db
    .update(structures)
    .set({ serviceState: "expired", serviceStateChangedAt: now })
    .where(and(eq(structures.id, structureId), eq(structures.serviceState, "active")))
    .returning({ name: structures.name, managerUserId: structures.managerUserId });
  const to = moved?.managerUserId ?? row.userId;
  if (moved) await enqueueNotification(db, { kind: "gestore.subscription_ended", userId: to, structureId, payload: { structureName: moved.name } });
}

/** `invoice.paid` / `invoice.payment_failed`: segno dell'ultimo pagamento; l'avviso di mancato pagamento e' uno per fattura. */
export async function recordInvoice(subscriptionId: string | null, failed: boolean): Promise<SubscriptionRow | null> {
  if (!subscriptionId) return null;
  const [row] = await db.update(subscriptions).set({ lastPaymentFailed: failed, updatedAt: new Date() }).where(eq(subscriptions.stripeSubscriptionId, subscriptionId)).returning();
  return row ?? null;
}

/** Notifica «pagamento non riuscito» al pagante (giocatore o gestore). */
export async function notifyPaymentFailed(row: SubscriptionRow): Promise<void> {
  if (row.subject === "player") {
    await enqueueNotification(db, { kind: "player.payment_failed", userId: row.userId, payload: {} });
    return;
  }
  const [s] = row.structureId ? await db.select({ name: structures.name, managerUserId: structures.managerUserId }).from(structures).where(eq(structures.id, row.structureId)) : [];
  await enqueueNotification(db, { kind: "gestore.payment_failed", userId: row.userId, structureId: row.structureId, payload: { structureName: s?.name ?? null } });
}

