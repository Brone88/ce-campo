/** Pagamenti reali dei piani (Trello #116): Checkout, portale, webhook Stripe, cambio di prezzo, cancellazione dell'account. Stripe e' un cliente fittizio. */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import Stripe from "stripe";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { setStripeClient } from "../../src/billing/stripe";
import { installPriceChangeEnqueuer, runPriceChange, type PriceChangeJob } from "../../src/billing/price-change";
import { setDomainConfig } from "../../src/domain/config";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { totp } from "../../src/http/totp";
import { envDefaults } from "../../src/domain/settings";
import { outbox, resetConfig } from "../domain/helpers";
import { app, as, closeDb, db, World } from "./helpers";

const { users, subscriptions, structures, channelLinks, stripePrices } = schema;

const w = new World();
const SECRET = "whsec_test_secret";
const originalEnv = { ...env };

type Call = Record<string, unknown>;
function fakeStripe() {
  let n = 0;
  const calls = { customers: [] as Call[], sessions: [] as Call[], portals: [] as Call[], prices: [] as Call[], updates: [] as Call[], cancels: [] as string[], products: [] as Call[] };
  const subs = new Map<string, unknown>();
  const client = {
    products: {
      retrieve: async (id: string) => {
        throw Object.assign(new Error(`No such product ${id}`), { statusCode: 404, code: "resource_missing" });
      },
      create: async (p: Call) => (calls.products.push(p), { id: p.id }),
    },
    prices: { create: async (p: Call) => (calls.prices.push(p), { id: `price_${++n}` }) },
    customers: { create: async (c: Call) => (calls.customers.push(c), { id: `cus_${randomUUID().slice(0, 8)}` }) },
    checkout: { sessions: { create: async (s: Call) => (calls.sessions.push(s), { url: `https://checkout.stripe.test/${++n}` }) } },
    billingPortal: { sessions: { create: async (s: Call) => (calls.portals.push(s), { url: `https://billing.stripe.test/${++n}` }) } },
    subscriptions: {
      retrieve: async (id: string) => subs.get(id),
      update: async (id: string, p: Call) => (calls.updates.push({ id, ...p }), subs.get(id)),
      cancel: async (id: string) => (calls.cancels.push(id), subs.get(id)),
    },
  };
  return { calls, subs, client: client as unknown as Stripe };
}
let fake = fakeStripe();

