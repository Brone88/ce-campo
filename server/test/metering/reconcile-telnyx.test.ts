import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { seedPriceList } from "../../src/db/seed";
import { domainConfig } from "../../src/domain/config";
import { totp } from "../../src/http/totp";
import { recordUsage, withOperation } from "../../src/metering";
import { observedEntries, reconcileTelnyxCosts, unmatchedCostRecords } from "../../src/metering/reconcile-telnyx";
import { recordCallHangup } from "../../src/metering/providers/telnyx";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { resetConfig } from "../domain/helpers";
import { detailRecords, failNext } from "../fakes/providers";
import { app, closeDb, db } from "../api/helpers";
import { pool } from "../../src/db/client";

const { usageEvents, providerCostRecords, priceList } = schema;

/** Prefisso unico: gli eventi di questo file si riconoscono (e si cancellano) senza toccare quelli degli altri. */
const P = `rt${randomUUID().slice(0, 8)}`;
const ref = (s: string) => `${P}-${s}`;
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");

const ctx = { actorRole: "system" as const, channel: "system" as const };
const inOp = <T>(fn: () => Promise<T>) => withOperation({ type: "conversation_free", ...ctx }, fn);
const event = async (provider: string, metric: string, providerRef: string) =>
  (await db.select().from(usageEvents).where(and(eq(usageEvents.provider, provider as never), eq(usageEvents.metric, metric), eq(usageEvents.providerRef, providerRef))))[0]!;

const msg = (id: string, over: Record<string, unknown> = {}) => ({ id, direction: "outbound", billing_type: "whatsapp_service", cost: "0.0040", rate: "0.00400", currency: "USD", created_at: iso(30), ...over });
const ai = (cc: string, session: string, over: Record<string, unknown> = {}) => ({ call_control_id: cc, conversation_id: "conv", telnyx_session_id: session, cost: "0.1", rate: "0.05", billed_sec: 120, duration_sec: 61, currency: "USD", created_at: iso(30), ...over });
const leg = (id: string, session: string, over: Record<string, unknown> = {}) => ({ id, telnyx_session_id: session, cost: "0.004", rate: "0.002", billed_sec: 60, direction: "outbound", currency: "USD", started_at: iso(30), ...over });

