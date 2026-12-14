/** Stato dell'abbonamento di un soggetto (Trello #116): ultima riga non terminata, come la vede il web. */
import { and, desc, eq, inArray } from "drizzle-orm";
import type { BillingInfo } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { billingAvailable } from "./stripe";

const { subscriptions } = schema;

/** Stati Stripe che danno accesso (past_due: Stripe riprova, l'accesso resta). */
export const ACCESS_STATUSES = ["active", "trialing", "past_due"] as const;

/** Stati Stripe dopo i quali l'abbonamento non esiste piu'. */
export const ENDED_STATUSES = ["canceled", "unpaid", "incomplete_expired"] as const;

export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type SubscriptionKey = { subject: "player"; userId: string } | { subject: "structure"; structureId: string };

const keyWhere = (k: SubscriptionKey) => (k.subject === "player" ? and(eq(subscriptions.subject, "player"), eq(subscriptions.userId, k.userId)) : and(eq(subscriptions.subject, "structure"), eq(subscriptions.structureId, k.structureId)));

/** Ultimo abbonamento in corso (active, trialing, past_due) del soggetto, se c'e'. */
export async function liveSubscription(k: SubscriptionKey): Promise<SubscriptionRow | null> {
  const [row] = await db
    .select()
    .from(subscriptions)
    .where(and(keyWhere(k), inArray(subscriptions.status, [...ACCESS_STATUSES])))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);
  return row ?? null;
}

export async function billingView(k: SubscriptionKey): Promise<BillingInfo> {
  const sub = billingAvailable() ? await liveSubscription(k) : null;
  return {
    available: billingAvailable(),
    subscription: sub ? { status: sub.status, currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null, cancelAtPeriodEnd: sub.cancelAtPeriodEnd } : null,
  };
}

/** La struttura ha avuto un abbonamento pagato poi terminato (badge «Abbonamento terminato»). */
export async function hadEndedSubscription(structureId: string): Promise<boolean> {
  const [ended] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.subject, "structure"), eq(subscriptions.structureId, structureId), inArray(subscriptions.status, ["canceled", "unpaid"])))
    .limit(1);
  return Boolean(ended);
}

/** Scheda admin della struttura: ultima riga di abbonamento (anche terminata) e cliente Stripe del pagante. */
export async function adminStructureBilling(structureId: string, managerUserId: string | null, trialEndsAt: Date | null) {
  const [row] = await db.select().from(subscriptions).where(and(eq(subscriptions.subject, "structure"), eq(subscriptions.structureId, structureId))).orderBy(desc(subscriptions.createdAt)).limit(1);
  const payer = row?.userId ?? managerUserId;
  const [u] = payer ? await db.select({ c: schema.users.stripeCustomerId }).from(schema.users).where(eq(schema.users.id, payer)) : [];
  return {
    trialEndsAt: trialEndsAt?.toISOString() ?? null,
    stripeCustomerId: u?.c ?? null,
    subscription: row
      ? { status: row.status, currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null, cancelAtPeriodEnd: row.cancelAtPeriodEnd, priceCents: row.priceCents, lastPaymentFailed: row.lastPaymentFailed }
      : null,
  };
}