beforeAll(async () => {
  await db.delete(stripePrices);
});
beforeEach(async () => {
  fake = fakeStripe();
  setStripeClient(fake.client);
  env.STRIPE_SECRET_KEY = "sk_test_x";
  env.STRIPE_WEBHOOK_SECRET = SECRET;
  setDomainConfig({ playerPlanPriceEur: 4.99, gestorePlanPriceEur: 29 });
  await db.delete(subscriptions);
});
afterEach(async () => {
  setStripeClient(null);
  installPriceChangeEnqueuer(undefined);
  Object.assign(env, originalEnv);
  resetConfig();
  await db.delete(stripePrices);
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const END = Math.floor(Date.now() / 1000) + 20 * 86_400;
const subObj = (id: string, status: string, md: Record<string, string>, o: { price?: string; cents?: number; cancel?: boolean } = {}) => ({
  id,
  object: "subscription",
  status,
  metadata: md,
  cancel_at_period_end: o.cancel ?? false,
  items: { data: [{ id: "si_1", current_period_end: END, price: { id: o.price ?? "price_old", unit_amount: o.cents ?? 499 } }] },
});
const event = (type: string, object: unknown, id = `evt_${randomUUID()}`) => ({ id, object: "event", type, data: { object } });
async function deliver(ev: ReturnType<typeof event>, secret = SECRET) {
  const payload = JSON.stringify(ev);
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  const res = await request(app).post("/webhooks/stripe").set("Content-Type", "application/json").set("stripe-signature", header).send(payload);
  return res;
}
// lo stato di un abbonamento lo decide Stripe: il payload dell'evento serve solo per l'id, quindi il cliente fittizio deve conoscerlo
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const deliverSub = (type: string, obj: any) => (fake.subs.set(obj.id, obj), deliver(event(type, obj)));
const planOf = async (id: string) => (await db.select({ p: users.playerPlan }).from(users).where(eq(users.id, id)))[0]!.p;
const link = (userId: string, provider: "whatsapp" | "telegram", isPrimary: boolean) =>
  db.insert(channelLinks).values({ userId, provider, externalUserId: `${provider}-${userId}`, chatId: `${provider}-${userId}`, isPrimary });

describe("checkout e portale", () => {
  it("il giocatore ottiene l'indirizzo di Checkout; il cliente Stripe si crea una volta sola, il prezzo una volta per importo", async () => {
    const p = await w.player({});
    const first = await as(p.id).post("/api/billing/checkout").send({ plan: "player" });
    expect(first.status).toBe(200);
    expect(first.body.url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    const second = await as(p.id).post("/api/billing/checkout").send({ plan: "player" });
    expect(second.status).toBe(200);
    expect(fake.calls.customers).toHaveLength(1);
    expect(fake.calls.customers[0]).toMatchObject({ email: p.email, metadata: { userId: p.id } });
    expect(fake.calls.prices).toHaveLength(1);
    expect(fake.calls.prices[0]).toMatchObject({ currency: "eur", unit_amount: 499, tax_behavior: "inclusive", recurring: { interval: "month" } });
    expect((await db.select().from(stripePrices))[0]).toMatchObject({ plan: "player", amountCents: 499 });
    const [u] = await db.select({ c: users.stripeCustomerId }).from(users).where(eq(users.id, p.id));
    expect(fake.calls.sessions[0]).toMatchObject({
      mode: "subscription",
      locale: "it",
      customer: u!.c,
      client_reference_id: p.id,
      line_items: [{ price: "price_1", quantity: 1 }],
      metadata: { subject: "player", userId: p.id },
      subscription_data: { metadata: { subject: "player", userId: p.id } },
    });
    expect(String(fake.calls.sessions[0]!.success_url)).toMatch(/\/account\/piano\?esito=ok$/);
    expect(String(fake.calls.sessions[0]!.cancel_url)).toMatch(/\/account\/piano\?esito=annullato$/);
  });

  it("senza chiavi: 503 billing_unavailable e billing.available false", async () => {
    const p = await w.player({});
    env.STRIPE_SECRET_KEY = undefined;
    env.STRIPE_WEBHOOK_SECRET = undefined;
    const r = await as(p.id).post("/api/billing/checkout").send({ plan: "player" });
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: "billing_unavailable" });
    expect((await as(p.id).post("/api/billing/portal").send({})).status).toBe(503);
    expect((await as(p.id).get("/api/me/plan")).body.billing).toEqual({ available: false, subscription: null });
    const hook = await request(app).post("/webhooks/stripe").set("Content-Type", "application/json").send("{}");
    expect(hook.status).toBe(503);
    expect(fake.calls.customers).toHaveLength(0);
  });

  it("il gestore apre il Checkout della propria struttura, non quella di un altro; i ruoli non si scambiano", async () => {
    const mine = await w.structure();
    const other = await w.structure();
    const p = await w.player({});
    expect((await as(mine.gestoreId).post("/api/billing/checkout").send({ plan: "gestore", structureId: other.id })).status).toBe(403);
    expect((await as(mine.gestoreId).post("/api/billing/checkout").send({ plan: "player" })).status).toBe(403);
    expect((await as(p.id).post("/api/billing/checkout").send({ plan: "gestore", structureId: mine.id })).status).toBe(403);
    const ok = await as(mine.gestoreId).post("/api/billing/checkout").send({ plan: "gestore", structureId: mine.id });
    expect(ok.status).toBe(200);
    expect(fake.calls.sessions[0]).toMatchObject({ metadata: { subject: "structure", userId: mine.gestoreId, structureId: mine.id } });
    expect(fake.calls.prices[0]).toMatchObject({ unit_amount: 2900 });
    expect(String(fake.calls.sessions[0]!.success_url)).toMatch(/\/gestore\/account\/abbonamento\?esito=ok$/);
  });

  it("struttura in configurazione (setup): il Checkout parte e l'abbonamento la porta a active", async () => {
    const s = await w.structure();
    await db.update(structures).set({ serviceState: "setup" }).where(eq(structures.id, s.id));
    const ok = await as(s.gestoreId).post("/api/billing/checkout").send({ plan: "gestore", structureId: s.id });
    expect(ok.status).toBe(200);
    const md = { subject: "structure", userId: s.gestoreId, structureId: s.id };
    await deliverSub("customer.subscription.created", subObj(`sub_${randomUUID()}`, "active", md, { cents: 2900 }));
    expect((await db.select().from(structures).where(eq(structures.id, s.id)))[0]!.serviceState).toBe("active");
  });

  it("con un abbonamento attivo il Checkout e' rifiutato (409); il portale serve solo a chi ha un cliente", async () => {
    const p = await w.player({});
    expect((await as(p.id).post("/api/billing/portal").send({})).status).toBe(404);
    await as(p.id).post("/api/billing/checkout").send({ plan: "player" });
    await db.insert(subscriptions).values({ subject: "player", userId: p.id, stripeSubscriptionId: `sub_${randomUUID()}`, status: "active" });
    const again = await as(p.id).post("/api/billing/checkout").send({ plan: "player" });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_subscribed");
    const portal = await as(p.id).post("/api/billing/portal").send({});
    expect(portal.status).toBe(200);
    expect(portal.body.url).toMatch(/^https:\/\/billing\.stripe\.test\//);
    expect(String(fake.calls.portals[0]!.return_url)).toMatch(/\/account\/piano$/);
  });
});

describe("webhook", () => {
  it("firma errata: 400; firma giusta: 200; lo stesso evento due volte non ha effetto la seconda", async () => {
    const p = await w.player({});
    const sub = subObj(`sub_${randomUUID()}`, "active", { subject: "player", userId: p.id });
    fake.subs.set(sub.id, sub);
    const ev = event("customer.subscription.created", sub);
    expect((await deliver(ev, "whsec_sbagliato")).status).toBe(400);
    expect(await planOf(p.id)).toBe("trial");
    const ok = await deliver(ev);
    expect(ok.status).toBe(200);
    expect(await planOf(p.id)).toBe("paid");
    const dup = await deliver(ev);
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
  });

  it("giocatore: completed -> paid; past_due resta paid e arriva al web; deleted -> free con WhatsApp declassato e un solo avviso", async () => {
    const p = await w.player({});
    await link(p.id, "whatsapp", true);
    await link(p.id, "telegram", false);
    const id = `sub_${randomUUID()}`;
    const md = { subject: "player", userId: p.id };
    fake.subs.set(id, subObj(id, "active", md));
    await deliver(event("checkout.session.completed", { id: "cs_1", mode: "subscription", subscription: id, metadata: md }));
    expect(await planOf(p.id)).toBe("paid");
    const view = (await as(p.id).get("/api/me/plan")).body;
    expect(view.plan).toBe("paid");
    expect(view.billing).toMatchObject({ available: true, subscription: { status: "active", cancelAtPeriodEnd: false } });
    expect(view.billing.subscription.currentPeriodEnd).toBe(new Date(END * 1000).toISOString());

    await deliverSub("customer.subscription.updated", subObj(id, "past_due", md));
    expect(await planOf(p.id)).toBe("paid");
    expect((await as(p.id).get("/api/me/plan")).body.billing.subscription.status).toBe("past_due");

    await deliverSub("customer.subscription.updated", subObj(id, "active", md, { cancel: true }));
    expect((await as(p.id).get("/api/me/plan")).body.billing.subscription.cancelAtPeriodEnd).toBe(true);

    await deliverSub("customer.subscription.deleted", subObj(id, "canceled", md));
    expect(await planOf(p.id)).toBe("free");
    const primary = (await db.select().from(channelLinks).where(eq(channelLinks.userId, p.id))).filter((l) => l.isPrimary).map((l) => l.provider);
    expect(primary).toEqual(["telegram"]);
    const notices = await outbox({ kind: "player.subscription_ended", userId: p.id });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.payload).toMatchObject({ newPrimary: "telegram", movedFromWhatsApp: true });
    // un secondo evento di fine (altro id) non rimanda l'avviso
    await deliverSub("customer.subscription.deleted", subObj(id, "canceled", md));
    expect(await outbox({ kind: "player.subscription_ended", userId: p.id })).toHaveLength(1);
    expect((await as(p.id).get("/api/me/plan")).body.billing.subscription).toBeNull();
  });

  it("eventi fuori ordine: un `updated` vecchio dopo `deleted` non riattiva il piano; un `created` incomplete dopo l'attivazione non lo toglie", async () => {
    const p = await w.player({});
    const id = `sub_${randomUUID()}`;
    const md = { subject: "player", userId: p.id };
    await deliverSub("customer.subscription.created", subObj(id, "active", md));
    // Stripe oggi dice «canceled»; arriva in ritardo un evento che dice ancora «active»
    fake.subs.set(id, subObj(id, "canceled", md));
    await deliver(event("customer.subscription.deleted", fake.subs.get(id)));
    expect(await planOf(p.id)).toBe("free");
    await deliver(event("customer.subscription.updated", subObj(id, "active", md)));
    expect(await planOf(p.id)).toBe("free");

    const q = await w.player({});
    const id2 = `sub_${randomUUID()}`;
    const md2 = { subject: "player", userId: q.id };
    fake.subs.set(id2, subObj(id2, "active", md2));
    await deliver(event("checkout.session.completed", { id: "cs_2", mode: "subscription", subscription: id2, metadata: md2 }));
    await deliver(event("customer.subscription.created", subObj(id2, "incomplete", md2)));
    expect(await planOf(q.id)).toBe("paid");
  });

  it("un errore di elaborazione risponde 500 e toglie il segno di «visto»: la riconsegna di Stripe riesce", async () => {
    const p = await w.player({});
    const id = `sub_${randomUUID()}`;
    const md = { subject: "player", userId: p.id };
    const ev = event("customer.subscription.created", subObj(id, "active", md));
    const client = fake.client as unknown as { subscriptions: { retrieve: (id: string) => Promise<unknown> } };
    const ok = client.subscriptions.retrieve;
    client.subscriptions.retrieve = async () => {
      throw new Error("stripe giu'");
    };
    expect((await deliver(ev)).status).toBe(500);
    expect(await planOf(p.id)).toBe("trial");
    client.subscriptions.retrieve = ok;
    fake.subs.set(id, subObj(id, "active", md));
    const again = await deliver(ev);
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBeUndefined();
    expect(await planOf(p.id)).toBe("paid");
  });

  it("pagare durante la prova la chiude: il piano diventa a pagamento subito", async () => {
    const p = await w.player({});
    expect(await planOf(p.id)).toBe("trial");
    await deliverSub("customer.subscription.created", subObj(`sub_${randomUUID()}`, "trialing", { subject: "player", userId: p.id }));
    expect(await planOf(p.id)).toBe("paid");
  });

  it("struttura: abbonamento attivo -> active; terminato -> expired con avviso al gestore", async () => {
    const s = await w.structure();
    await db.update(structures).set({ serviceState: "trial" }).where(eq(structures.id, s.id));
    const id = `sub_${randomUUID()}`;
    const md = { subject: "structure", userId: s.gestoreId, structureId: s.id };
    await deliverSub("customer.subscription.created", subObj(id, "active", md, { cents: 2900 }));
    expect((await db.select().from(structures).where(eq(structures.id, s.id)))[0]!.serviceState).toBe("active");
    const view = (await as(s.gestoreId).get(`/api/gestore/service-state?structureId=${s.id}`)).body;
    expect(view.billing).toMatchObject({ available: true, subscription: { status: "active" } });
    expect(view.endedAfterPaid).toBe(false);

    await deliverSub("customer.subscription.deleted", subObj(id, "canceled", md));
    expect((await db.select().from(structures).where(eq(structures.id, s.id)))[0]!.serviceState).toBe("expired");
    expect(await outbox({ kind: "gestore.subscription_ended", structureId: s.id })).toHaveLength(1);
    const after = (await as(s.gestoreId).get(`/api/gestore/service-state?structureId=${s.id}`)).body;
    expect(after.endedAfterPaid).toBe(true);
    expect(after.billing.subscription).toBeNull();
  });

  it("invoice.payment_failed segna l'ultimo pagamento e avvisa una volta per fattura; invoice.paid lo azzera", async () => {
    const p = await w.player({});
    const id = `sub_${randomUUID()}`;
    await deliverSub("customer.subscription.created", subObj(id, "active", { subject: "player", userId: p.id }));
    const inv = { id: `in_${randomUUID()}`, parent: { subscription_details: { subscription: id } } };
    await deliver(event("invoice.payment_failed", inv));
    await deliver(event("invoice.payment_failed", inv));
    expect((await db.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, id)))[0]!.lastPaymentFailed).toBe(true);
    expect(await outbox({ kind: "player.payment_failed", userId: p.id })).toHaveLength(1);
    await deliver(event("invoice.paid", { id: `in_${randomUUID()}`, subscription: id }));
    expect((await db.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, id)))[0]!.lastPaymentFailed).toBe(false);
  });
});

