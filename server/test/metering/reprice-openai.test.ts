import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { seedPriceList } from "../../src/db/seed";
import { domainConfig } from "../../src/domain/config";
import { classifierModel, pickPrice, recordUsage, repriceUsage, warnMissingOpenAIPrices, withOperation } from "../../src/metering";
import { resetConfig } from "../domain/helpers";
import { closeDb, db } from "../api/helpers";

const { usageEvents, priceList } = schema;

/** Prefisso unico: modelli e riferimenti di questo file non toccano quelli degli altri. */
const P = `rp${randomUUID().slice(0, 8)}`;
const model = (s: string) => `${P}-${s}`;

const inOp = <T>(fn: () => Promise<T>) => withOperation({ type: "conversation_free", actorRole: "system", channel: "system" }, fn);
const usage = (m: string, providerRef: string, quantity = 2_000_000) =>
  inOp(() => recordUsage({ provider: "openai", metric: "input_tokens", quantity, unit: "token", model: m, providerRef }));
const event = async (providerRef: string) =>
  (await db.select().from(usageEvents).where(and(eq(usageEvents.provider, "openai"), eq(usageEvents.providerRef, providerRef))))[0]!;
const addPrice = (version: string, m: string, unitPriceMicros: number, source: string, currency: "EUR" | "USD", validFrom: Date) =>
  db.insert(priceList).values({
    version: `${P}-${version}`,
    contentHash: "t",
    provider: "openai",
    metric: "input_tokens",
    model: m,
    unit: "1M token",
    unitPriceMicros,
    currency,
    source,
    validFrom,
  });

async function clean() {
  await db.delete(usageEvents).where(like(usageEvents.providerRef, `${P}%`));
  await db.delete(priceList).where(like(priceList.version, `${P}%`));
}

const past = new Date(Date.now() - 60_000);
const later = new Date(Date.now() + 60_000);

beforeEach(async () => {
  resetConfig();
  domainConfig.usdEurRate = 0.5;
  await clean();
});
afterAll(async () => {
  await clean();
  await closeDb();
});

describe("repriceUsage (openai)", () => {
  it("reprices an event priced from a PLACEHOLDER entry, converting USD to EUR", async () => {
    const m = model("a");
    await addPrice("old", m, 2_500_000, "PLACEHOLDER", "EUR", past);
    await usage(m, `${P}-a`);
    expect((await event(`${P}-a`)).costMicros).toBe(5_000_000);

    await addPrice("new", m, 100_000, "openai-pricing-2026-11-24", "USD", later);
    const r = await repriceUsage({ provider: "openai", onlyRefPrefix: P });
    expect(r.updated).toBeGreaterThanOrEqual(1);
    const e = await event(`${P}-a`);
    // 2M token * 0.10 USD / 1M * 0.5 = 0.1 EUR
    expect(e.costMicros).toBe(100_000);
    expect(e.missing).toBe(false);
    const [row] = await db.select().from(priceList).where(eq(priceList.id, e.priceVersionId!));
    expect(row!.source).toBe("openai-pricing-2026-11-24");
  });

  it("turns a no_price event into a priced one", async () => {
    const m = model("b");
    await usage(m, `${P}-b`, 1_000_000);
    const before = await event(`${P}-b`);
    expect(before).toMatchObject({ costMicros: null, missingReason: "no_price" });

    await addPrice("new", m, 400_000, "openai-pricing-2026-11-24", "USD", later);
    await repriceUsage({ provider: "openai", onlyRefPrefix: P });
    const e = await event(`${P}-b`);
    expect(e).toMatchObject({ costMicros: 200_000, missing: false, missingReason: null });
    expect(e.priceVersionId).not.toBeNull();
  });

  it("is idempotent and never touches actual_* columns", async () => {
    const m = model("c");
    await addPrice("old", m, 1_000_000, "PLACEHOLDER", "EUR", past);
    await usage(m, `${P}-c`, 1_000_000);
    await db.update(usageEvents).set({ actualCostMicros: 777, actualNativeMicros: 1554, actualCurrency: "USD", actualSource: "x" }).where(eq(usageEvents.providerRef, `${P}-c`));
    await addPrice("new", m, 200_000, "openai-pricing-2026-11-24", "USD", later);

    await repriceUsage({ provider: "openai", onlyRefPrefix: P });
    const first = await event(`${P}-c`);
    expect(first).toMatchObject({ costMicros: 100_000, actualCostMicros: 777, actualNativeMicros: 1554, actualCurrency: "USD", actualSource: "x" });
    const second = await repriceUsage({ provider: "openai", onlyRefPrefix: P });
    expect(await event(`${P}-c`)).toEqual(first);
    // l'evento non e' piu' prezzato da un PLACEHOLDER: non viene ne' esaminato ne' modificato
    const stillPlaceholder = await db
      .select({ id: usageEvents.id })
      .from(usageEvents)
      .innerJoin(priceList, eq(usageEvents.priceVersionId, priceList.id))
      .where(and(like(usageEvents.providerRef, `${P}%`), eq(priceList.source, "PLACEHOLDER")));
    expect(stillPlaceholder).toHaveLength(0);
    expect(second.updated).toBe(0);
  });

  it("keeps a missing event missing (cost untouched) when its placeholder price is replaced", async () => {
    const m = model("m");
    await addPrice("old", m, 2_500_000, "PLACEHOLDER", "EUR", past);
    await inOp(() =>
      recordUsage({ provider: "openai", metric: "input_tokens", quantity: 5, unit: "token", model: m, providerRef: `${P}-m`, missing: true, missingReason: "provider_not_exposed" }),
    );
    await addPrice("new", m, 100_000, "openai-pricing-2026-11-24", "USD", later);
    await repriceUsage({ provider: "openai", onlyRefPrefix: P });
    expect(await event(`${P}-m`)).toMatchObject({ missing: true, missingReason: "provider_not_exposed", costMicros: null, quantity: 0 });
  });

  it("heals a zero-quantity no_price event to cost 0, and dry-run writes nothing", async () => {
    const m = model("z");
    await usage(m, `${P}-z`, 0);
    expect(await event(`${P}-z`)).toMatchObject({ costMicros: null, missingReason: "no_price" });
    const dry = await repriceUsage({ provider: "openai", dryRun: true, onlyRefPrefix: P });
    expect(dry.updated).toBe(1);
    expect(await event(`${P}-z`)).toMatchObject({ costMicros: null, missingReason: "no_price" });
    await repriceUsage({ provider: "openai", onlyRefPrefix: P });
    expect(await event(`${P}-z`)).toMatchObject({ costMicros: 0, missingReason: null });
    expect((await repriceUsage({ provider: "openai", onlyRefPrefix: P })).examined).toBe(0);
  });

  it("leaves non-placeholder events alone", async () => {
    const m = model("d");
    await addPrice("real", m, 100_000, "openai-pricing-2026-11-24", "USD", past);
    await usage(m, `${P}-d`);
    const before = await event(`${P}-d`);
    await addPrice("newer", m, 999_999, "openai-pricing-2026-12-01", "USD", later);
    await repriceUsage({ provider: "openai", onlyRefPrefix: P });
    expect(await event(`${P}-d`)).toEqual(before);
  });
});

