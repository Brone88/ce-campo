import request from "supertest";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { domainConfig } from "../../src/domain/config";
import { envDefaults, loadSettings } from "../../src/domain/settings";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { totp } from "../../src/http/totp";
import { resetConfig } from "../domain/helpers";
import { failNext, sent } from "../fakes/providers";
import { ProviderError } from "../../src/metering/providers/errors";
import { app, closeDb, db } from "./helpers";

async function adminAgent() {
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  expect(l.status).toBe(200);
  const m = await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
  expect(m.status).toBe(200);
  return agent;
}

const clean = async () => {
  await db.execute(sql`update admin_settings set values = '{}'::jsonb, version = 1 where id = 1`);
  resetConfig();
};
const row = async () => (await db.select().from(schema.adminSettings))[0]!;

beforeAll(clean);
beforeEach(() => resetAdminLockouts());
afterEach(clean);
afterAll(async () => {
  await clean();
  await closeDb();
});

describe("admin settings", () => {
  it("GET returns the env defaults and the version", async () => {
    const agent = await adminAgent();
    const r = await agent.get("/admin/api/settings");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ settings: envDefaults(), defaults: envDefaults(), version: 1, maintenance: { player: false, gestore: false } });
  });

  it("PUT saves, applies to domainConfig, bumps the version and stores only the differences", async () => {
    const agent = await adminAgent();
    const next = { ...envDefaults(), phoneRetryMax: 5, agentTurnsPerHour: 7 };
    const r = await agent.put("/admin/api/settings").send({ ...next, version: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ settings: next, defaults: envDefaults(), version: 2, maintenance: { player: false, gestore: false } });
    expect(domainConfig.phoneRetryMax).toBe(5);
    expect(domainConfig.agentTurnsPerHour).toBe(7);
    const saved = await row();
    expect(saved.values).toEqual({ phoneRetryMax: 5, agentTurnsPerHour: 7 });
    expect(saved.version).toBe(2);
    expect((await agent.get("/admin/api/settings")).body.settings).toEqual(next);
  });

  it("a stale version is a 409 version_conflict and changes nothing", async () => {
    const agent = await adminAgent();
    const body = { ...envDefaults(), phoneRetryMax: 2 };
    expect((await agent.put("/admin/api/settings").send({ ...body, version: 1 })).status).toBe(200);
    const r = await agent.put("/admin/api/settings").send({ ...body, phoneRetryMax: 9, version: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("version_conflict");
    expect((await row()).values).toEqual({ phoneRetryMax: 2 });
    expect(domainConfig.phoneRetryMax).toBe(2);
  });

  it("usdEurRate accepts decimals, is stored as an override and reaches domainConfig", async () => {
    const agent = await adminAgent();
    const r = await agent.put("/admin/api/settings").send({ ...envDefaults(), usdEurRate: 0.9234, version: 1 });
    expect(r.status).toBe(200);
    expect((await row()).values).toEqual({ usdEurRate: 0.9234 });
    expect(domainConfig.usdEurRate).toBe(0.9234);
  });

  it("gestorePushAckSeconds: default 90, 0 is allowed (parallel send), saved as an override and applied to domainConfig", async () => {
    const agent = await adminAgent();
    expect(envDefaults().gestorePushAckSeconds).toBe(90);
    const r = await agent.put("/admin/api/settings").send({ ...envDefaults(), gestorePushAckSeconds: 0, version: 1 });
    expect(r.status).toBe(200);
    expect((await row()).values).toEqual({ gestorePushAckSeconds: 0 });
    expect(domainConfig.gestorePushAckSeconds).toBe(0);
    expect((await agent.put("/admin/api/settings").send({ ...envDefaults(), gestorePushAckSeconds: 600, version: 2 })).status).toBe(200);
  });

  it("out-of-bounds, non-integer and missing values are a 400", async () => {
    const agent = await adminAgent();
    for (const bad of [{ phoneRetryMax: 11 }, { gestoreCheckFallbackMinutes: 0 }, { agentTurnsPerDay: 10001 }, { accountDeletionGraceDays: 1.5 }, { phoneRetryIntervalMin: "5" }, { phoneBusyDeferSec: 29 }, { phoneBusyDeferSec: 601 }, { gestorePushAckSeconds: -1 }, { gestorePushAckSeconds: 601 }, { gestorePushAckSeconds: 1.5 }, { phoneConcurrentCalls: 0 }, { phoneConcurrentCalls: 11 }, { usdEurRate: 0.05 }, { usdEurRate: 0.12345 }, { usdEurRate: 11 }, { usdEurRate: "0.9" }]) {
      const r = await agent.put("/admin/api/settings").send({ ...envDefaults(), ...bad, version: 1 });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe("invalid_request");
    }
    const { version: _v, ...noVersion } = { ...envDefaults(), version: 1 };
    expect((await agent.put("/admin/api/settings").send(noVersion)).status).toBe(400);
    expect((await row()).version).toBe(1);
  });

  describe("phoneConcurrentCalls sync with Telnyx", () => {
    const envRec = env as unknown as Record<string, unknown>;
    const prevProfile = env.TELNYX_OUTBOUND_VOICE_PROFILE_ID;
    beforeEach(() => {
      envRec.TELNYX_OUTBOUND_VOICE_PROFILE_ID = "profile-test";
    });
    afterEach(() => {
      envRec.TELNYX_OUTBOUND_VOICE_PROFILE_ID = prevProfile;
    });

    it("every save sets the limit on Telnyx, even when unchanged (realigns a drifted profile)", async () => {
      const agent = await adminAgent();
      const next = { ...envDefaults(), phoneConcurrentCalls: 5 };
      expect((await agent.put("/admin/api/settings").send({ ...next, version: 1 })).status).toBe(200);
      expect(sent.concurrentLimits).toEqual([{ profileId: "profile-test", limit: 5 }]);
      expect(domainConfig.phoneConcurrentCalls).toBe(5);
      expect((await agent.put("/admin/api/settings").send({ ...next, phoneRetryMax: 4, version: 2 })).status).toBe(200);
      expect(sent.concurrentLimits).toEqual([
        { profileId: "profile-test", limit: 5 },
        { profileId: "profile-test", limit: 5 },
      ]);
      expect((await agent.put("/admin/api/settings").send({ ...envDefaults(), phoneRetryMax: 4, version: 3 })).status).toBe(200);
      expect(sent.concurrentLimits).toHaveLength(3);
      expect(sent.concurrentLimits[2]!.limit).toBe(envDefaults().phoneConcurrentCalls);
    });

    it("a Telnyx failure is a 502 provider_rejected and saves nothing", async () => {
      const agent = await adminAgent();
      failNext.concurrent_limit = new ProviderError("Telnyx 403", "telnyx", false, "403");
      const r = await agent.put("/admin/api/settings").send({ ...envDefaults(), phoneConcurrentCalls: 7, phoneRetryMax: 5, version: 1 });
      expect(r.status).toBe(502);
      expect(r.body.error.code).toBe("provider_rejected");
      const saved = await row();
      expect(saved.version).toBe(1);
      expect(saved.values).toEqual({});
      expect(domainConfig.phoneConcurrentCalls).toBe(envDefaults().phoneConcurrentCalls);
      expect(domainConfig.phoneRetryMax).toBe(envDefaults().phoneRetryMax);
    });

    it("without the profile id the sync is skipped and the save succeeds", async () => {
      envRec.TELNYX_OUTBOUND_VOICE_PROFILE_ID = undefined;
      const agent = await adminAgent();
      const r = await agent.put("/admin/api/settings").send({ ...envDefaults(), phoneConcurrentCalls: 6, version: 1 });
      expect(r.status).toBe(200);
      expect(sent.concurrentLimits).toHaveLength(0);
    });
  });

  it("requires an admin session", async () => {
    expect((await request(app).get("/admin/api/settings")).status).toBe(401);
    expect((await request(app).put("/admin/api/settings").send({ ...envDefaults(), version: 1 })).status).toBe(401);
  });

  it("loadSettings applies valid overrides and drops invalid or unknown ones", async () => {
    await db.execute(sql`update admin_settings set values = ${JSON.stringify({ phoneRetryMax: 4, gestoreFieldChoiceMinutes: 999, agentTurnsPerDay: "x", bogus: 1 })}::jsonb, version = 3 where id = 1`);
    const s = await loadSettings();
    expect(s.version).toBe(3);
    expect(s.settings).toEqual({ ...envDefaults(), phoneRetryMax: 4 });
    expect(domainConfig.phoneRetryMax).toBe(4);
    expect(domainConfig.gestoreFieldChoiceMinutes).toBe(env.GESTORE_FIELD_CHOICE_MINUTES);
  });
});
