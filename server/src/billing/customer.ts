/** Allineamento del cliente Stripe ai dati dell'account. Mai bloccante. */
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { billingAvailable, getStripe } from "./stripe";

/** Dopo un cambio email: aggiorna l'email del cliente Stripe, se c'e'. */
export async function syncStripeEmail(userId: string): Promise<void> {
  if (!billingAvailable()) return;
  try {
    const [u] = await db.select({ email: schema.users.email, customer: schema.users.stripeCustomerId }).from(schema.users).where(eq(schema.users.id, userId));
    if (!u?.customer) return;
    await getStripe().customers.update(u.customer, { email: u.email });
  } catch (e) {
    console.error("[billing] email del cliente non aggiornata:", (e as Error).message);
  }
}