async function clean() {
  const mineEvents = like(usageEvents.providerRef, `%${P}%`);
  await db.delete(providerCostRecords).where(like(providerCostRecords.recordId, `${P}%`));
  await db.delete(usageEvents).where(mineEvents);
  // le versioni di listino `telnyx-api` e quelle del test di seed si rifanno a ogni prova
  // Eventi di ALTRI file (che girano in parallelo sullo stesso DB) possono essere stati prezzati da queste versioni: senza staccarli
  // la DELETE fallirebbe per la chiave esterna e le versioni resterebbero, falsando «nessun cambio di contenuto» nelle prove dopo.
  // Un evento altrui puo' agganciarsi tra lo stacco e la DELETE (o due scritture incrociarsi): si riprova.
  const mine = or(eq(priceList.source, "telnyx-api"), like(priceList.version, `${P}%`));
  for (let attempt = 1; ; attempt++) {
    try {
      await db.transaction(async (tx) => {
        const versions = tx.select({ id: priceList.id }).from(priceList).where(mine);
        await tx.update(usageEvents).set({ priceVersionId: null }).where(inArray(usageEvents.priceVersionId, versions));
        await tx.delete(priceList).where(mine);
      });
      break;
    } catch (e) {
      if (attempt >= 8) throw e;
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
  detailRecords.messaging.length = 0;
}

beforeEach(async () => {
  resetConfig();
  domainConfig.usdEurRate = 0.5;
  await clean();
});
afterEach(() => {
  resetConfig();
});
afterAll(async () => {
  await clean();
  await closeDb();
});

describe("reconcile Telnyx costs", () => {
  it("messaging out: actual cost lands on the event by providerRef = id, the estimate stays", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_whatsapp", metric: "message_out", quantity: 1, unit: "message", model: "session", providerRef: ref("m1") }));
    const before = await event("telnyx_whatsapp", "message_out", ref("m1"));
    detailRecords.messaging.push(msg(ref("m1")));
    const r = await reconcileTelnyxCosts();
    expect(r).toMatchObject({ fetched: { messaging: 1 }, updated: 1, matched: 1, unmatched: 0, errors: [] });
    const after = await event("telnyx_whatsapp", "message_out", ref("m1"));
    expect(after).toMatchObject({ actualNativeMicros: 4000, actualCurrency: "USD", actualCostMicros: 2000, actualSource: "telnyx-api" });
    expect(after.reconciledAt).toBeInstanceOf(Date);
    expect(after.costMicros).toBe(before.costMicros);
    expect(after.priceVersionId).toBe(before.priceVersionId);
  });

  it("messaging in: matches the \"in:\" prefixed providerRef", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_whatsapp", metric: "message_in", quantity: 1, unit: "message", model: "session", providerRef: `in:${ref("m2")}`, zeroCostIfNoPrice: true }));
    detailRecords.messaging.push(msg(ref("m2"), { direction: "inbound" }));
    await reconcileTelnyxCosts();
    expect(await event("telnyx_whatsapp", "message_in", `in:${ref("m2")}`)).toMatchObject({ actualNativeMicros: 4000, actualCostMicros: 2000 });
  });

  it("verify: matches the verification by id", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_verify", metric: "verification", quantity: 1, unit: "verification", providerRef: ref("v1") }));
    detailRecords.verify.push({ id: ref("v1"), verify_usage_fee: "0.03", rate: "0.03", currency: "USD", created_at: iso(30) });
    await reconcileTelnyxCosts();
    expect(await event("telnyx_verify", "verification", ref("v1"))).toMatchObject({ actualNativeMicros: 30_000, actualCostMicros: 15_000 });
  });

  describe("verify SMS leg", () => {
    const vrec = (id: string, ch: string, over: Record<string, unknown> = {}) => ({ id, verify_channel_id: ch, verify_usage_fee: "0.03", currency: "USD", created_at: iso(30), ...over });
    const sms = (id: string, over: Record<string, unknown> = {}) => ({ id, message_type: "SMS", product_name: "alphanumeric_id", direction: "outbound", cost: "0.0826", currency: "USD", created_at: iso(30), ...over });
    const mkEvent = (v: string) => inOp(() => recordUsage({ provider: "telnyx_verify", metric: "verification", quantity: 1, unit: "verification", providerRef: ref(v) }));

    it("same run: actual cost = fee + SMS, both records linked, rerun idempotent", async () => {
      await mkEvent("vs1");
      detailRecords.verify.push(vrec(ref("vs1"), ref("ch1")));
      detailRecords.messaging.push(sms(ref("ch1")));
      const r = await reconcileTelnyxCosts();
      expect(r).toMatchObject({ matched: 2, unmatched: 0 });
      expect(await event("telnyx_verify", "verification", ref("vs1"))).toMatchObject({ actualNativeMicros: 112_600, actualCostMicros: 56_300 });
      const again = await reconcileTelnyxCosts();
      expect(again).toMatchObject({ updated: 0, matched: 2, unmatched: 0, priceVersion: null });
      const [v] = await db.select().from(providerCostRecords).where(eq(providerCostRecords.recordId, ref("vs1")));
      expect(v!.channelRef).toBe(ref("ch1"));
    });

    it("SMS arriving in a later run still completes the cost", async () => {
      await mkEvent("vs2");
      detailRecords.verify.push(vrec(ref("vs2"), ref("ch2")));
      await reconcileTelnyxCosts();
      expect(await event("telnyx_verify", "verification", ref("vs2"))).toMatchObject({ actualNativeMicros: 30_000 });
      detailRecords.verify.length = 0;
      detailRecords.messaging.push(sms(ref("ch2")));
      const r = await reconcileTelnyxCosts();
      expect(r).toMatchObject({ matched: 2, unmatched: 0 });
      expect(await event("telnyx_verify", "verification", ref("vs2"))).toMatchObject({ actualNativeMicros: 112_600, actualCostMicros: 56_300 });
    });

    it("price list verification = fee + SMS, and an SMS without a verify stays unmatched and unpriced", async () => {
      detailRecords.verify.push(vrec(ref("vs3"), ref("ch3")));
      detailRecords.messaging.push(sms(ref("ch3")), sms(ref("lonely")));
      const r = await reconcileTelnyxCosts();
      expect(r).toMatchObject({ matched: 0, unmatched: 3 });
      const rows = await db.select().from(priceList).where(eq(priceList.version, r.priceVersion!));
      expect(rows.map((x) => `${x.provider}/${x.metric}/${x.model}=${x.unitPriceMicros}`)).toEqual(["telnyx_verify/verification/=112600"]);
    });
  });

  it("voice: ai-voice-assistant fills ai_assistant_cost (missing -> real, quantity = billed seconds); call-control legs are summed per session via the ai record", async () => {
    const cc = ref("call1");
    await inOp(() => recordCallHangup(cc, 61, "outbound"));
    const missing = await event("telnyx_voice", "ai_assistant_cost", cc);
    expect(missing).toMatchObject({ missing: true });
    detailRecords["ai-voice-assistant"].push(ai(cc, ref("sess1")));
    detailRecords["call-control"].push(leg(ref("legA"), ref("sess1")), leg(ref("legB"), ref("sess1"), { cost: "0.006" }));
    const r = await reconcileTelnyxCosts();
    expect(r).toMatchObject({ matched: 3, unmatched: 0 });
    const a = await event("telnyx_voice", "ai_assistant_cost", cc);
    expect(a).toMatchObject({ missing: false, missingReason: null, quantity: 120, actualNativeMicros: 100_000, actualCostMicros: 50_000, costMicros: null });
    expect(await event("telnyx_voice", "call_seconds", cc)).toMatchObject({ actualNativeMicros: 10_000, actualCostMicros: 5000 });
  });

  it("a call-control record whose session has no ai record stays unmatched and is counted", async () => {
    detailRecords["call-control"].push(leg(ref("legX"), ref("sessX")));
    detailRecords.verify.push({ id: ref("v-orphan"), verify_usage_fee: "0.03", rate: "0.03", currency: "USD", created_at: iso(30) });
    const r = await reconcileTelnyxCosts();
    expect(r).toMatchObject({ matched: 0, unmatched: 2 });
    const counts = await unmatchedCostRecords(new Date(Date.now() - 3600_000 * 3), new Date());
    expect(Object.fromEntries(counts.map((c) => [c.recordType, c.count]))).toEqual({ "call-control": 1, verify: 1 });
  });

  it("is idempotent: a second run changes nothing and writes no price version", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_whatsapp", metric: "message_out", quantity: 1, unit: "message", model: "session", providerRef: ref("m3") }));
    detailRecords.messaging.push(msg(ref("m3")));
    const first = await reconcileTelnyxCosts();
    expect(first.priceVersion).toMatch(/^telnyx-api-\d{4}-\d{2}-\d{2}$/);
    const snapshot = await event("telnyx_whatsapp", "message_out", ref("m3"));
    const second = await reconcileTelnyxCosts();
    expect(second).toMatchObject({ updated: 0, matched: 1, unmatched: 0, priceVersion: null });
    expect(await event("telnyx_whatsapp", "message_out", ref("m3"))).toEqual(snapshot);
    expect(await db.select().from(providerCostRecords)).toHaveLength(1);
  });

  it("converts USD with the usd_eur_rate setting and re-applies a changed rate on the next run", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_whatsapp", metric: "message_out", quantity: 1, unit: "message", model: "template", providerRef: ref("m4") }));
    detailRecords.messaging.push(msg(ref("m4"), { billing_type: "whatsapp_utility", cost: "0.0340" }));
    await reconcileTelnyxCosts();
    expect((await event("telnyx_whatsapp", "message_out", ref("m4"))).actualCostMicros).toBe(17_000);
    domainConfig.usdEurRate = 0.9;
    const r = await reconcileTelnyxCosts();
    expect(r.updated).toBe(1);
    expect(await event("telnyx_whatsapp", "message_out", ref("m4"))).toMatchObject({ actualNativeMicros: 34_000, actualCostMicros: 30_600 });
  });

  it("an unsupported currency keeps the raw value and leaves the effective cost to the estimate", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_whatsapp", metric: "message_out", quantity: 1, unit: "message", model: "session", providerRef: ref("m5") }));
    detailRecords.messaging.push(msg(ref("m5"), { currency: "JPY", cost: "0.5" }));
    await reconcileTelnyxCosts();
    expect(await event("telnyx_whatsapp", "message_out", ref("m5"))).toMatchObject({ actualNativeMicros: 500_000, actualCurrency: "JPY", actualCostMicros: null });
  });

  it("stores only whitelisted fields: no phone numbers", async () => {
    detailRecords.messaging.push(msg(ref("m6"), { cld: "+393331112222", cli: "+390000000000" }));
    await reconcileTelnyxCosts();
    const [row] = await db.select().from(providerCostRecords);
    expect(JSON.stringify(row)).not.toMatch(/\+39|333111|cld|cli/);
  });

  it("a Telnyx failure on one type does not stop the others", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_verify", metric: "verification", quantity: 1, unit: "verification", providerRef: ref("v2") }));
    detailRecords.verify.push({ id: ref("v2"), verify_usage_fee: "0.03", rate: "0.03", currency: "USD", created_at: iso(30) });
    failNext.detail_records = new Error("boom");
    const r = await reconcileTelnyxCosts();
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/^messaging: boom/);
    expect(await event("telnyx_verify", "verification", ref("v2"))).toMatchObject({ actualNativeMicros: 30_000 });
  });
});

