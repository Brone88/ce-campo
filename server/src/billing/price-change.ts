/**
 * Cambio di prezzo dall'admin (Trello #116): chi e' gia' abbonato paga il prezzo nuovo dal rinnovo successivo (niente proration)
 * e riceve un avviso. Il lavoro gira in un job pg-boss (`billing-price-change`); `enqueuePriceChange` lo accoda se il job e' installato.
 */
import { and, eq, inArray } from "drizzle-orm";
import { planCopy } from "../agent/copy";
import { db, schema } from "../db/client";
import { enqueueNotification } from "../domain/ports";
import { ACCESS_STATUSES } from "./apply";
import { currentPrice, planAmountCents, type BillingPlan } from "./catalog";
import { billingAvailable, getStripe } from "./stripe";

const { subscriptions, structures } = schema;

export interface PriceChangeJob {
  plan: BillingPlan;
  oldCents: number;
  newCents: number;
}

type Enqueuer = (job: PriceChangeJob) => Promise<void>;
let enqueuer: Enqueuer | undefined;

/** Il runner dei job installa qui l'accodamento (come gli altri scheduler). */
export function installPriceChangeEnqueuer(fn: Enqueuer | undefined): void {
  enqueuer = fn;
}

export async function enqueuePriceChange(job: PriceChangeJob): Promise<void> {
  if (!billingAvailable() || job.oldCents === job.newCents) return;
  if (!enqueuer) {
    console.warn("[billing] cambio di prezzo non accodato: job non installato");
    return;
  }
  await enqueuer(job);
}

const dateIt = (d: Date) => d.toLocaleDateString("it-IT", { day: "numeric", month: "long", timeZone: "Europe/Rome" });

/** Porta gli abbonamenti in corso del piano al prezzo nuovo; idempotente per abbonamento (salta chi e' gia' sul prezzo nuovo). */
export async function runPriceChange(job: PriceChangeJob): Promise<{ updated: number }> {
  if (!billingAvailable()) return { updated: 0 };
  // un job superato da un cambio piu' recente non fa nulla: il piu' recente ha il suo
  if (job.newCents !== planAmountCents(job.plan)) return { updated: 0 };
  const { priceId } = await currentPrice(job.plan, job.newCents);
  const subject = job.plan === "player" ? "player" : "structure";
  const rows = await db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.subject, subject), inArray(subscriptions.status, [...ACCESS_STATUSES])));
  const copy = planCopy();
  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    if (row.stripePriceId === priceId) continue;
    try {
      const stripe = getStripe();
      const sub = await stripe.subscriptions.retrieve(row.stripeSubscriptionId);
      const itemId = sub.items.data[0]?.id;
      if (!itemId) continue;
      await stripe.subscriptions.update(row.stripeSubscriptionId, { items: [{ id: itemId, price: priceId }], proration_behavior: "none" });
      // chi ha disdetto o non ha un rinnovo da annunciare non riceve l'avviso
      const notify = !row.cancelAtPeriodEnd && row.currentPeriodEnd !== null;
      const [s] = notify && subject === "structure" && row.structureId ? await db.select({ name: structures.name }).from(structures).where(eq(structures.id, row.structureId)) : [];
      await db.transaction(async (tx) => {
        await tx.update(subscriptions).set({ stripePriceId: priceId, priceCents: job.newCents, updatedAt: new Date() }).where(eq(subscriptions.id, row.id));
        if (!notify) return;
        const payload = { oldPrice: copy.eur(row.priceCents ?? job.oldCents), newPrice: copy.eur(job.newCents), date: dateIt(row.currentPeriodEnd!) };
        if (subject === "player") await enqueueNotification(tx, { kind: "player.price_change", userId: row.userId, payload });
        else await enqueueNotification(tx, { kind: "gestore.price_change", userId: row.userId, structureId: row.structureId, payload: { ...payload, structureName: s?.name ?? null } });
      });
      updated++;
    } catch (e) {
      failed++;
      console.error("[billing] cambio di prezzo non applicato:", row.stripeSubscriptionId, (e as Error).message);
    }
  }
  // il job riprova: chi e' gia' sul prezzo nuovo si salta
  if (failed > 0) throw new Error(`cambio di prezzo: ${failed} abbonamenti non aggiornati`);
  return { updated };
}