describe("cambio di prezzo", () => {
  it("gli abbonati passano al prezzo nuovo senza proration, con un avviso; ripetere il job non fa nulla", async () => {
    const p = await w.player({});
    const s = await w.structure();
    const pid = `sub_${randomUUID()}`;
    const sid = `sub_${randomUUID()}`;
    fake.subs.set(pid, subObj(pid, "active", { subject: "player", userId: p.id }));
    fake.subs.set(sid, subObj(sid, "active", { subject: "structure", userId: s.gestoreId, structureId: s.id }, { cents: 2900 }));
    await deliverSub("customer.subscription.created", fake.subs.get(pid));
    await deliverSub("customer.subscription.created", fake.subs.get(sid));

    setDomainConfig({ playerPlanPriceEur: 5.5 });
    const r = await runPriceChange({ plan: "player", oldCents: 499, newCents: 550 });
    expect(r.updated).toBe(1);
    expect(fake.calls.prices.at(-1)).toMatchObject({ unit_amount: 550 });
    const upd = fake.calls.updates.filter((u) => u.id === pid);
    expect(upd).toHaveLength(1);
    expect(upd[0]).toMatchObject({ proration_behavior: "none", items: [{ id: "si_1", price: "price_1" }] });
    expect(fake.calls.updates.some((u) => u.id === sid)).toBe(false);
    const row = (await db.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, pid)))[0]!;
    expect(row).toMatchObject({ stripePriceId: "price_1", priceCents: 550 });
    const notices = await outbox({ kind: "player.price_change", userId: p.id });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.payload).toMatchObject({ oldPrice: "4,99 €", newPrice: "5,50 €" });
    expect(String((notices[0]!.payload as { date: string }).date)).toMatch(/^\d{1,2} [a-zà-ù]+$/);

    await runPriceChange({ plan: "player", oldCents: 499, newCents: 550 });
    expect(fake.calls.updates.filter((u) => u.id === pid)).toHaveLength(1);
    expect(await outbox({ kind: "player.price_change", userId: p.id })).toHaveLength(1);
  });

  it("il salvataggio delle impostazioni accoda il job solo se un prezzo e' cambiato", async () => {
    const jobs: PriceChangeJob[] = [];
    installPriceChangeEnqueuer(async (j) => void jobs.push(j));
    resetConfig();
    await resetAdminLockouts();
    const agent = request.agent(app);
    const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
    const cur = (await agent.get("/admin/api/settings")).body;
    const unchanged = await agent.put("/admin/api/settings").send({ ...cur.settings, version: cur.version });
    expect(unchanged.status).toBe(200);
    expect(jobs).toHaveLength(0);
    const old = Math.round(cur.settings.gestorePlanPriceEur * 100);
    const changed = await agent.put("/admin/api/settings").send({ ...cur.settings, gestorePlanPriceEur: 35, version: unchanged.body.version });
    expect(changed.status).toBe(200);
    expect(jobs).toEqual([{ plan: "gestore", oldCents: old, newCents: 3500 }]);
    // ripristino
    await agent.put("/admin/api/settings").send({ ...envDefaults(), version: changed.body.version });
  });
});

