/** Eventi Stripe (Trello #116): un gestore per tipo; il webhook li esegue dopo aver risposto 200. */
import type Stripe from "stripe";
import { claimEvent } from "../channels/events";
import { ACCESS_STATUSES, notifyPaymentFailed, recordInvoice, syncSubscription } from "./apply";

/** Id dell'abbonamento di una fattura: nelle versioni recenti sta in `parent.subscription_details`, prima in `subscription`. */
export function invoiceSubscriptionId(inv: Stripe.Invoice): string | null {
  const loose = inv as unknown as { subscription?: string | { id: string } | null; parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null };
  const v = loose.parent?.subscription_details?.subscription ?? loose.subscription ?? null;
  return typeof v === "string" ? v : (v?.id ?? null);
}

export async function processStripeEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode !== "subscription" || !session.subscription) return;
      const id = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
      await syncSubscription(id, (session.metadata ?? {}) as Record<string, string>);
      return;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      await syncSubscription((event.data.object as Stripe.Subscription).id);
      return;
    }
    case "invoice.paid": {
      await recordInvoice(invoiceSubscriptionId(event.data.object as Stripe.Invoice), false);
      return;
    }
    case "invoice.payment_failed": {
      const inv = event.data.object as Stripe.Invoice;
      const row = await recordInvoice(invoiceSubscriptionId(inv), true);
      // un avviso per fattura: Stripe manda un evento a ogni tentativo
      if (row && (ACCESS_STATUSES as readonly string[]).includes(row.status) && (await claimEvent("stripe", `payment_failed:${inv.id}`, "invoice.payment_failed"))) await notifyPaymentFailed(row);
      return;
    }
    default:
      return;
  }
}
