/** Checkout e portale clienti Stripe (Trello #116): /api/billing/checkout e /api/billing/portal. */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { Router } from "express";
import { BillingCheckoutSchema, BillingPortalSchema } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { env } from "../config/env";
import { requireUser } from "../http/auth";
import type { AppOptions } from "../http/options";
import { limiter } from "../http/ratelimit";
import { httpError, parse, requireUserId } from "../http/util";
import { ownedStructure } from "../routes/api/gestore";
import { ACCESS_STATUSES } from "./apply";
import { currentPrice } from "./catalog";
import { billingAvailable, getStripe } from "./stripe";

const { users, subscriptions } = schema;

const webBase = () => env.WEB_BASE_URL.replace(/\/$/, "");
const PLAYER_PATH = "/account/piano";
const GESTORE_PATH = "/gestore/account/abbonamento";

/** Il cliente Stripe dell'utente: creato la prima volta (email, nome, id utente nei metadati) e poi riusato. */
export async function ensureCustomer(userId: string): Promise<string> {
  const [u] = await db.select({ email: users.email, name: users.name, customer: users.stripeCustomerId }).from(users).where(eq(users.id, userId));
  if (!u) throw httpError(401, "unauthenticated");
  if (u.customer) return u.customer;
  const created = await getStripe().customers.create({ email: u.email, name: u.name, metadata: { userId } });
  // due richieste insieme: vince la prima a scrivere, l'altra usa il suo cliente
  const [saved] = await db.update(users).set({ stripeCustomerId: created.id }).where(and(eq(users.id, userId), isNull(users.stripeCustomerId))).returning({ c: users.stripeCustomerId });
  if (saved?.c) return saved.c;
  const [again] = await db.select({ customer: users.stripeCustomerId }).from(users).where(eq(users.id, userId));
  return again?.customer ?? created.id;
}

export function billingRouter(opts: AppOptions): Router {
  const r = Router();
  r.use(requireUser);
  r.use((_req, _res, next) => (billingAvailable() ? next() : next(httpError(503, "billing_unavailable"))));

  r.post("/checkout", limiter(opts.rateLimit, 60_000, 20), async (req, res) => {
    const userId = requireUserId(req);
    const b = parse(BillingCheckoutSchema, req.body);
    let structureId: string | null = null;
    if (b.plan === "player") {
      if (req.user!.role !== "player") throw httpError(403, "forbidden");
    } else {
      if (req.user!.role !== "gestore") throw httpError(403, "forbidden");
      structureId = ownedStructure(req, b.structureId);
    }
    const live = await db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(
        and(
          inArray(subscriptions.status, [...ACCESS_STATUSES]),
          structureId ? and(eq(subscriptions.subject, "structure"), eq(subscriptions.structureId, structureId)) : and(eq(subscriptions.subject, "player"), eq(subscriptions.userId, userId)),
        ),
      )
      .limit(1);
    if (live.length > 0) throw httpError(409, "already_subscribed");

    const customer = await ensureCustomer(userId);
    const { priceId } = await currentPrice(b.plan);
    const back = `${webBase()}${structureId ? GESTORE_PATH : PLAYER_PATH}`;
    const metadata: Record<string, string> = { subject: structureId ? "structure" : "player", userId, ...(structureId ? { structureId } : {}) };
    const session = await getStripe().checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      locale: "it",
      customer,
      client_reference_id: userId,
      metadata,
      subscription_data: { metadata },
      success_url: `${back}?esito=ok`,
      cancel_url: `${back}?esito=annullato`,
    });
    if (!session.url) throw httpError(502, "billing_provider_error");
    res.json({ url: session.url });
  });

  r.post("/portal", limiter(opts.rateLimit, 60_000, 20), async (req, res) => {
    const userId = requireUserId(req);
    const b = parse(BillingPortalSchema, req.body ?? {});
    const isGestore = req.user!.role === "gestore";
    if (isGestore) ownedStructure(req, b.structureId);
    const [u] = await db.select({ customer: users.stripeCustomerId }).from(users).where(eq(users.id, userId));
    if (!u?.customer) throw httpError(404, "no_customer");
    const session = await getStripe().billingPortal.sessions.create({ customer: u.customer, return_url: `${webBase()}${isGestore ? GESTORE_PATH : PLAYER_PATH}` });
    res.json({ url: session.url });
  });

  return r;
}
