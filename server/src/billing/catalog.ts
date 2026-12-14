/** Prodotti e prezzi Stripe dei due piani (Trello #116): un prodotto fisso per piano, un Price mensile per importo. */
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { domainConfig } from "../domain/config";
import { getStripe } from "./stripe";

export type BillingPlan = "player" | "gestore";

export const PRODUCT_IDS: Record<BillingPlan, string> = { player: "cecampo_player_plan", gestore: "cecampo_gestore_plan" };
const PRODUCT_NAMES: Record<BillingPlan, string> = { player: "Piano Completo", gestore: "Abbonamento gestore" };

/** Importo mensile (centesimi, IVA inclusa) impostato dall'admin. */
export const planAmountCents = (plan: BillingPlan): number => Math.round((plan === "player" ? domainConfig.playerPlanPriceEur : domainConfig.gestorePlanPriceEur) * 100);

async function ensureProduct(plan: BillingPlan): Promise<string> {
  const stripe = getStripe();
  const id = PRODUCT_IDS[plan];
  try {
    await stripe.products.retrieve(id);
  } catch (e) {
    const err = e as { statusCode?: number; code?: string };
    if (err.statusCode !== 404 && err.code !== "resource_missing") throw e;
    await stripe.products.create({ id, name: PRODUCT_NAMES[plan] });
  }
  return id;
}

/** Il Price Stripe che corrisponde all'importo (di default quello dell'admin): riusa quello salvato, altrimenti ne crea uno nuovo. */
export async function currentPrice(plan: BillingPlan, amountCents = planAmountCents(plan)): Promise<{ priceId: string; amountCents: number }> {
  const [row] = await db.select().from(schema.stripePrices).where(eq(schema.stripePrices.plan, plan));
  if (row && row.amountCents === amountCents) return { priceId: row.stripePriceId, amountCents };
  const product = await ensureProduct(plan);
  const price = await getStripe().prices.create({
    product,
    currency: "eur",
    unit_amount: amountCents,
    recurring: { interval: "month" },
    tax_behavior: "inclusive",
  });
  await db
    .insert(schema.stripePrices)
    .values({ plan, amountCents, stripePriceId: price.id })
    .onConflictDoUpdate({ target: schema.stripePrices.plan, set: { amountCents, stripePriceId: price.id, updatedAt: new Date() } });
  return { priceId: price.id, amountCents };
}
