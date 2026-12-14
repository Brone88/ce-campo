/**
 * Cliente Stripe (Trello #116). Creato al primo uso dalla chiave dell'env; senza le due chiavi (`STRIPE_SECRET_KEY`,
 * `STRIPE_WEBHOOK_SECRET`) i pagamenti non esistono e i piani restano manuali (#115). I test non chiamano mai Stripe:
 * iniettano un cliente fittizio con `setStripeClient`.
 */
import Stripe from "stripe";
import { env } from "../config/env";
import { httpError } from "../http/util";

export const STRIPE_API_VERSION = "2026-11-18.endive";

let client: Stripe | null = null;
let injected: Stripe | null = null;

/** Pagamenti disponibili: chiave segreta e segreto del webhook impostati. */
export const billingAvailable = (): boolean => Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);

/** Il cliente Stripe; 503 `billing_unavailable` se i pagamenti non sono configurati. */
export function getStripe(): Stripe {
  if (injected) return injected;
  if (!env.STRIPE_SECRET_KEY) throw httpError(503, "billing_unavailable");
  client ??= new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION });
  return client;
}

/** Solo per i test: sostituisce il cliente (null = di nuovo quello vero). */
export function setStripeClient(c: Stripe | null): void {
  injected = c;
  client = null;
}

/** Verifica della firma del webhook sul corpo grezzo (non richiede la chiave segreta). */
export const stripeWebhooks = (): typeof Stripe.webhooks => Stripe.webhooks;
