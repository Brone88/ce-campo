/** Cancellazione degli abbonamenti Stripe di chi sparisce (account o struttura eliminati, Trello #116). Mai bloccante. */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { ACCESS_STATUSES } from "./apply";
import { billingAvailable, getStripe } from "./stripe";

const live = () => inArray(schema.subscriptions.status, [...ACCESS_STATUSES, "incomplete"]);

/** Id Stripe degli abbonamenti vivi: da leggere PRIMA della cancellazione, le righe spariscono a cascata. */
export async function liveSubscriptionIds(by: { userId: string } | { structureId: string }): Promise<string[]> {
  if (!billingAvailable()) return [];
  try {
    const where = "userId" in by ? eq(schema.subscriptions.userId, by.userId) : eq(schema.subscriptions.structureId, by.structureId);
    const rows = await db.select({ id: schema.subscriptions.stripeSubscriptionId }).from(schema.subscriptions).where(and(where, live()));
    return rows.map((r) => r.id);
  } catch (e) {
    console.error("[billing] lettura abbonamenti fallita:", (e as Error).message);
    return [];
  }
}

export async function cancelStripeSubscriptions(ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await getStripe().subscriptions.cancel(id);
    } catch (e) {
      console.error("[billing] abbonamento non cancellato:", id, (e as Error).message);
    }
  }
}

export async function cancelUserSubscriptions(userId: string): Promise<void> {
  await cancelStripeSubscriptions(await liveSubscriptionIds({ userId }));
}

export async function cancelStructureSubscriptions(structureId: string): Promise<void> {
  await cancelStripeSubscriptions(await liveSubscriptionIds({ structureId }));
}
