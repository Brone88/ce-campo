/** Piani (Trello #115): vista del piano giocatore, scadenza della prova, declassamento di WhatsApp, prove delle strutture. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStructureTrialIfSetup, demoteWhatsAppPrimary, playerPlanView, setPlayerPlan, structureTrialView, sweepExpiredPlayerTrials, sweepStructureTrials, tokensUsedToday } from "../../src/domain/plans";
import { env } from "../../src/config/env";
import { loadCatalog } from "../../src/domain/catalog";
import { domainConfig } from "../../src/domain/config";
import { World, auditOf, closeDb, db, migrateOnce, outbox, resetConfig, schema } from "./helpers";

const w = new World();
const DAY = 86_400_000;
const ID = "00000000-0000-4000-8000-000000000000";
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

beforeAll(async () => {
  await migrateOnce();
  resetConfig();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const link = (userId: string, provider: "whatsapp" | "telegram", isPrimary: boolean) =>
  db.insert(schema.channelLinks).values({ userId, provider, externalUserId: `${provider}-${userId}`, chatId: `${provider}-${userId}`, isPrimary });
const primariesOf = async (userId: string) =>
  (await db.select().from(schema.channelLinks).where(eq(schema.channelLinks.userId, userId))).filter((l) => l.isPrimary).map((l) => l.provider);
const userOf = async (userId: string) => (await db.select().from(schema.users).where(eq(schema.users.id, userId)))[0]!;

describe("plan view", () => {
  it("trial: ends after playerTrialDays, days rounded up, no token cap, WhatsApp included", async () => {
    const now = new Date();
    const v = await playerPlanView({ id: ID, playerPlan: "trial", playerTrialStartedAt: daysAgo(10), playerPlanChangedAt: null }, now);
    expect(v.trialDays).toBe(domainConfig.playerTrialDays);
    expect(v.daysRemaining).toBe(domainConfig.playerTrialDays - 10);
    expect(new Date(v.trialEndsAt!).getTime() - new Date(v.trialStartedAt!).getTime()).toBe(domainConfig.playerTrialDays * DAY);
    expect(v).toMatchObject({ whatsappIncluded: true, dailyTokenCap: null, priceEur: domainConfig.playerPlanPriceEur, billing: { available: false, subscription: null } });
    expect((await playerPlanView({ id: ID, playerPlan: "trial", playerTrialStartedAt: daysAgo(99), playerPlanChangedAt: null }, now)).daysRemaining).toBe(0);
    expect(v.usage).toBeNull();
  });

  it("free: token cap and no WhatsApp, no days remaining; paid: neither", async () => {
    const p = await w.player();
    const free = await playerPlanView({ id: p.id, playerPlan: "free", playerTrialStartedAt: daysAgo(30), playerPlanChangedAt: new Date() });
    expect(free).toMatchObject({ whatsappIncluded: false, dailyTokenCap: domainConfig.playerFreeDailyTokens, daysRemaining: null, usage: { pct: 0, reached: false } });
    const paid = await playerPlanView({ id: p.id, playerPlan: "paid", playerTrialStartedAt: null, playerPlanChangedAt: null });
    expect(paid).toMatchObject({ whatsappIncluded: true, dailyTokenCap: null, trialEndsAt: null, usage: null });
  });

  it("usage of today: sums the player's OpenAI tokens since Rome midnight, pct capped at 100, resets at next midnight", async () => {
    const p = await w.player();
    const other = await w.player();
    const cap = domainConfig.playerFreeDailyTokens;
    const addUsage = async (userId: string, metric: string, quantity: number, occurredAt = new Date()) => {
      const [op] = await db.insert(schema.operations).values({ type: "conversation_free", userId, channel: "pwa" }).returning();
      await db.insert(schema.usageEvents).values({ operationId: op!.id, provider: "openai", metric, quantity, unit: "token", occurredAt });
    };
    await addUsage(p.id, "input_tokens", Math.floor(cap / 4));
    await addUsage(p.id, "output_tokens", Math.floor(cap / 4));
    await addUsage(p.id, "input_tokens", cap * 10, new Date(Date.now() - 3 * DAY)); // yesterday and before: not counted
    await addUsage(other.id, "input_tokens", cap * 10); // someone else
    expect(await tokensUsedToday(p.id)).toBe(Math.floor(cap / 4) * 2);
    const view = await playerPlanView({ id: p.id, playerPlan: "free", playerTrialStartedAt: null, playerPlanChangedAt: null });
    expect(view.usage).toMatchObject({ pct: Math.floor((Math.floor(cap / 4) * 2 * 100) / cap), reached: false });
    expect(new Date(view.usage!.resetsAt).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(view.usage!.resetsAt).getTime() - Date.now()).toBeLessThanOrEqual(25 * 3600_000);
    await addUsage(p.id, "output_tokens", cap);
    expect((await playerPlanView({ id: p.id, playerPlan: "free", playerTrialStartedAt: null, playerPlanChangedAt: null })).usage).toMatchObject({ pct: 100, reached: true });
  });
});

describe("demote WhatsApp primary", () => {
  it("whatsapp primary + telegram: telegram becomes primary, whatsapp link kept", async () => {
    const p = await w.player();
    await link(p.id, "whatsapp", true);
    await link(p.id, "telegram", false);
    expect(await demoteWhatsAppPrimary(p.id)).toEqual({ wasWhatsAppPrimary: true, newPrimary: "telegram" });
    expect(await primariesOf(p.id)).toEqual(["telegram"]);
    const wa = (await db.select().from(schema.channelLinks).where(eq(schema.channelLinks.userId, p.id))).find((l) => l.provider === "whatsapp");
    expect(wa?.status).toBe("active");
  });

  it("whatsapp only: no primary left", async () => {
    const p = await w.player();
    await link(p.id, "whatsapp", true);
    expect(await demoteWhatsAppPrimary(p.id)).toEqual({ wasWhatsAppPrimary: true, newPrimary: null });
    expect(await primariesOf(p.id)).toEqual([]);
  });

  it("telegram primary: untouched", async () => {
    const p = await w.player();
    await link(p.id, "telegram", true);
    expect(await demoteWhatsAppPrimary(p.id)).toEqual({ wasWhatsAppPrimary: false, newPrimary: null });
    expect(await primariesOf(p.id)).toEqual(["telegram"]);
  });
});

describe("player trial sweep", () => {
  it("moves an expired trial to free exactly once, with one notice and an audit row", async () => {
    const p = await w.player();
    const fresh = await w.player();
    await db.update(schema.users).set({ playerTrialStartedAt: daysAgo(domainConfig.playerTrialDays + 1) }).where(eq(schema.users.id, p.id));
    await db.update(schema.users).set({ playerTrialStartedAt: daysAgo(1) }).where(eq(schema.users.id, fresh.id));
    await link(p.id, "whatsapp", true);
    await link(p.id, "telegram", false);

    expect(await sweepExpiredPlayerTrials()).toContain(p.id);
    expect(await sweepExpiredPlayerTrials()).not.toContain(p.id);

    const u = await userOf(p.id);
    expect(u.playerPlan).toBe("free");
    expect(u.playerPlanChangedAt).not.toBeNull();
    expect(await primariesOf(p.id)).toEqual(["telegram"]);
    expect(await outbox({ kind: "player.trial_ended", userId: p.id })).toHaveLength(1);
    expect(await auditOf(p.id, "player.plan_changed")).toHaveLength(1);
    expect((await userOf(fresh.id)).playerPlan).toBe("trial");
    expect(await outbox({ kind: "player.trial_ended", userId: fresh.id })).toHaveLength(0);
  });

  const expiredWhatsAppPlayer = async () => {
    const p = await w.player();
    await db.update(schema.users).set({ playerTrialStartedAt: daysAgo(domainConfig.playerTrialDays + 1) }).where(eq(schema.users.id, p.id));
    await link(p.id, "whatsapp", true);
    await link(p.id, "telegram", false);
    return p;
  };

  it("window closed + template configured: the notice is forced on whatsapp", async () => {
    const p = await expiredWhatsAppPlayer();
    env.TELNYX_WA_TEMPLATE_TRIAL_ENDED = "player_trial_ended";
    try {
      await sweepExpiredPlayerTrials();
    } finally {
      env.TELNYX_WA_TEMPLATE_TRIAL_ENDED = undefined;
    }
    const [row] = await outbox({ kind: "player.trial_ended", userId: p.id });
    expect(row?.channel).toBe("whatsapp");
  });

  it("window closed + no template: the notice follows the new primary", async () => {
    const p = await expiredWhatsAppPlayer();
    env.TELNYX_WA_TEMPLATE_TRIAL_ENDED = undefined;
    await sweepExpiredPlayerTrials();
    const [row] = await outbox({ kind: "player.trial_ended", userId: p.id });
    expect(row?.channel ?? null).toBeNull();
  });

  it("setPlayerPlan with `from` does nothing when the plan already changed", async () => {
    const p = await w.player();
    await setPlayerPlan(p.id, "paid", "admin");
    expect((await setPlayerPlan(p.id, "free", "system", { from: "trial" })).changed).toBe(false);
    expect((await userOf(p.id)).playerPlan).toBe("paid");
  });
});

describe("frozen trial length", () => {
  it("changing the setting does not move a running trial", async () => {
    const p = await w.player();
    const start = daysAgo(10);
    await db.update(schema.users).set({ playerPlan: "trial", playerTrialStartedAt: start, playerTrialEndsAt: new Date(start.getTime() + 14 * DAY) }).where(eq(schema.users.id, p.id));
    const orig = domainConfig.playerTrialDays;
    (domainConfig as { playerTrialDays: number }).playerTrialDays = 3;
    try {
      const u = await userOf(p.id);
      const v = await playerPlanView(u);
      expect(v.trialDays).toBe(14);
      expect(v.daysRemaining).toBe(4);
      expect(await sweepExpiredPlayerTrials()).not.toContain(p.id);
      // a trial that starts now takes the current setting
      await setPlayerPlan(p.id, "free", "admin");
      await setPlayerPlan(p.id, "trial", "admin");
      const u2 = await userOf(p.id);
      expect(u2.playerTrialEndsAt!.getTime() - u2.playerTrialStartedAt!.getTime()).toBe(3 * DAY);
    } finally {
      (domainConfig as { playerTrialDays: number }).playerTrialDays = orig;
    }
  });
});

describe("structure trial autostart", () => {
  const row = async (id: string) => (await db.select().from(schema.structures).where(eq(schema.structures.id, id)))[0]!;

  it("a setup structure goes to trial with the setting's days; any other state is untouched", async () => {
    const s = await w.structure();
    await db.update(schema.structures).set({ serviceState: "setup" }).where(eq(schema.structures.id, s.id));
    const now = new Date();
    expect(await db.transaction((tx) => startStructureTrialIfSetup(tx, s.id, now))).toBe(true);
    const r = await row(s.id);
    expect(r.serviceState).toBe("trial");
    expect(r.trialStartedAt!.getTime()).toBe(now.getTime());
    expect(r.trialEndsAt!.getTime()).toBe(now.getTime() + domainConfig.gestoreTrialDays * 86_400_000);
    expect(r.serviceStateChangedAt!.getTime()).toBe(now.getTime());

    const later = new Date(now.getTime() + 3_600_000);
    expect(await db.transaction((tx) => startStructureTrialIfSetup(tx, s.id, later))).toBe(false);
    expect((await row(s.id)).trialStartedAt!.getTime()).toBe(now.getTime());

    // senza gestore o non attiva la prova non parte; parte quando arriva l'ultimo dei due
    const t = await w.structure();
    await db.update(schema.structures).set({ serviceState: "setup", managerUserId: null }).where(eq(schema.structures.id, t.id));
    expect(await db.transaction((tx) => startStructureTrialIfSetup(tx, t.id, now))).toBe(false);
    await db.update(schema.structures).set({ managerUserId: t.gestoreId, status: "draft" }).where(eq(schema.structures.id, t.id));
    expect(await db.transaction((tx) => startStructureTrialIfSetup(tx, t.id, now))).toBe(false);
    await db.update(schema.structures).set({ status: "active" }).where(eq(schema.structures.id, t.id));
    expect(await db.transaction((tx) => startStructureTrialIfSetup(tx, t.id, now))).toBe(true);

    await db.update(schema.structures).set({ serviceState: "expired" }).where(eq(schema.structures.id, s.id));
    expect(await db.transaction((tx) => startStructureTrialIfSetup(tx, s.id, later))).toBe(false);
    expect((await row(s.id)).serviceState).toBe("expired");
  });
});

describe("structure trial sweep", () => {
  it("trial -> ending (3 days left) -> expired (0 days left) with a notice to the manager", async () => {
    const s = await w.structure();
    const days = domainConfig.gestoreTrialDays;
    await db.update(schema.structures).set({ serviceState: "trial", trialStartedAt: daysAgo(days - 2) }).where(eq(schema.structures.id, s.id));
    expect((await sweepStructureTrials()).ending).toContain(s.id);
    const st = async () => (await db.select().from(schema.structures).where(eq(schema.structures.id, s.id)))[0]!;
    expect((await st()).serviceState).toBe("ending");
    expect((await st()).serviceStateChangedAt).not.toBeNull();
    expect(await outbox({ kind: "gestore.trial_expired", structureId: s.id })).toHaveLength(0);
    // the «ending» notice is sent once, with the days left
    expect((await sweepStructureTrials()).ending).not.toContain(s.id);
    const ending = await outbox({ kind: "gestore.trial_ending", structureId: s.id });
    expect(ending).toHaveLength(1);
    expect(ending[0]!.userId).toBe(s.gestoreId);
    expect(ending[0]!.payload).toMatchObject({ daysLeft: 2 });

    await db.update(schema.structures).set({ trialStartedAt: daysAgo(days + 1) }).where(eq(schema.structures.id, s.id));
    expect((await sweepStructureTrials()).expired).toContain(s.id);
    expect((await sweepStructureTrials()).expired).not.toContain(s.id);
    expect((await st()).serviceState).toBe("expired");
    const notices = await outbox({ kind: "gestore.trial_expired", structureId: s.id });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.userId).toBe(s.gestoreId);
  });

  it("an expired structure is left out of the catalog of new searches", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    expect((await loadCatalog()).some((c) => c.fieldId === f.id)).toBe(true);
    await db.update(schema.structures).set({ serviceState: "expired" }).where(eq(schema.structures.id, s.id));
    expect((await loadCatalog()).some((c) => c.fieldId === f.id)).toBe(false);
    await db.update(schema.structures).set({ serviceState: "ending" }).where(eq(schema.structures.id, s.id));
    expect((await loadCatalog()).some((c) => c.fieldId === f.id)).toBe(true);
  });

  it("view uses the configured trial length and price", () => {
    const v = structureTrialView({ id: "x", serviceState: "trial", serviceStateChangedAt: null, trialStartedAt: new Date() });
    expect(v).toMatchObject({ trialDays: domainConfig.gestoreTrialDays, daysRemaining: domainConfig.gestoreTrialDays, priceEur: domainConfig.gestorePlanPriceEur, billing: { available: false, subscription: null } });
  });
});
