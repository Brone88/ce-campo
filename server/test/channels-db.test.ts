import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lastEmailCode, sent } from "./fakes/providers";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("channels with a real database", () => {
  const suffix = randomUUID().slice(0, 8);
  let M: Awaited<ReturnType<typeof load>>;

  async function load() {
    // Nessun provider reale: i client sono sostituiti dal trasporto fittizio dei test (test/setup/providers.ts).
    process.env.DATABASE_URL = url!;
    const client = await import("../src/db/client");
    const { runMigrations } = await import("../src/db/migrate");
    await runMigrations(client.db);
    return {
      ...client,
      linking: await import("../src/channels/linking"),
      otp: await import("../src/channels/verify/otp"),
      dispatcher: await import("../src/channels/dispatcher"),
      metering: await import("../src/metering"),
      ports: await import("../src/domain/ports"),
      push: await import("../src/http/push"),
    };
  }

  const newUser = async (role: "player" | "gestore" = "player", extra: Record<string, unknown> = {}) => {
    const [u] = await M.db.insert(M.schema.users).values({ name: `U ${suffix}`, email: `${randomUUID()}@test.invalid`, role, ...extra }).returning();
    return u!;
  };

  beforeAll(async () => {
    M = await load();
  });
  afterAll(async () => {
    await M.pool.end();
  });

  it("telegram: pending -> claimed -> completed requires PWA confirmation", async () => {
    const u = await newUser();
    const { url: link } = await M.linking.createTelegramLinkRequest(u.id);
    const token = link.split("start=")[1]!;
    const tgId = `tg-${randomUUID()}`;

    // il claim non crea il link
    expect(await M.linking.claimTelegramLink(token, tgId, "@x")).toEqual({ ok: true, userId: u.id });
    expect(await M.linking.findUserByTelegramId(tgId)).toBeNull();
    expect((await M.linking.getTelegramLinkRequest(u.id)).status).toBe("claimed");
    // il token e monouso
    expect((await M.linking.claimTelegramLink(token, tgId, "@x")).ok).toBe(false);

    expect(await M.linking.confirmTelegramLink(u.id)).toEqual({ ok: true });
    expect(await M.linking.findUserByTelegramId(tgId)).toBe(u.id);
    expect((await M.linking.confirmTelegramLink(u.id)).ok).toBe(true); // doppio clic
    expect((await M.linking.getTelegramLinkRequest(u.id)).status).toBe("completed");
    await expect(M.linking.createTelegramLinkRequest(u.id)).rejects.toThrow("already_linked");
  });

  it("telegram: expired and cancelled requests cannot be claimed; other owner conflicts", async () => {
    const u = await newUser();
    const { url: l1 } = await M.linking.createTelegramLinkRequest(u.id);
    const t1 = l1.split("start=")[1]!;
    await M.linking.cancelTelegramLink(u.id);
    expect((await M.linking.claimTelegramLink(t1, `x-${randomUUID()}`, "a")).ok).toBe(false);

    const { url: l2 } = await M.linking.createTelegramLinkRequest(u.id);
    const t2 = l2.split("start=")[1]!;
    await M.db.update(M.schema.channelLinkRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(M.schema.channelLinkRequests.userId, u.id));
    expect(await M.linking.claimTelegramLink(t2, `x-${randomUUID()}`, "a")).toEqual({ ok: false, reason: "expired_token" });

    // un id Telegram gia di un altro utente
    const a = await newUser();
    const b = await newUser();
    const tgId = `tg-${randomUUID()}`;
    const ta = (await M.linking.createTelegramLinkRequest(a.id)).url.split("start=")[1]!;
    await M.linking.claimTelegramLink(ta, tgId, "a");
    await M.linking.confirmTelegramLink(a.id);
    const tb = (await M.linking.createTelegramLinkRequest(b.id)).url.split("start=")[1]!;
    expect(await M.linking.claimTelegramLink(tb, tgId, "b")).toEqual({ ok: false, reason: "already_linked" });
  });

  it("whatsapp: code is hashed, single use, idempotent on retry, conflicts reported", async () => {
    const u = await newUser();
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    const { code } = await M.linking.createWhatsAppLinkRequest(u.id);
    const stored = await M.db.select().from(M.schema.channelLinkRequests).where(eq(M.schema.channelLinkRequests.userId, u.id));
    expect(JSON.stringify(stored)).not.toContain(code);

    expect(await M.linking.completeWhatsAppLink("DM-WA-AAAA-AAAA-AAAA-AAAA", phone)).toMatchObject({ ok: false });
    const r1 = await M.linking.completeWhatsAppLink(code, phone);
    expect(r1).toMatchObject({ ok: true, userId: u.id });
    expect(await M.linking.findUserByWhatsApp(phone)).toBe(u.id);
    expect(await M.linking.completeWhatsAppLink(code, phone)).toMatchObject({ ok: true, idempotent: true });
    expect((await M.linking.completeWhatsAppLink(code, `+39334${Math.floor(1000000 + Math.random() * 8999999)}`)).ok).toBe(false);

    // un secondo account non puo prendere lo stesso numero
    const other = await newUser();
    const c2 = (await M.linking.createWhatsAppLinkRequest(other.id)).code;
    expect(await M.linking.completeWhatsAppLink(c2, phone)).toEqual({ ok: false, reason: "already_linked" });
    // un nuovo codice invalida il precedente
    const c3 = (await M.linking.createWhatsAppLinkRequest(other.id)).code;
    expect((await M.linking.completeWhatsAppLink(c2, `+39335${Math.floor(1000000 + Math.random() * 8999999)}`)).ok).toBe(false);
    expect(c3).not.toBe(c2);
  });

  it("email OTP: persisted, 60s cooldown, wrong code counts attempts, success verifies", async () => {
    const u = await newUser();
    const email = u.email;
    const r = await M.otp.requestEmailOtp(u.id, email);
    expect(r).toMatchObject({ ok: true });
    expect(await M.otp.requestEmailOtp(u.id, email)).toMatchObject({ ok: false, reason: "cooldown" });
    const code = lastEmailCode(email)!;
    expect(await M.otp.verifyEmailOtp(u.id, email, code === "000000" ? "111111" : "000000")).toEqual({ ok: false, reason: "invalid_code" });
    expect(await M.otp.verifyEmailOtp(u.id, email, code)).toEqual({ ok: true });
    expect(await M.otp.verifyEmailOtp(u.id, email, code)).toMatchObject({ ok: false });
    const [row] = await M.db.select().from(M.schema.users).where(eq(M.schema.users.id, u.id));
    expect(row!.emailVerifiedAt).not.toBeNull();
  });

  it("recordUsage without OperationContext falls back to a conversation_free operation", async () => {
    const u = await newUser();
    const before = (await M.db.select().from(M.schema.operations).where(eq(M.schema.operations.userId, u.id))).length;
    await M.metering.recordUsage(
      { provider: "telegram", metric: "message_out", quantity: 1, unit: "message", providerRef: `t-${randomUUID()}`, zeroCostIfNoPrice: true },
      { userId: u.id, actorRole: "player", channel: "telegram" },
    );
    const ops = await M.db.select().from(M.schema.operations).where(eq(M.schema.operations.userId, u.id));
    expect(ops.length).toBe(before + 1);
    expect(ops[0]!.type).toBe("conversation_free");
    const events = await M.db.select().from(M.schema.usageEvents).where(eq(M.schema.usageEvents.operationId, ops[0]!.id));
    expect(events[0]).toMatchObject({ provider: "telegram", missing: false, costMicros: 0 });
  });

  it("dispatcher: gestore without channels is called (phone, D2 bis); the call goes out through the provider", async () => {
    const g = await newUser("gestore", { phoneE164: "+393331112222", phoneVerifiedAt: new Date() });
    const [s] = await M.db.insert(M.schema.structures).values({ name: `S ${suffix}`, managerUserId: g.id }).returning();
    const op = await M.metering.startOperation({ type: "booking_notice", structureId: s!.id, userId: g.id });
    const [row] = await M.db
      .insert(M.schema.notificationsOutbox)
      .values({
        kind: "booking.notice",
        userId: g.id,
        structureId: s!.id,
        payload: { operationId: op.operationId, code: "CC-1", fieldName: "Campo 1", startAt: new Date().toISOString() },
      })
      .returning();
    await M.dispatcher.processRow({ ...row!, attempts: 1 });
    const [after] = await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, row!.id));
    expect(after!.status).toBe("sent");
    expect(sent.calls).toContainEqual(expect.objectContaining({ to: "+393331112222", clientState: { outboxId: row!.id, kind: "booking.notice" } }));
  });

  it("dispatcher: a player notification queued without operationId is attributed to its search, push included", async () => {
    const p = await newUser("player");
    const searchId = randomUUID();
    const op = await M.metering.startOperation({ type: "search", userId: p.id, searchId });
    await M.db.insert(M.schema.pushSubscriptions).values({ userId: p.id, endpoint: `https://push.test.invalid/${randomUUID()}`, p256dh: "k", auth: "a" });
    const sent: string[] = [];
    M.push.setWebPushTransport(async (_sub, body) => void sent.push(body));
    M.push.setupWebPush();
    try {
      const [row] = await M.db
        .insert(M.schema.notificationsOutbox)
        .values({
          kind: "player.option_available",
          userId: p.id,
          payload: { operationId: null, searchId, structureName: "Sporting Club", fieldName: "Campo 1", startAt: new Date().toISOString(), endAt: new Date().toISOString() },
        })
        .returning();
      await M.dispatcher.processRow({ ...row!, attempts: 1 });
    } finally {
      M.push.teardownWebPush();
      M.push.setWebPushTransport(null);
    }
    expect(sent).toHaveLength(1);
    const events = await M.db.select().from(M.schema.usageEvents).where(eq(M.schema.usageEvents.operationId, op.operationId));
    expect(events.map((e) => e.provider)).toContain("push");
    const free = await M.db.select().from(M.schema.operations).where(eq(M.schema.operations.userId, p.id));
    expect(free.filter((o) => o.type === "conversation_free")).toHaveLength(0);
  });

  it("dispatcher: forced phone channel for a check without any phone fails without retry", async () => {
    const g = await newUser("gestore");
    const [row] = await M.db
      .insert(M.schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: g.id, channel: "phone", payload: { checkId: randomUUID() } })
      .returning();
    await M.dispatcher.processRow({ ...row!, attempts: 1 });
    const [after] = await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, row!.id));
    expect(after!.status).toBe("failed");
    expect(after!.lastError).toContain("no phone");
  });
});