describe("model snapshot names", () => {
  it("matches a dated snapshot to the aliased list entry, and prefers an exact entry", async () => {
    const alias = model("e");
    await addPrice("v", alias, 100_000, "openai-pricing-2026-11-24", "USD", past);
    await usage(`${alias}-2026-05-01`, `${P}-e`);
    expect(await event(`${P}-e`)).toMatchObject({ costMicros: 100_000, missingReason: null });

    const rows = await db.select().from(priceList).where(like(priceList.version, `${P}%`));
    expect(pickPrice(rows, `${alias}-2026-05-01`)?.model).toBe(alias);
    expect(pickPrice(rows, "unrelated-model")).toBeNull();
    await addPrice("v2", `${alias}-2026-05-01`, 1, "x", "USD", past);
    const rows2 = await db.select().from(priceList).where(like(priceList.version, `${P}%`));
    expect(pickPrice(rows2, `${alias}-2026-05-01`)?.model).toBe(`${alias}-2026-05-01`);
  });
});

describe("startup price warning", () => {
  it("classifierModel falls back to the delegation model", async () => {
    const { env } = await import("../../src/config/env");
    const saved = env.OPENAI_CLASSIFIER_MODEL;
    try {
      env.OPENAI_CLASSIFIER_MODEL = undefined;
      expect(classifierModel()).toBe(env.OPENAI_DELEGATION_MODEL);
      env.OPENAI_CLASSIFIER_MODEL = "x";
      expect(classifierModel()).toBe("x");
    } finally {
      env.OPENAI_CLASSIFIER_MODEL = saved;
    }
  });

  it("warns for a configured model without price entries and stays silent for a priced one", async () => {
    const priced = model("f");
    await addPrice("v", priced, 100_000, "openai-pricing-2026-11-24", "USD", past);
    const warnings = await warnMissingOpenAIPrices([
      { label: "OPENAI_DELEGATION_MODEL", model: model("unpriced") },
      { label: "OPENAI_CLASSIFIER_MODEL", model: priced, metrics: ["input_tokens"] },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("OPENAI_DELEGATION_MODEL");
  });

  it("finds all prices for the configured defaults in the seeded list", async () => {
    await seedPriceList();
    expect(await warnMissingOpenAIPrices()).toEqual([]);
  });
});