describe("robustness", () => {
  it("duplicate records from shifting pages do not abort the run", async () => {
    await inOp(() => recordUsage({ provider: "telnyx_whatsapp", metric: "message_out", quantity: 1, unit: "message", model: "session", providerRef: ref("d1") }));
    detailRecords.messaging.push(msg(ref("d1")), msg(ref("d1")));
    const r = await reconcileTelnyxCosts();
    expect(r.errors).toEqual([]);
    expect(await db.select().from(providerCostRecords).where(like(providerCostRecords.recordId, `${P}%`))).toHaveLength(1);
    expect((await event("telnyx_whatsapp", "message_out", ref("d1"))).actualNativeMicros).toBe(4000);
  });

  it("two ai-voice-assistant records of one call_control_id are summed", async () => {
    const cc = ref("dupcall");
    await inOp(() => recordCallHangup(cc, 100, "outbound"));
    detailRecords["ai-voice-assistant"].push(ai(cc, ref("sd"), { cost: "0.05", billed_sec: 60 }), ai(cc, ref("sd"), { cost: "0.03", billed_sec: 60, created_at: iso(20) }));
    expect((await reconcileTelnyxCosts()).errors).toEqual([]);
    expect(await event("telnyx_voice", "ai_assistant_cost", cc)).toMatchObject({ quantity: 120, actualNativeMicros: 80_000 });
  });

  it("a session with a leg older than the window is summed over all its legs", async () => {
    const cc = ref("oldleg");
    await inOp(() => recordCallHangup(cc, 100, "outbound", ref("sessold")));
    detailRecords["ai-voice-assistant"].push(ai(cc, ref("sessold")));
    detailRecords["call-control"].push(leg(ref("oldA"), ref("sessold"), { cost: "0.004", started_at: iso(60 * 60) }));
    await reconcileTelnyxCosts({ windowHours: 100 });
    expect((await event("telnyx_voice", "call_seconds", cc)).actualNativeMicros).toBe(4000);
    // second leg arrives; the first is out of the 48 h window now but still counted
    detailRecords["call-control"].length = 0;
    detailRecords["call-control"].push(leg(ref("oldB"), ref("sessold"), { cost: "0.006", started_at: iso(30) }));
    await reconcileTelnyxCosts({ windowHours: 1 });
    expect((await event("telnyx_voice", "call_seconds", cc)).actualNativeMicros).toBe(10_000);
  });

  it("matches the call by the stored call_session_id even without an ai record", async () => {
    const cc = ref("sesscall");
    await inOp(() => recordCallHangup(cc, 40, "inbound", ref("sessS")));
    expect(await event("telnyx_voice", "call_seconds", cc)).toMatchObject({ providerSessionRef: ref("sessS") });
    detailRecords["call-control"].push(leg(ref("sL"), ref("sessS"), { direction: "inbound" }));
    expect((await reconcileTelnyxCosts()).matched).toBe(1);
    expect(await event("telnyx_voice", "call_seconds", cc)).toMatchObject({ actualNativeMicros: 4000 });
  });

  it("an unconvertible currency leaves the AI assistant cost missing", async () => {
    const cc = ref("jpy");
    await inOp(() => recordCallHangup(cc, 61, "outbound"));
    detailRecords["ai-voice-assistant"].push(ai(cc, ref("sj"), { currency: "JPY" }));
    await reconcileTelnyxCosts();
    expect(await event("telnyx_voice", "ai_assistant_cost", cc)).toMatchObject({ missing: true, actualCostMicros: null, quantity: 120 });
  });
});