describe("eliminazione della struttura dall'admin", () => {
  it("cancella gli abbonamenti Stripe della struttura e del gestore eliminato, ma solo a cancellazione riuscita", async () => {
    const s = await w.structure();
    const subId = `sub_${randomUUID()}`;
    await db.insert(subscriptions).values({ subject: "structure", userId: s.gestoreId, structureId: s.id, stripeSubscriptionId: subId, status: "active" });
    await resetAdminLockouts();
    const agent = request.agent(app);
    const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
    const r = await agent.delete(`/admin/api/structures/${s.id}`);
    expect(r.status).toBe(204);
    expect(fake.calls.cancels).toEqual([subId]);
    expect(await db.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, subId))).toHaveLength(0);
  });
});

describe("eliminazione dell'account", () => {
  it("cancella subito gli abbonamenti Stripe dell'utente", async () => {
    const p = await w.player({});
    const id = `sub_${randomUUID()}`;
    await db.insert(subscriptions).values({ subject: "player", userId: p.id, stripeSubscriptionId: id, status: "active" });
    setDomainConfig({ accountDeletionGraceDays: 0 });
    const r = await as(p.id).delete("/api/me");
    setDomainConfig({ accountDeletionGraceDays: 30 });
    expect(r.status).toBe(200);
    expect(fake.calls.cancels).toEqual([id]);
    expect(await db.select().from(users).where(eq(users.id, p.id))).toHaveLength(0);
  });
});
