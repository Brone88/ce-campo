/**
 * Webhook Stripe (Trello #116): POST /webhooks/stripe. Corpo grezzo (la firma e' sui byte): montare PRIMA di express.json().
 * Firma errata -> 400; evento gia' visto -> 200 senza effetti; l'evento si elabora prima di rispondere: se fallisce si toglie
 * il segno di «visto» e si risponde 500, cosi' Stripe lo riprova.
 */
import { and, eq } from "drizzle-orm";
import express, { Router } from "express";
import { processStripeEvent } from "../../billing/events";
import { stripeWebhooks } from "../../billing/stripe";
import { claimEvent } from "../../channels/events";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";

export const stripeRouter: Router = Router();

stripeRouter.post("/", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !env.STRIPE_SECRET_KEY) {
    res.status(503).json({ error: "billing_unavailable" });
    return;
  }
  let event;
  try {
    event = stripeWebhooks().constructEvent(req.body as Buffer, req.get("stripe-signature") ?? "", secret);
  } catch {
    res.status(400).json({ error: "invalid_signature" });
    return;
  }
  if (!(await claimEvent("stripe", event.id, event.type))) {
    res.json({ received: true, duplicate: true });
    return;
  }
  try {
    await processStripeEvent(event);
    res.json({ received: true });
  } catch (e) {
    console.error("[stripe] evento non elaborato:", event.type, event.id, (e as Error).message);
    await db.delete(schema.channelEvents).where(and(eq(schema.channelEvents.provider, "stripe"), eq(schema.channelEvents.eventId, event.id))).catch(() => undefined);
    res.status(500).json({ error: "processing_failed" });
  }
});