describe("price list from observed costs", () => {
  const row = (over: Record<string, unknown>) =>
    ({ recordType: "messaging", direction: "outbound", billingType: "whatsapp_service", currency: "USD", nativeMicros: 4000, rateMicros: 4000, occurredAt: new Date(), ...over }) as never;

  it("derives entries per direction from the most frequent non-zero observation and ignores zero rates", () => {
    const at = (d: string) => new Date(d);
    const entries = observedEntries([
      row({ direction: "outbound", nativeMicros: 4000, occurredAt: at("2026-11-01") }),
      row({ direction: "outbound", nativeMicros: 4000, occurredAt: at("2026-11-02") }),
      row({ direction: "outbound", nativeMicros: 5000, occurredAt: at("2026-11-03") }),
      row({ direction: "inbound", nativeMicros: 3000 }),
      row({ billingType: "whatsapp_utility", nativeMicros: 0 }),
      // una chiamata a due gambe: (2000 + 6000) micro per 120 s = 4000 al minuto
      row({ recordType: "call-control", telnyxSessionId: "s", direction: "outbound", nativeMicros: 2000, rateMicros: 1000, billedSec: 120 }),
      row({ recordType: "call-control", telnyxSessionId: "s", direction: "outbound", nativeMicros: 6000, rateMicros: 3000, billedSec: 60 }),
      row({ recordType: "call-control", telnyxSessionId: "z", direction: "inbound", rateMicros: 0, nativeMicros: 0, billedSec: 0 }),
      row({ recordType: "ai-voice-assistant", rateMicros: 50_000, nativeMicros: 100_000 }),
      row({ recordType: "verify", nativeMicros: 30_000, rateMicros: 30_000 }),
    ]);
    const by = Object.fromEntries(entries.map((e) => [`${e.provider}/${e.metric}/${e.model}`, e.unitPriceMicros]));
    expect(by).toEqual({
      "telnyx_whatsapp/message_in/": 3000,
      "telnyx_whatsapp/message_out/session": 4000,
      "telnyx_voice/call_seconds/outbound": 4000,
      "telnyx_voice/ai_assistant_cost/": 50_000,
      "telnyx_verify/verification/": 30_000,
    });
  });

  it("writes a version in USD only when the content changes, then new events use it (ai_assistant_cost is estimated, not missing)", async () => {
    detailRecords["ai-voice-assistant"].push(ai(ref("c1"), ref("s1")));
    detailRecords["call-control"].push(leg(ref("l1"), ref("s1")));
    detailRecords.messaging.push(msg(ref("m7")));
    const first = await reconcileTelnyxCosts();
    expect(first.priceVersion).toBeTruthy();
    const rows = await db.select().from(priceList).where(eq(priceList.version, first.priceVersion!));
    expect(rows.every((r) => r.source === "telnyx-api" && r.currency === "USD")).toBe(true);
    expect(rows.map((r) => `${r.provider}/${r.metric}/${r.model}`).sort()).toEqual(
      ["telnyx_voice/ai_assistant_cost/", "telnyx_voice/call_seconds/outbound", "telnyx_whatsapp/message_out/session"].sort(),
    );
    expect((await reconcileTelnyxCosts()).priceVersion).toBeNull();

    // un evento nuovo e' stimato col listino osservato: 120 s a 0,05 USD/min, cambio 0,5
    await inOp(() => recordCallHangup(ref("c2"), 120, "outbound"));
    expect(await event("telnyx_voice", "ai_assistant_cost", ref("c2"))).toMatchObject({ missing: false, quantity: 120, costMicros: 50_000 });

    // un'altra tariffa osservata: nuova versione (nome col suffisso se la data e' gia' presa), con le voci non osservate riportate
    detailRecords.messaging.length = 0;
    detailRecords["ai-voice-assistant"].length = 0;
    detailRecords["call-control"].length = 0;
    detailRecords.messaging.push(msg(ref("m8"), { cost: "0.0050", created_at: iso(1) }));
    const second = await reconcileTelnyxCosts();
    expect(second.priceVersion).toMatch(/^telnyx-api-\d{4}-\d{2}-\d{2}-2$/);
    const carried = await db.select().from(priceList).where(eq(priceList.version, second.priceVersion!));
    expect(carried).toHaveLength(3);
    expect(carried.find((r) => r.metric === "ai_assistant_cost")?.unitPriceMicros).toBe(50_000);
    expect(carried.find((r) => r.metric === "message_out")?.unitPriceMicros).toBe(5000);
  });

  it("without an observed price the hangup keeps the AI assistant cost missing", async () => {
    await inOp(() => recordCallHangup(ref("c3"), 30, "inbound"));
    expect(await event("telnyx_voice", "ai_assistant_cost", ref("c3"))).toMatchObject({ missing: true, missingReason: "provider_not_exposed", costMicros: null });
  });

  it("the seed never lets a JSON Telnyx entry shadow a telnyx-api row", async () => {
    detailRecords.messaging.push(msg(ref("m9")));
    const { priceVersion } = await reconcileTelnyxCosts();
    expect(priceVersion).toBeTruthy();
    const dir = mkdtempSync(join(tmpdir(), "pl-"));
    const file = join(dir, "price-list.json");
    const version = `${P}-seed`;
    writeFileSync(
      file,
      JSON.stringify({
        version,
        entries: [
          { provider: "telnyx_whatsapp", metric: "message_out", model: "session", unit: "message", unitPriceMicros: 99, source: "PLACEHOLDER" },
          { provider: "telnyx_whatsapp", metric: "message_in", unit: "message", unitPriceMicros: 98, source: "PLACEHOLDER" },
          { provider: "telnyx_voice", metric: "call_attempt", unit: "call", unitPriceMicros: 1, source: "PLACEHOLDER" },
        ],
      }),
    );
    const envRec = env as unknown as Record<string, unknown>;
    const prev = env.PRICE_LIST_FILE;
    envRec.PRICE_LIST_FILE = file;
    try {
      await seedPriceList();
    } finally {
      envRec.PRICE_LIST_FILE = prev;
    }
    const seeded = await db.select().from(priceList).where(eq(priceList.version, version));
    // message_out/session e osservata (saltata); message_in no (inserita)
    expect(seeded.map((r) => r.metric).sort()).toEqual(["call_attempt", "message_in"]);
  });
});

describe("pagination and query shape of listDetailRecords", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows meta.total_pages and filters by the record type's own date field", async () => {
    const { listDetailRecords } = await vi.importActual<typeof import("../../src/metering/providers/telnyx")>("../../src/metering/providers/telnyx");
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        const page = Number(new URL(url).searchParams.get("page[number]"));
        return new Response(JSON.stringify({ data: [{ id: `r${page}a` }, { id: `r${page}b` }], meta: { total_pages: 3, total_results: 6, page_number: page, page_size: 2 } }), { status: 200 });
      }),
    );
    const since = new Date("2026-11-22T10:00:00Z");
    const got = (await listDetailRecords("call-control", since)).records;
    expect(got.map((r) => r.id)).toEqual(["r1a", "r1b", "r2a", "r2b", "r3a", "r3b"]);
    expect(urls).toHaveLength(3);
    const q = new URL(urls[0]!).searchParams;
    expect(q.get("filter[record_type]")).toBe("call-control");
    expect(q.get("filter[started_at][gte]")).toBe(since.toISOString());
    expect(new URL(urls[2]!).searchParams.get("page[number]")).toBe("3");
    await listDetailRecords("messaging", since);
    expect(new URL(urls[3]!).searchParams.get("filter[created_at][gte]")).toBe(since.toISOString());
  });
});

describe("effective cost in the admin report", () => {
  async function adminAgent() {
    await resetAdminLockouts();
    const agent = request.agent(app);
    const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    const m = await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
    expect(m.status).toBe(200);
    return agent;
  }

  it("operation cost prefers the real cost; POST /report/reconcile runs the job and returns counts; quality counts unmatched records", async () => {
    let operationId = "";
    await withOperation({ type: "conversation_free", ...ctx }, async (c) => {
      operationId = c.operationId;
      await recordUsage({ provider: "telnyx_whatsapp", metric: "message_out", quantity: 1, unit: "message", model: "session", providerRef: ref("m10") });
    });
    const est = (await event("telnyx_whatsapp", "message_out", ref("m10"))).costMicros;
    detailRecords.messaging.push(msg(ref("m10"), { cost: "0.0100" }));
    detailRecords.verify.push({ id: ref("v-lost"), verify_usage_fee: "0.03", rate: "0.03", currency: "USD", created_at: iso(30) });
    const agent = await adminAgent();
    const rec = await agent.post("/admin/api/report/reconcile");
    expect(rec.status).toBe(200);
    expect(rec.body).toMatchObject({ updated: 1, matched: 1, unmatched: 1, errors: [] });
    const detail = await agent.get(`/admin/api/report/operations/${operationId}`);
    expect(detail.body.operation.costMicros).toBe(5000);
    expect(est).not.toBe(5000);
    expect(detail.body.timeline[0].costMicros).toBe(5000);
    const quality = await agent.get("/admin/api/report/quality");
    expect(quality.body.unmatchedCostRecords).toEqual([{ recordType: "verify", count: 1 }]);
  });

  it("POST /report/reconcile: 409 while another run holds the lock, 503 without a Telnyx key, no audit row on either", async () => {
    const agent = await adminAgent();
    const audits = async () => (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "report.reconcile"))).length;
    const before = await audits();
    const holder = await pool.connect();
    await holder.query("select pg_advisory_lock($1)", [720_072]);
    try {
      const busy = await agent.post("/admin/api/report/reconcile");
      expect(busy.status).toBe(409);
      expect(busy.body.error.code ?? busy.body.error).toBeTruthy();
    } finally {
      await holder.query("select pg_advisory_unlock($1)", [720_072]);
      holder.release();
    }
    const envRec = env as unknown as Record<string, unknown>;
    const key = env.TELNYX_API_KEY;
    envRec.TELNYX_API_KEY = "";
    try {
      expect((await agent.post("/admin/api/report/reconcile")).status).toBe(503);
    } finally {
      envRec.TELNYX_API_KEY = key;
    }
    expect(await audits()).toBe(before);
  });

  it("the reconcile endpoint is behind the admin guard", async () => {
    expect((await request(app).post("/admin/api/report/reconcile")).status).toBe(401);
  });
});
