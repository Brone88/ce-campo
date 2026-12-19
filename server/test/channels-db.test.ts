import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantStartFailures, failNext, lastEmailCode, sent } from "./fakes/providers";
import { ProviderError } from "../src/metering/providers/errors";
import { domainCommands } from "../src/domain/commands";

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
      env: (await import("../src/config/env")).env,
      linking: await import("../src/channels/linking"),
      otp: await import("../src/channels/verify/otp"),
      dispatcher: await import("../src/channels/dispatcher"),
      channels: await import("../src/domain/channels"),
      voice: await import("../src/channels/voice-context"),
      webhook: await import("../src/routes/webhooks/telnyx-voice"),
      ...(await import("../src/domain")),
      domainConfig: (await import("../src/domain/config")).domainConfig,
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
    expect(await M.otp.verifyEmailOtp(u.id, email, code)).toEqual({ ok: true, changed: false, previous: email, unlinked: false });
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
    const phone = "+39333" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0"); // unique: dialing marks the number as on a call
    const g = await newUser("gestore", { phoneE164: phone, phoneVerifiedAt: new Date() });
    const [s] = await M.db.insert(M.schema.structures).values({ name: `S ${suffix}`, managerUserId: g.id }).returning();
    const op = await M.metering.startOperation({ type: "booking_notice", structureId: s!.id, userId: g.id });
    const [row] = await M.db
      .insert(M.schema.notificationsOutbox)
      .values({
        kind: "booking.notice",
        userId: g.id,
        structureId: s!.id,
        createdAt: new Date(Date.now() - 10 * 60_000),
        payload: { operationId: op.operationId, code: "CC-1", fieldName: "Campo 1", startAt: new Date().toISOString() },
      })
      .returning();
    await M.dispatcher.processRow({ ...row!, attempts: 1 });
    const [after] = await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, row!.id));
    expect(after!.status).toBe("sent");
    expect(sent.calls).toContainEqual(expect.objectContaining({ to: phone, clientState: { outboxId: row!.id, kind: "booking.notice" } }));
  });

  it("dispatcher: a player notification queued without operationId is attributed to its search, push included", async () => {
    const p = await newUser("player");
    const searchId = randomUUID();
    const op = await M.metering.startOperation({ type: "search", userId: p.id, searchId });
    await M.db.insert(M.schema.pushSubscriptions).values({ userId: p.id, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "k", auth: "a" });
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
    expect(after!.lastError).toBe("no phone number for recipient"); // real recordCallOutcome(failed) keeps the full reason
  });

  describe("canale di partenza della ricerca (D66)", () => {
    const setup = async (opChannel: "telegram" | "pwa", opts: { telegramActive?: boolean } = {}) => {
      const p = await newUser("player");
      await M.db.insert(M.schema.channelLinks).values([
        { userId: p.id, provider: "whatsapp", chatId: `+39333${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, isPrimary: true },
        { userId: p.id, provider: "telegram", chatId: `tg-${randomUUID()}`, ...(opts.telegramActive === false ? { status: "revoked" as const } : {}) },
      ]);
      const [sr] = await M.db
        .insert(M.schema.searches)
        .values({ userId: p.id, snapshot: {}, mode: "auto", startAt: new Date(Date.now() + 86400_000), endAt: new Date(Date.now() + 90000_000) })
        .returning();
      await M.metering.startOperation({ type: "search", userId: p.id, searchId: sr!.id, channel: opChannel });
      return { p, searchId: sr!.id };
    };
    const slot = { structureName: "Sporting", fieldName: "Campo 2", startAt: new Date().toISOString(), endAt: new Date().toISOString() };
    const enqueue = async (kind: "player.booked" | "player.conflict" | "player.trial_ended", userId: string, payload: Record<string, unknown>, bookingId?: string) => {
      const [row] = await M.db.insert(M.schema.notificationsOutbox).values({ kind, userId, bookingId, payload }).returning();
      await M.dispatcher.processRow({ ...row!, attempts: 1 });
    };
    const bookingOf = async (searchId: string) => {
      const [st] = await M.db.insert(M.schema.structures).values({ name: `S ${suffix} ${randomUUID().slice(0, 6)}` }).returning();
      const [f] = await M.db.insert(M.schema.fields).values({ structureId: st!.id, name: "Campo T", footballType: 5, environment: "outdoor", price90Cents: 8000 }).returning();
      const [b] = await M.db
        .insert(M.schema.bookings)
        .values({ code: `CC-${randomUUID().slice(0, 8)}`, structureId: st!.id, fieldId: f!.id, searchId, startAt: new Date(Date.now() + 86400_000), endAt: new Date(Date.now() + 90000_000), priceCents: 8000 })
        .returning();
      return b!.id;
    };

    it("player.booked con searchId: parte su Telegram (dove e' nata la ricerca), non su WhatsApp primario", async () => {
      const { p, searchId } = await setup("telegram");
      await enqueue("player.booked", p.id, { searchId, code: "CC-1", ...slot });
      expect(sent.telegram).toHaveLength(1);
      expect(sent.whatsapp).toHaveLength(0);
      expect(sent.whatsappTemplates).toHaveLength(0);
    });

    it("player.conflict con il solo bookingId: la ricerca della prenotazione decide il canale -> Telegram", async () => {
      const { p, searchId } = await setup("telegram");
      const bookingId = await bookingOf(searchId);
      await enqueue("player.conflict", p.id, { bookingId, code: "CC-1", reason: "closure", ...slot }, bookingId);
      expect(sent.telegram).toHaveLength(1);
      expect(sent.whatsapp).toHaveLength(0);
      expect(sent.whatsappTemplates).toHaveLength(0);
    });

    it("prenotazione sostitutiva senza searchId: la ricerca arriva dalla sua operazione booking_commit -> Telegram", async () => {
      const { p, searchId } = await setup("telegram");
      const bookingId = await bookingOf(searchId);
      await M.db.update(M.schema.bookings).set({ searchId: null }).where(eq(M.schema.bookings.id, bookingId));
      await M.metering.startOperation({ type: "booking_commit", userId: p.id, searchId, bookingId, channel: "telegram" });
      await enqueue("player.booked", p.id, { bookingId, code: "CC-2", ...slot }, bookingId);
      expect(sent.telegram).toHaveLength(1);
      expect(sent.whatsapp.length + sent.whatsappTemplates.length).toBe(0);
    });

    it("resolveSearchNoticeChannel: Telegram per la ricerca nata li', il principale per una nata nella PWA", async () => {
      const t = await setup("telegram");
      expect((await M.channels.resolveSearchNoticeChannel({ userId: t.p.id, searchId: t.searchId })).channel).toBe("telegram");
      const w = await setup("pwa");
      expect((await M.channels.resolveSearchNoticeChannel({ userId: w.p.id, searchId: w.searchId })).channel).toBe("whatsapp");
    });

    it("link Telegram revocato: l'avviso torna sul canale principale (WhatsApp)", async () => {
      const { p, searchId } = await setup("telegram", { telegramActive: false });
      await enqueue("player.booked", p.id, { searchId, code: "CC-1", ...slot });
      expect(sent.telegram).toHaveLength(0);
      expect(sent.whatsapp.length + sent.whatsappTemplates.length).toBe(1);
    });

    it("ricerca partita dalla PWA, e avviso di piano: restano sul principale (WhatsApp)", async () => {
      const { p, searchId } = await setup("pwa");
      await enqueue("player.booked", p.id, { searchId, code: "CC-1", ...slot });
      expect(sent.telegram).toHaveLength(0);
      expect(sent.whatsapp.length + sent.whatsappTemplates.length).toBe(1);
      const t = await setup("telegram");
      await enqueue("player.trial_ended", t.p.id, { searchId: t.searchId });
      expect(sent.telegram).toHaveLength(0);
      expect(sent.whatsapp.length + sent.whatsappTemplates.length).toBe(2);
    });
  });

  describe("fallback su rifiuto definitivo del provider (Trello #41)", () => {
    const REJECT = "Telnyx /messages/whatsapp 400: 10015 - Bad Request - Message failed to send: session window closed";
    const rejectWa = () => {
      failNext.whatsapp = new ProviderError(REJECT, "telnyx", false, "10015");
    };
    const setup = async (kind: "check.request" | "booking.notice" | "gestore.booking_cancelled" | "gestore.move_request" | "gestore.move_result", opts: { telegram?: boolean; email?: boolean } = {}) => {
      const g = await newUser("gestore", opts.email ? { emailVerifiedAt: new Date() } : {});
      const [s] = await M.db.insert(M.schema.structures).values({ name: `S ${suffix} ${randomUUID().slice(0, 6)}`, managerUserId: g.id }).returning();
      const links: (typeof M.schema.channelLinks.$inferInsert)[] = [
        { userId: g.id, provider: "whatsapp", chatId: `+39333${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, isPrimary: true },
      ];
      if (opts.telegram) links.push({ userId: g.id, provider: "telegram", chatId: `tg-${randomUUID()}` });
      if (opts.email) links.push({ userId: g.id, provider: "email", externalUserId: `e-${randomUUID()}` });
      await M.db.insert(M.schema.channelLinks).values(links);
      const op = await M.metering.startOperation({ type: kind === "check.request" ? "availability_check" : "booking_notice", structureId: s!.id, userId: g.id });
      const [row] = await M.db
        .insert(M.schema.notificationsOutbox)
        .values({
          kind,
          userId: g.id,
          structureId: s!.id,
          payload: { operationId: op.operationId, checkId: randomUUID(), code: "CC-1", fieldName: "Campo 1", startAt: new Date().toISOString(), endAt: new Date().toISOString(), ...(kind === "gestore.booking_cancelled" || kind === "gestore.move_result" ? { playerName: "Luca Rossi" } : {}), ...(kind === "gestore.move_result" ? { outcome: "declined" } : {}), ...(kind === "gestore.move_request" ? { requestId: randomUUID(), counterpartName: "Luca Rossi", toStartAt: new Date(Date.now() + 7200_000).toISOString(), toEndAt: new Date(Date.now() + 12600_000).toISOString() } : {}) },
        })
        .returning();
      return { g, row: { ...row!, attempts: 1 }, op };
    };
    const reload = async (id: string) => (await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, id)))[0]!;
    const audits = (id: string) => M.db.select().from(M.schema.eventsAudit).where(eq(M.schema.eventsAudit.entityId, id));

    it("check.request: WhatsApp rejected -> one Telegram message, row sent, audit written", async () => {
      const { row, op } = await setup("check.request", { telegram: true });
      rejectWa();
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("sent");
      expect(after.providerRef).toMatch(/:\d+$/);
      expect(after.lastError).toContain("fallback whatsapp->telegram");
      expect(after.lastError).toContain(REJECT);
      expect(sent.telegram).toHaveLength(1);
      expect(sent.whatsapp).toHaveLength(0);
      const a = await audits(row.id);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ type: "notification.channel_fallback", entityType: "outbox", operationId: op.operationId });
      expect(a[0]!.payload).toMatchObject({ kind: "check.request", from: "whatsapp", to: "telegram", ok: true, reason: REJECT });
    });

    it("WhatsApp rejected and no other channel -> failed with the full reason, nothing else sent", async () => {
      const { row } = await setup("check.request");
      rejectWa();
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("failed");
      expect(after.lastError).toContain(REJECT);
      expect(sent.telegram).toHaveLength(0);
      expect(sent.emails).toHaveLength(0);
      expect(await audits(row.id)).toHaveLength(0);
    });

    it("WhatsApp rejected and Telegram fails too -> Email is used", async () => {
      const { g, row } = await setup("check.request", { telegram: true, email: true });
      rejectWa();
      failNext.telegram = new ProviderError("Telegram 403: bot blocked", "telegram", false, "403");
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("sent");
      expect(after.providerRef).toMatch(/^fake_mail_/);
      expect(after.lastError).toContain("fallback whatsapp->email");
      expect(sent.emails).toHaveLength(1);
      expect(sent.emails[0]!.to).toBe(g.email);
      const a = await audits(row.id);
      const summary = a.map((x) => `${(x.payload as { to: string }).to}:${(x.payload as { ok: boolean }).ok}`).sort();
      expect(summary).toEqual(["email:true", "telegram:false"]);
    });

    it("all alternates fail -> failed with the original reason, call outcome recorded for booking.notice", async () => {
      const { row } = await setup("booking.notice", { telegram: true });
      rejectWa();
      failNext.telegram = new ProviderError("Telegram 403: bot blocked", "telegram", false, "403");
      // recordCallOutcome reale: deve conservare il motivo completo, non scrivere "provider_failure".
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("failed");
      expect(after.lastError).toContain(REJECT);
      expect(after.lastError).toContain("fallback failed: telegram");
      const failedAudit = (await M.db.select().from(M.schema.eventsAudit).where(eq(M.schema.eventsAudit.type, "booking.notice.failed")))
        .find((a) => (a.payload as { reason?: string }).reason?.includes(REJECT));
      expect(failedAudit?.payload).toMatchObject({ channel: "whatsapp" });
    });

    it("production row shape (structureId only): the fallback stays on the gestore who was resolved", async () => {
      const { row } = await setup("check.request", { telegram: true });
      await M.db.update(M.schema.notificationsOutbox).set({ userId: null }).where(eq(M.schema.notificationsOutbox.id, row.id));
      const other = await newUser("gestore");
      await M.db.insert(M.schema.structureMembers).values({ structureId: row.structureId!, userId: other.id });
      const tgOther = `tg-${randomUUID()}`;
      await M.db.insert(M.schema.channelLinks).values({ userId: other.id, provider: "telegram", chatId: tgOther, isPrimary: true });
      rejectWa();
      await M.dispatcher.processRow({ ...row, userId: null });
      const after = await reload(row.id);
      expect(after.status).toBe("sent");
      expect(sent.telegram).toHaveLength(1);
      expect(sent.telegram[0]!.chatId).not.toBe(tgOther);
      expect(after.lastError).toContain("fallback whatsapp->telegram");
    });

    it("retryable WhatsApp error at the attempt cap -> failed, no fallback (the message may have been delivered)", async () => {
      const { row } = await setup("check.request", { telegram: true });
      failNext.whatsapp = new ProviderError("Telnyx /messages/whatsapp network error: timeout", "telnyx", true);
      await M.dispatcher.processRow({ ...row, attempts: M.dispatcher.OUTBOX_MAX_ATTEMPTS });
      const after = await reload(row.id);
      expect(after.status).toBe("failed");
      expect(sent.telegram).toHaveLength(0);
      expect(await audits(row.id)).toHaveLength(0);
    });

    it("booking.notice: WhatsApp rejected -> Telegram, recordCallOutcome not called", async () => {
      const { row } = await setup("booking.notice", { telegram: true });
      rejectWa();
      const spy = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
      try {
        await M.dispatcher.processRow(row);
        const after = await reload(row.id);
        expect(after.status).toBe("sent");
        expect(sent.telegram).toHaveLength(1);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    describe("gestore.booking_cancelled (Trello #79 S3)", () => {
      afterEach(() => {
        M.env.TELNYX_WA_TEMPLATE_BOOKING_CANCELLED = undefined;
      });

      it("con template configurato: parte annullamento_prenotazione con 4 parametri e nessun bottone", async () => {
        M.env.TELNYX_WA_TEMPLATE_BOOKING_CANCELLED = "annullamento_prenotazione";
        const { row } = await setup("gestore.booking_cancelled");
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(1);
        const t = sent.whatsappTemplates[0]!;
        expect(t.name).toBe("annullamento_prenotazione");
        expect(t.params).toHaveLength(4);
        expect(t.params[0]).toBe("#CC-1");
        expect(t.params[3]).toBe("Luca Rossi");
        expect(t.payloads).toEqual([]);
      });

      it("template non configurato: messaggio di sessione senza bottoni", async () => {
        const { row } = await setup("gestore.booking_cancelled");
        await M.dispatcher.processRow(row);
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
        expect(sent.whatsapp[0]!.text).toMatch(/^Prenotazione annullata dal giocatore #CC-1/);
      });

      it("template rifiutato da Meta: una volta il messaggio di sessione, senza passare dagli altri canali", async () => {
        M.env.TELNYX_WA_TEMPLATE_BOOKING_CANCELLED = "annullamento_prenotazione";
        const { row } = await setup("gestore.booking_cancelled", { telegram: true });
        rejectWa();
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
        expect(sent.whatsapp[0]!.text).toContain("Giocatore: Luca Rossi");
        expect(sent.telegram).toHaveLength(0);
      });

      it("anche il messaggio di sessione rifiutato: cascata WhatsApp -> Telegram, recordCallOutcome non chiamato", async () => {
        const { row } = await setup("gestore.booking_cancelled", { telegram: true });
        rejectWa();
        const spy = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
        try {
          await M.dispatcher.processRow(row);
          const after = await reload(row.id);
          expect(after.status).toBe("sent");
          expect(after.lastError).toContain("fallback whatsapp->telegram");
          expect(sent.telegram).toHaveLength(1);
          expect(spy).not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      });
    });

    describe("gestore.move_result (Trello #79/#80 S7)", () => {
      afterEach(() => {
        M.env.TELNYX_WA_TEMPLATE_MOVE_RESULT = undefined;
      });

      it("con template configurato: parte esito_spostamento con 4 parametri e nessun bottone", async () => {
        M.env.TELNYX_WA_TEMPLATE_MOVE_RESULT = "esito_spostamento";
        const { row } = await setup("gestore.move_result");
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        const t = sent.whatsappTemplates[0]!;
        expect(t.name).toBe("esito_spostamento");
        expect(t.params).toHaveLength(4);
        expect(t.params[1]).toBe("rifiutata");
        expect(t.payloads).toEqual([]);
      });

      it("template rifiutato da Meta: una volta il messaggio di sessione; anche quello rifiutato: cascata WhatsApp -> Telegram, mai il telefono", async () => {
        M.env.TELNYX_WA_TEMPLATE_MOVE_RESULT = "esito_spostamento";
        const a = await setup("gestore.move_result", { telegram: true });
        rejectWa();
        await M.dispatcher.processRow(a.row);
        expect((await reload(a.row.id)).status).toBe("sent");
        expect(sent.whatsapp).toHaveLength(1);
        expect(sent.whatsapp[0]!.text).toMatch(/^Il giocatore non ha accettato lo spostamento #CC-1/);
        expect(sent.telegram).toHaveLength(0);

        M.env.TELNYX_WA_TEMPLATE_MOVE_RESULT = undefined;
        const b = await setup("gestore.move_result", { telegram: true });
        rejectWa();
        const spy = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
        try {
          await M.dispatcher.processRow(b.row);
          const after = await reload(b.row.id);
          expect(after.status).toBe("sent");
          expect(after.lastError).toContain("fallback whatsapp->telegram");
          expect(sent.telegram).toHaveLength(1);
          expect(spy).not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      });
    });

    describe("player.move_request (Trello #79/#80 S7)", () => {
      afterEach(() => {
        M.env.TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER = undefined;
      });

      it("al giocatore su WhatsApp: richiesta_spostamento_giocatore_nota con 6 parametri («Richiesta da» la struttura); template rifiutato -> messaggio di sessione", async () => {
        const mk = async () => {
          const p = await newUser("player");
          await M.db.insert(M.schema.channelLinks).values({ userId: p.id, provider: "whatsapp", chatId: `+39320${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, isPrimary: true });
          const [row] = await M.db
            .insert(M.schema.notificationsOutbox)
            .values({
              kind: "player.move_request",
              userId: p.id,
              payload: { requestId: randomUUID(), code: "CC-1", structureName: "Sporting", counterpartName: "Sporting", fieldName: "Campo 1", toFieldName: "Arena", startAt: new Date().toISOString(), endAt: new Date().toISOString(), toStartAt: new Date(Date.now() + 7200_000).toISOString(), toEndAt: new Date(Date.now() + 12600_000).toISOString(), fromPriceCents: 8000, toPriceCents: 9500 },
            })
            .returning();
          return { ...row!, attempts: 1 };
        };
        M.env.TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER = "richiesta_spostamento_giocatore_nota";
        const a = await mk();
        await M.dispatcher.processRow(a);
        expect((await reload(a.id)).status).toBe("sent");
        const t = sent.whatsappTemplates.at(-1)!;
        expect(t.name).toBe("richiesta_spostamento_giocatore_nota");
        expect(t.params).toHaveLength(6);
        expect(t.params[1]).toBe("Sporting");
        expect(t.params[4]).toMatch(/ · Arena · prezzo € 95$/);
        expect(t.payloads).toEqual([]);
        // template rifiutato: l'unico canale e' la sessione WhatsApp, con la riga del prezzo
        const b = await mk();
        rejectWa();
        await M.dispatcher.processRow(b);
        expect((await reload(b.id)).status).toBe("sent");
        expect(sent.whatsapp.at(-1)!.text).toContain("Il prezzo diventa € 95.");
        expect(sent.whatsapp.at(-1)!.text).toContain("Sporting chiede di spostare la tua partita");
      });
    });

    describe("gestore.move_request (Trello #79/#80 S6a)", () => {
      afterEach(() => {
        M.env.TELNYX_WA_TEMPLATE_MOVE_REQUEST = undefined;
      });

      it("con template configurato: parte richiesta_spostamento con 5 parametri e nessun bottone", async () => {
        M.env.TELNYX_WA_TEMPLATE_MOVE_REQUEST = "richiesta_spostamento";
        const { row } = await setup("gestore.move_request");
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        expect(sent.whatsapp).toHaveLength(0);
        const t = sent.whatsappTemplates[0]!;
        expect(t.name).toBe("richiesta_spostamento");
        expect(t.params).toHaveLength(6);
        expect(t.params[0]).toBe("#CC-1");
        expect(t.params[1]).toBe("Luca Rossi");
        expect(t.params.every((x) => x.length > 0)).toBe(true);
        expect(t.payloads).toEqual([]);
      });

      it("template non configurato: messaggio di sessione con il testo del piano, senza bottoni", async () => {
        const { row } = await setup("gestore.move_request");
        await M.dispatcher.processRow(row);
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
        const text = sent.whatsapp[0]!.text;
        expect(text).toMatch(/^Richiesta di spostamento #CC-1/);
        expect(text).toContain("Da: Luca Rossi");
        expect(text).toContain("Orario attuale:");
        expect(text).toContain("Nuovo orario proposto:");
        expect(text).toContain("Rispondimi sì o no. Finché non rispondi la prenotazione resta com'è.");
      });

      it("template rifiutato da Meta: una volta il messaggio di sessione, senza passare dagli altri canali", async () => {
        M.env.TELNYX_WA_TEMPLATE_MOVE_REQUEST = "richiesta_spostamento";
        const { row } = await setup("gestore.move_request", { telegram: true });
        rejectWa();
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
        expect(sent.telegram).toHaveLength(0);
      });

      it("anche il messaggio di sessione rifiutato: cascata WhatsApp -> Telegram, mai il telefono", async () => {
        const { row } = await setup("gestore.move_request", { telegram: true });
        rejectWa();
        const spy = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
        try {
          await M.dispatcher.processRow(row);
          const after = await reload(row.id);
          expect(after.status).toBe("sent");
          expect(after.lastError).toContain("fallback whatsapp->telegram");
          expect(sent.telegram).toHaveLength(1);
          expect(spy).not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      });
    });

    describe("finestra WhatsApp di 24h (D36)", () => {
      afterEach(() => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = undefined;
      });
      const HOUR = 3600_000;
      const waLink = async (userId: string) => (await M.db.select().from(M.schema.channelLinks).where(and(eq(M.schema.channelLinks.userId, userId), eq(M.schema.channelLinks.provider, "whatsapp"))))[0]!;
      const inboundAgo = async (userId: string, ms: number | null) => {
        await M.db.update(M.schema.channelLinks).set({ lastInboundAt: ms === null ? null : new Date(Date.now() - ms) }).where(eq(M.schema.channelLinks.id, (await waLink(userId)).id));
      };

      it("dentro la finestra: messaggio libero con i bottoni (D30), niente template", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        const { g, row } = await setup("check.request");
        await inboundAgo(g.id, HOUR);
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
        expect(sent.whatsapp[0]!.buttons?.length).toBeGreaterThan(0);
      });

      it("fuori dalla finestra (25 ore): template", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        const { g, row } = await setup("check.request");
        await inboundAgo(g.id, 25 * HOUR);
        await M.dispatcher.processRow(row);
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(1);
      });

      it("dentro il margine (23h50m fa, margine 15 minuti): template", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        const { g, row } = await setup("check.request");
        await inboundAgo(g.id, 23 * HOUR + 50 * 60_000);
        await M.dispatcher.processRow(row);
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(1);
      });

      it("ultimo messaggio mai ricevuto (null): template", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        const { g, row } = await setup("check.request");
        await inboundAgo(g.id, null);
        await M.dispatcher.processRow(row);
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(1);
      });

      it("messaggio libero rifiutato dentro la finestra: il template parte una volta sola", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        const { g, row } = await setup("check.request");
        await inboundAgo(g.id, HOUR);
        rejectWa();
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(1);
      });

      it("messaggio libero rifiutato e nessun template configurato: l'errore sale (fallback agli altri canali)", async () => {
        const { g, row } = await setup("check.request", { telegram: true });
        await inboundAgo(g.id, HOUR);
        rejectWa();
        await M.dispatcher.processRow(row);
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.telegram).toHaveLength(1);
      });

      it("finestra aperta, libero e template entrambi rifiutati: ripiego su Telegram", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        const { g, row } = await setup("check.request", { telegram: true });
        await inboundAgo(g.id, HOUR);
        const telnyx = await import("../src/metering/providers/telnyx");
        const err = () => new ProviderError(REJECT, "telnyx", false, "10015");
        const a = vi.spyOn(telnyx, "sendWhatsAppButtons").mockRejectedValue(err());
        const b = vi.spyOn(telnyx, "sendWhatsAppTemplate").mockRejectedValue(err());
        try {
          await M.dispatcher.processRow(row);
        } finally {
          a.mockRestore();
          b.mockRestore();
        }
        const after = await reload(row.id);
        expect(after.status).toBe("sent");
        expect(after.lastError).toContain("fallback whatsapp->telegram");
        expect(sent.telegram).toHaveLength(1);
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(0);
      });

      it("errore ritentabile dentro la finestra: nessun template, la riga resta da ritentare", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        const { g, row } = await setup("check.request");
        await inboundAgo(g.id, HOUR);
        failNext.whatsapp = new ProviderError("Telnyx /messages/whatsapp network error: timeout", "telnyx", true);
        await M.dispatcher.processRow(row);
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect((await reload(row.id)).status).toBe("pending");
      });

      it("waWindowOpen: aperta, chiusa, nel margine, senza data, link revocato, numero sconosciuto", async () => {
        const { waWindowOpen, touchWaInbound } = await import("../src/channels/wa-window");
        const u = await newUser("gestore");
        const phone = `+39333${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
        const [l] = await M.db.insert(M.schema.channelLinks).values({ userId: u.id, provider: "whatsapp", externalUserId: phone, chatId: phone }).returning();
        const now = new Date();
        expect(await waWindowOpen(M.db, phone, now)).toBe(false);
        await touchWaInbound(M.db, phone, new Date(now.getTime() - HOUR));
        expect(await waWindowOpen(M.db, phone, now)).toBe(true);
        // la finestra non arretra
        await touchWaInbound(M.db, phone, new Date(now.getTime() - 10 * HOUR));
        expect((await waLink(u.id)).lastInboundAt!.getTime()).toBe(now.getTime() - HOUR);
        expect(await waWindowOpen(M.db, phone, new Date(now.getTime() + 22 * HOUR))).toBe(true);
        expect(await waWindowOpen(M.db, phone, new Date(now.getTime() + 22 * HOUR + 50 * 60_000))).toBe(false); // 23h50m dopo l'ultimo messaggio
        expect(await waWindowOpen(M.db, phone, new Date(now.getTime() + 24 * HOUR))).toBe(false);
        expect(await waWindowOpen(M.db, `${phone}9`, now)).toBe(false);
        await M.db.update(M.schema.channelLinks).set({ status: "revoked" }).where(eq(M.schema.channelLinks.id, l!.id));
        expect(await waWindowOpen(M.db, phone, now)).toBe(false);
      });
    });

    describe("template WhatsApp (Trello #46)", () => {
      const setEnv = (check?: string, notice?: string) => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = check;
        M.env.TELNYX_WA_TEMPLATE_NOTICE = notice;
      };
      afterEach(() => setEnv(undefined, undefined));

      it("check.request con template configurato: parte il template, nessun messaggio di sessione", async () => {
        setEnv("richiesta_disponibilita", "prenotazione_effettuata");
        const { row } = await setup("check.request");
        await M.dispatcher.processRow(row);
        expect((await reload(row.id)).status).toBe("sent");
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(1);
        const t = sent.whatsappTemplates[0]!;
        const checkId = (row.payload as { checkId: string }).checkId;
        expect(t.name).toBe("richiesta_disponibilita");
        expect(t.language).toBe("it");
        expect(t.params).toHaveLength(3);
        expect(t.params.every((x) => x.length > 0)).toBe(true);
        expect(t.payloads).toEqual([`chk:${checkId}:y`, `chk:${checkId}:n`]);
      });

      it("TELNYX_WA_TEMPLATE_BUTTON_KEYS: i payload dei bottoni partono solo per le chiavi elencate", async () => {
        setEnv("richiesta_disponibilita", "prenotazione_effettuata");
        const prev = M.env.TELNYX_WA_TEMPLATE_BUTTON_KEYS;
        try {
          M.env.TELNYX_WA_TEMPLATE_BUTTON_KEYS = "notice, option";
          const { row } = await setup("check.request");
          await M.dispatcher.processRow(row);
          // la verifica parte sempre con i suoi bottoni, qualunque sia l'elenco
          expect(sent.whatsappTemplates[0]!.payloads).toHaveLength(2);
          const n = await setup("booking.notice");
          await M.dispatcher.processRow(n.row);
          expect(sent.whatsappTemplates[1]!.payloads).toHaveLength(1);
          M.env.TELNYX_WA_TEMPLATE_BUTTON_KEYS = ""; // vuoto = nessuna chiave
          const n2 = await setup("booking.notice");
          await M.dispatcher.processRow(n2.row);
          expect(sent.whatsappTemplates[2]!.payloads ?? []).toEqual([]);
        } finally {
          M.env.TELNYX_WA_TEMPLATE_BUTTON_KEYS = prev;
        }
      });

      it("booking.notice con template configurato: parte il template del notice", async () => {
        setEnv("richiesta_disponibilita", "prenotazione_effettuata");
        const { row } = await setup("booking.notice");
        await M.dispatcher.processRow(row);
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates.map((t) => t.name)).toEqual(["prenotazione_effettuata"]);
        expect(sent.whatsappTemplates[0]!.params).toHaveLength(5);
        expect(sent.whatsappTemplates[0]!.params[3]).toBe("—");
      });

      it("booking.notice a un gestore su Telegram: nessuna tastiera inline", async () => {
        const { g, row } = await setup("booking.notice", { telegram: true });
        await M.db.delete(M.schema.channelLinks).where(and(eq(M.schema.channelLinks.userId, g.id), eq(M.schema.channelLinks.provider, "whatsapp")));
        await M.db.update(M.schema.channelLinks).set({ isPrimary: true }).where(eq(M.schema.channelLinks.userId, g.id));
        await M.dispatcher.processRow(row);
        expect(sent.telegram).toHaveLength(1);
        expect(sent.telegram[0]!.text).toContain("Se devi segnalare una variazione scrivimelo.");
        expect(sent.telegram[0]!.keyboard).toBeUndefined();
      });

      it("template non configurato: messaggio di sessione come prima", async () => {
        const { row } = await setup("check.request");
        await M.dispatcher.processRow(row);
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
        expect(sent.whatsapp[0]!.text).toMatch(/^Nuova richiesta di prenotazione/);
      });

      it("template rifiutato da Meta: il ripiego su Telegram parte comunque", async () => {
        setEnv("richiesta_disponibilita", "prenotazione_effettuata");
        const { row } = await setup("check.request", { telegram: true });
        // rifiuto definitivo anche del secondo tentativo senza bottoni
        const spy = vi.spyOn(await import("../src/metering/providers/telnyx"), "sendWhatsAppTemplate").mockRejectedValue(new ProviderError(REJECT, "telnyx", false, "10015"));
        try {
          await M.dispatcher.processRow(row);
        } finally {
          spy.mockRestore();
        }
        const after = await reload(row.id);
        expect(after.status).toBe("sent");
        expect(after.lastError).toContain("fallback whatsapp->telegram");
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.telegram).toHaveLength(1);
      });
    });

    describe("template WhatsApp del giocatore", () => {
      type Kind = "player.booked" | "player.option_available" | "player.conflict" | "player.search_exhausted" | "player.booking_note" | "player.move_result";
      const ENV = {
        "player.booked": "TELNYX_WA_TEMPLATE_BOOKED",
        "player.option_available": "TELNYX_WA_TEMPLATE_OPTION",
        "player.conflict": "TELNYX_WA_TEMPLATE_CONFLICT",
        "player.search_exhausted": "TELNYX_WA_TEMPLATE_EXHAUSTED",
        "player.booking_note": "TELNYX_WA_TEMPLATE_BOOKING_NOTE",
        "player.move_result": "TELNYX_WA_TEMPLATE_MOVE_RESULT",
      } as const;
      const NAME = {
        "player.booked": "prenotazione_confermata",
        "player.option_available": "campo_disponibile",
        "player.conflict": "problema_prenotazione",
        "player.search_exhausted": "nessuna_disponibilita",
        "player.booking_note": "comunicazione_prenotazione",
        "player.move_result": "esito_spostamento",
      } as const;
      const clear = () => {
        for (const k of Object.values(ENV)) M.env[k] = undefined;
        M.env.TELNYX_WA_TEMPLATE_CHECK = undefined;
        M.env.TELNYX_WA_TEMPLATE_NOTICE = undefined;
        M.env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED = undefined;
      };
      afterEach(clear);
      const ids = { optionId: randomUUID(), bookingId: randomUUID(), searchId: randomUUID() };
      const slotFields = { structureName: "Sporting", fieldName: "Campo 2", startAt: new Date().toISOString(), endAt: new Date().toISOString() };
      const payloadOf: Record<Kind, Record<string, unknown>> = {
        "player.booked": { code: "CC-1", ...slotFields },
        "player.option_available": { ...ids, ...slotFields },
        "player.conflict": { ...ids, code: "CC-1", reason: "closure", ...slotFields },
        "player.search_exhausted": { searchId: ids.searchId, startAt: slotFields.startAt },
        "player.booking_note": { ...ids, code: "CC-1", text: "Le docce oggi non funzionano", ...slotFields },
        "player.move_result": { ...ids, code: "CC-1", outcome: "accepted", ...slotFields },
      };
      const setup = async (kind: Kind, payload: Record<string, unknown> = payloadOf[kind]) => {
        const p = await newUser("player");
        await M.db.insert(M.schema.channelLinks).values({ userId: p.id, provider: "whatsapp", chatId: `+39333${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, isPrimary: true });
        const [row] = await M.db.insert(M.schema.notificationsOutbox).values({ kind, userId: p.id, payload }).returning();
        return { ...row!, attempts: 1 };
      };
      const expected: Record<Kind, { params: number; payloads: string[] }> = {
        "player.booked": { params: 2, payloads: [] },
        "player.option_available": { params: 2, payloads: [`pop:${ids.optionId}:y`, `pop:${ids.optionId}:n`] },
        "player.conflict": { params: 4, payloads: [`pcf:${ids.bookingId}:y`, `pcf:${ids.bookingId}:n`] },
        "player.search_exhausted": { params: 1, payloads: [`pex:${ids.searchId}`] },
        "player.booking_note": { params: 4, payloads: [] },
        "player.move_result": { params: 4, payloads: [] },
      };

      for (const kind of Object.keys(ENV) as Kind[]) {
        it(`${kind} con template configurato: parte il template ${NAME[kind]}, nessun messaggio di sessione`, async () => {
          M.env[ENV[kind]] = NAME[kind];
          await M.dispatcher.processRow(await setup(kind));
          expect(sent.whatsapp).toHaveLength(0);
          expect(sent.whatsappTemplates).toHaveLength(1);
          const t = sent.whatsappTemplates[0]!;
          expect(t.name).toBe(NAME[kind]);
          expect(t.language).toBe("it");
          expect(t.params).toHaveLength(expected[kind].params);
          expect(t.params.every((x) => x.length > 0)).toBe(true);
          expect(t.payloads).toEqual(expected[kind].payloads);
        });
        it(`${kind} senza template: messaggio di sessione come prima`, async () => {
          await M.dispatcher.processRow(await setup(kind));
          expect(sent.whatsappTemplates).toHaveLength(0);
          expect(sent.whatsapp).toHaveLength(1);
        });
      }

      it("player.booking_note: template rifiutato da Meta, una volta il messaggio di sessione con il testo dell'avviso", async () => {
        M.env.TELNYX_WA_TEMPLATE_BOOKING_NOTE = "comunicazione_prenotazione";
        const row = await setup("player.booking_note");
        rejectWa();
        await M.dispatcher.processRow(row);
        const [after] = await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, row.id));
        expect(after!.status).toBe("sent");
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp[0]!.text).toContain("«Le docce oggi non funzionano»");
      });

      it("player.booking_note via email: il testo dell'avviso è escapato (nessun HTML del gestore nel messaggio)", async () => {
        const p = await newUser("player", { emailVerifiedAt: new Date() });
        await M.db.insert(M.schema.channelLinks).values({ userId: p.id, provider: "email", externalUserId: `e-${randomUUID()}`, isPrimary: true });
        const [row] = await M.db
          .insert(M.schema.notificationsOutbox)
          .values({ kind: "player.booking_note", userId: p.id, payload: { ...payloadOf["player.booking_note"], text: '<b>Docce</b> & "spogliatoi"' } })
          .returning();
        await M.dispatcher.processRow({ ...row!, attempts: 1 });
        const mail = sent.emails.find((e) => e.to.toLowerCase() === p.email!.toLowerCase());
        expect(mail).toBeDefined();
        expect(mail!.html).toContain("&lt;b&gt;Docce&lt;/b&gt; &amp; &quot;spogliatoi&quot;");
        expect(mail!.html).not.toContain("<b>");
      });

      it("un template del gestore non parte mai per un avviso del giocatore", async () => {
        M.env.TELNYX_WA_TEMPLATE_CHECK = "richiesta_disponibilita";
        M.env.TELNYX_WA_TEMPLATE_NOTICE = "prenotazione_effettuata";
        await M.dispatcher.processRow(await setup("player.booked"));
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
      });

      it("proposta a un altro orario: con TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE parte proposta_orario_alternativo con 3 parametri e nessun bottone; senza, campo_disponibile", async () => {
        const when = new Date();
        const hhmm = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" }).format(when);
        const alt = { ...payloadOf["player.option_available"], alternativeTo: when.toISOString() };
        M.env.TELNYX_WA_TEMPLATE_OPTION = "campo_disponibile";
        const prevKeys = M.env.TELNYX_WA_TEMPLATE_BUTTON_KEYS;
        M.env.TELNYX_WA_TEMPLATE_BUTTON_KEYS = "option";
        try {
          M.env.TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE = "proposta_orario_alternativo";
          await M.dispatcher.processRow(await setup("player.option_available", alt));
          expect(sent.whatsappTemplates).toHaveLength(1);
          expect(sent.whatsappTemplates[0]).toMatchObject({ name: "proposta_orario_alternativo", params: expect.any(Array) });
          expect(sent.whatsappTemplates[0]!.params).toHaveLength(3);
          expect(sent.whatsappTemplates[0]!.params[0]).toBe(hhmm);
          expect(sent.whatsappTemplates[0]!.payloads ?? []).toEqual([]);
          sent.whatsappTemplates.length = 0;
          M.env.TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE = undefined;
          await M.dispatcher.processRow(await setup("player.option_available", alt));
          expect(sent.whatsappTemplates).toHaveLength(1);
          expect(sent.whatsappTemplates[0]!.name).toBe("campo_disponibile");
          expect(sent.whatsappTemplates[0]!.params).toHaveLength(2);
          expect(sent.whatsappTemplates[0]!.payloads).toEqual([`pop:${ids.optionId}:y`, `pop:${ids.optionId}:n`]);
        } finally {
          M.env.TELNYX_WA_TEMPLATE_BUTTON_KEYS = prevKeys;
          M.env.TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE = undefined;
        }
      });

      it("proposta a un altro orario rifiutata da Meta: una volta campo_disponibile (2 parametri, bottoni), poi il messaggio di sessione se rifiuta anche quello", async () => {
        const alt = { ...payloadOf["player.option_available"], alternativeTo: new Date().toISOString() };
        M.env.TELNYX_WA_TEMPLATE_OPTION = "campo_disponibile";
        M.env.TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE = "proposta_orario_alternativo";
        const spy = vi.spyOn(await import("../src/metering/providers/telnyx"), "sendWhatsAppTemplate");
        try {
          spy.mockRejectedValueOnce(new ProviderError("rejected", "telnyx", false, "10015"));
          await M.dispatcher.processRow(await setup("player.option_available", alt));
          expect(spy).toHaveBeenCalledTimes(2);
          expect(spy.mock.calls[0]![1]).toMatchObject({ name: "proposta_orario_alternativo" });
          expect(spy.mock.calls[1]![1]).toMatchObject({ name: "campo_disponibile", quickReplies: [`pop:${ids.optionId}:y`, `pop:${ids.optionId}:n`] });
          expect(spy.mock.calls[1]![1].bodyParams).toHaveLength(2);
          expect(sent.whatsapp).toHaveLength(0);
          spy.mockClear();
          spy.mockRejectedValue(new ProviderError("rejected", "telnyx", false, "10015"));
          await M.dispatcher.processRow(await setup("player.option_available", alt));
          expect(spy).toHaveBeenCalledTimes(2);
          expect(sent.whatsapp).toHaveLength(1);
        } finally {
          spy.mockRestore();
          M.env.TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE = undefined;
        }
      });

      it("template rifiutato da Meta: per il giocatore parte una volta il messaggio di sessione", async () => {
        M.env.TELNYX_WA_TEMPLATE_OPTION = "campo_disponibile";
        const row = await setup("player.option_available");
        const spy = vi.spyOn(await import("../src/metering/providers/telnyx"), "sendWhatsAppTemplate").mockRejectedValue(new ProviderError("rejected", "telnyx", false, "10015"));
        try {
          await M.dispatcher.processRow(row);
        } finally {
          spy.mockRestore();
        }
        const [after] = await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, row.id));
        expect(after!.status).toBe("sent");
        expect(sent.whatsappTemplates).toHaveLength(0);
        expect(sent.whatsapp).toHaveLength(1);
        expect(sent.whatsapp[0]!.text).toContain("Ho trovato un campo libero!");
      });

      it("rifiuto non ritentabile con i bottoni: lo stesso template riparte una volta senza payload, prima del messaggio di sessione", async () => {
        M.env.TELNYX_WA_TEMPLATE_OPTION = "campo_disponibile";
        const row = await setup("player.option_available");
        rejectWa();
        await M.dispatcher.processRow(row);
        expect(sent.whatsapp).toHaveLength(0);
        expect(sent.whatsappTemplates).toHaveLength(1);
        expect(sent.whatsappTemplates[0]!.name).toBe("campo_disponibile");
        expect(sent.whatsappTemplates[0]!.payloads ?? []).toEqual([]);
      });

      it("player.conflict annullato con offerta: con TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY parte prenotazione_annullata_v2 e nessun messaggio di sessione dopo", async () => {
        M.env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED = "prenotazione_annullata";
        M.env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY = "prenotazione_annullata_v2";
        try {
          await M.dispatcher.processRow(await setup("player.conflict", { ...payloadOf["player.conflict"], stage: "cancelled", retryOffer: true }));
          expect(sent.whatsappTemplates.map((t) => [t.name, t.params.length, t.payloads ?? []])).toEqual([["prenotazione_annullata_v2", 4, []]]);
          expect(sent.whatsapp).toHaveLength(0);
        } finally {
          M.env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY = undefined;
        }
      });

      it("player.conflict annullato con offerta, env retry vuota: prenotazione_annullata e l'offerta come messaggio di sessione (come prima); senza offerta niente messaggio", async () => {
        M.env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED = "prenotazione_annullata";
        await M.dispatcher.processRow(await setup("player.conflict", { ...payloadOf["player.conflict"], stage: "cancelled", retryOffer: true }));
        expect(sent.whatsappTemplates.map((t) => t.name)).toEqual(["prenotazione_annullata"]);
        // finestra non aperta (nessun messaggio ricevuto): il template parte da solo, l'offerta seguirebbe solo dentro le 24h (D36)
        expect(sent.whatsapp).toHaveLength(0);
        await M.dispatcher.processRow(await setup("player.conflict", { ...payloadOf["player.conflict"], stage: "cancelled", retryOffer: false }));
        expect(sent.whatsappTemplates.map((t) => t.name)).toEqual(["prenotazione_annullata", "prenotazione_annullata"]);
        expect(sent.whatsapp).toHaveLength(0);
      });

      it("template rifiutato e anche la sessione fallisce: l'errore sale come prima (riga in ritentativo o fallita)", async () => {
        M.env.TELNYX_WA_TEMPLATE_OPTION = "campo_disponibile";
        const row = await setup("player.option_available");
        const tplSpy = vi.spyOn(await import("../src/metering/providers/telnyx"), "sendWhatsAppTemplate").mockRejectedValue(new ProviderError("rejected", "telnyx", false, "10015"));
        const spy = vi.spyOn(await import("../src/metering/providers/telnyx"), "sendWhatsAppText").mockRejectedValueOnce(new ProviderError("down", "telnyx", true, "503"));
        try {
          await M.dispatcher.processRow(row);
        } finally {
          spy.mockRestore();
          tplSpy.mockRestore();
        }
        const [after] = await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, row.id));
        expect(after!.status).toBe("pending");
      });

      it("il push al giocatore parte anche se il canale fallisce, e una volta sola (non sui ritentativi)", async () => {
        const pushed: string[] = [];
        M.push.setWebPushTransport(async (_sub, body) => void pushed.push(body));
        M.push.setupWebPush();
        try {
          const row = await setup("player.option_available");
          await M.db.insert(M.schema.pushSubscriptions).values({ userId: row.userId!, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "k", auth: "a" });
          failNext.whatsapp = new ProviderError("Telnyx /messages/whatsapp 503: unavailable", "telnyx", true, "503");
          await M.dispatcher.processRow(row);
          expect(pushed).toHaveLength(1);
          failNext.whatsapp = new ProviderError("Telnyx /messages/whatsapp 503: unavailable", "telnyx", true, "503");
          await M.dispatcher.processRow({ ...row, attempts: 2 });
          expect(pushed).toHaveLength(1);
        } finally {
          M.push.teardownWebPush();
          M.push.setWebPushTransport(null);
        }
      });

      it("push player.conflict: il corpo è «#codice · Motivo: …»; senza motivo («Altro» vuoto) «#codice · Struttura · Campo»", async () => {
        const pushed: string[] = [];
        M.push.setWebPushTransport(async (_sub, body) => void pushed.push(body));
        M.push.setupWebPush();
        try {
          for (const extra of [{ details: "Campo allagato" }, {}, { reason: "other", details: null }]) {
            const row = await setup("player.conflict", { ...payloadOf["player.conflict"], ...extra });
            await M.db.insert(M.schema.pushSubscriptions).values({ userId: row.userId!, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "k", auth: "a" });
            await M.dispatcher.processRow(row);
          }
          expect(pushed.map((b) => (JSON.parse(b) as { body: string }).body)).toEqual(["#CC-1 · Motivo: Campo allagato", "#CC-1 · Motivo: Chiusura", `#CC-1 · ${payloadOf["player.conflict"]!.structureName} · ${payloadOf["player.conflict"]!.fieldName}`]);
        } finally {
          M.push.teardownWebPush();
          M.push.setWebPushTransport(null);
        }
      });

      it("player.conflict: {{4}} è il testo del gestore, altrimenti l'etichetta del motivo", async () => {
        M.env.TELNYX_WA_TEMPLATE_CONFLICT = "problema_prenotazione";
        await M.dispatcher.processRow(await setup("player.conflict", { ...payloadOf["player.conflict"], details: "Campo allagato" }));
        await M.dispatcher.processRow(await setup("player.conflict"));
        expect(sent.whatsappTemplates.map((t) => t.params[3])).toEqual(["Campo allagato", "Chiusura"]);
      });

      it("player.conflict senza alternative: template prenotazione_annullata (stessi 4 parametri, nessun bottone); senza variabile, messaggio di sessione", async () => {
        M.env.TELNYX_WA_TEMPLATE_CONFLICT = "problema_prenotazione";
        M.env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED = "prenotazione_annullata";
        const before = sent.whatsappTemplates.length;
        await M.dispatcher.processRow(await setup("player.conflict", { ...payloadOf["player.conflict"], alternatives: 0 }));
        const t = sent.whatsappTemplates.slice(before);
        expect(t).toHaveLength(1);
        expect(t[0]).toMatchObject({ name: "prenotazione_annullata", payloads: [] });
        expect(t[0]!.params).toHaveLength(4);
        // con alternative resta problema_prenotazione coi due bottoni
        await M.dispatcher.processRow(await setup("player.conflict", { ...payloadOf["player.conflict"], alternatives: 2 }));
        expect(sent.whatsappTemplates[sent.whatsappTemplates.length - 1]).toMatchObject({ name: "problema_prenotazione", payloads: [`pcf:${ids.bookingId}:y`, `pcf:${ids.bookingId}:n`] });
        // senza la variabile del template annullato parte il messaggio di sessione
        M.env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED = undefined;
        const count = sent.whatsappTemplates.length;
        await M.dispatcher.processRow(await setup("player.conflict", { ...payloadOf["player.conflict"], alternatives: 0 }));
        expect(sent.whatsappTemplates).toHaveLength(count);
        expect(sent.whatsapp[sent.whatsapp.length - 1]!.text).toContain("Prenotazione annullata.");
      });
    });

    it("retryable WhatsApp error below the attempt cap stays pending, no fallback", async () => {
      const { row } = await setup("check.request", { telegram: true });
      failNext.whatsapp = new ProviderError("Telnyx /messages/whatsapp 503: unavailable", "telnyx", true, "503");
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("pending");
      expect(sent.telegram).toHaveLength(0);
      expect(await audits(row.id)).toHaveLength(0);
    });
  });

  describe("phone: one line at a time with the same gestore (Trello #43)", () => {
    const newPhone = () => "+39333" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
    const setup = async (kind: "booking.notice" | "check.fallback_call" | "gestore.booking_cancelled" | "gestore.move_result" | "move.fallback_call", opts: { ageMs?: number; payload?: Record<string, unknown>; allDay?: boolean } = {}) => {
      const phone = newPhone();
      const g = await newUser("gestore", { phoneE164: phone, phoneVerifiedAt: new Date() });
      const [s] = await M.db.insert(M.schema.structures).values({ name: `S ${suffix} ${randomUUID().slice(0, 6)}`, managerUserId: g.id }).returning();
      const op = await M.metering.startOperation({ type: "booking_notice", structureId: s!.id, userId: g.id });
      const [row] = await M.db
        .insert(M.schema.notificationsOutbox)
        .values({
          kind,
          userId: g.id,
          structureId: s!.id,
          createdAt: new Date(Date.now() - (opts.ageMs ?? 10 * 60_000)),
          payload: { operationId: op.operationId, code: "CC-1", fieldName: "Campo 1", startAt: new Date().toISOString(), ...opts.payload },
        })
        .returning();
      // finestre di chiamata aperte tutto il giorno: il test non dipende dall'ora in cui gira (la finestra predefinita è 09-21)
      if (opts.allDay) {
        await M.db.insert(M.schema.callWindows).values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: s!.id, dayOfWeek: d, startMinute: 0, endMinute: 1440 })));
      }
      return { phone, row: { ...row!, attempts: 3 } };
    };
    const romeHm = (d: Date) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
    const reload = async (id: string) => (await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.id, id)))[0]!;

    it("a phone booking.notice younger than 120 s is deferred to createdAt + 120 s, not dialed, attempt not consumed", async () => {
      const { row } = await setup("booking.notice", { ageMs: 5_000 });
      const spy = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
      try {
        await M.dispatcher.processRow(row);
        const after = await reload(row.id);
        expect(after.status).toBe("pending");
        expect(after.attempts).toBe(2);
        expect(after.nextAttemptAt.getTime()).toBe(row.createdAt.getTime() + M.dispatcher.PHONE_NOTICE_MIN_DELAY_MS);
        expect(sent.calls).toHaveLength(0);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it("gestore.booking_cancelled to a phone-primary gestore: informational call after the notice delay, with its own call_mode", async () => {
      const young = await setup("gestore.booking_cancelled", { allDay: true, ageMs: 5_000, payload: { playerName: "Luca Rossi", structureName: "Sporting", startAt: new Date(Date.now() + 3600_000).toISOString(), endAt: new Date(Date.now() + 7200_000).toISOString() } });
      await M.dispatcher.processRow(young.row);
      const deferred = await reload(young.row.id);
      expect(deferred.status).toBe("pending");
      expect(deferred.attempts).toBe(2);
      expect(deferred.nextAttemptAt.getTime()).toBe(young.row.createdAt.getTime() + M.dispatcher.PHONE_NOTICE_MIN_DELAY_MS);
      expect(sent.calls).toHaveLength(0);

      const { phone, row } = await setup("gestore.booking_cancelled", { allDay: true, payload: { playerName: "Luca Rossi", structureName: "Sporting", startAt: new Date(Date.now() + 3600_000).toISOString(), endAt: new Date(Date.now() + 7200_000).toISOString() } });
      await M.dispatcher.processRow(row);
      expect(sent.calls).toHaveLength(1);
      expect(sent.calls[0]).toMatchObject({ to: phone, clientState: { outboxId: row.id, kind: "gestore.booking_cancelled" } });
      expect((await reload(row.id)).status).toBe("sent");
      const vars = (await M.voice.getVoiceContext(sent.calls[0]!.callControlId))?.variables;
      expect(vars).toMatchObject({ call_mode: "booking_cancelled", call_purpose: "booking_cancelled", booking_code: "C, C, 1", player_name: "Luca Rossi" });
      expect(vars!.opening_line).toContain("è stata annullata dal giocatore");
      expect(vars!.opening_line).toContain("L'orario è di nuovo disponibile in calendario. Buona giornata.");
    });

    describe("gestore.move_result a un gestore con il telefono come canale principale (Trello #79/#80 S7)", () => {
      const payload = (outcome: string, startInMs = 3600_000) => ({ outcome, playerName: "Luca Rossi", structureName: "Sporting", startAt: new Date(Date.now() + startInMs).toISOString(), endAt: new Date(Date.now() + startInMs + 5400_000).toISOString() });

      it("chiamata informativa dopo il ritardo d'avviso, con call_mode move_result e l'esito nell'apertura (nessun tool)", async () => {
        const young = await setup("gestore.move_result", { allDay: true, ageMs: 5_000, payload: payload("declined") });
        await M.dispatcher.processRow(young.row);
        const deferred = await reload(young.row.id);
        expect(deferred.status).toBe("pending");
        expect(deferred.attempts).toBe(2);
        expect(deferred.nextAttemptAt.getTime()).toBe(young.row.createdAt.getTime() + M.dispatcher.PHONE_NOTICE_MIN_DELAY_MS);
        expect(sent.calls).toHaveLength(0);

        const { phone, row } = await setup("gestore.move_result", { allDay: true, payload: payload("declined") });
        await M.dispatcher.processRow(row);
        expect(sent.calls).toHaveLength(1);
        expect(sent.calls[0]).toMatchObject({ to: phone, clientState: { outboxId: row.id, kind: "gestore.move_result" } });
        expect((await reload(row.id)).status).toBe("sent");
        const vars = (await M.voice.getVoiceContext(sent.calls[0]!.callControlId))?.variables;
        expect(vars).toMatchObject({ call_mode: "move_result", call_purpose: "move_result", booking_code: "C, C, 1", player_name: "Luca Rossi" });
        expect(vars!.opening_line).toContain("Il giocatore non ha accettato lo spostamento");
        expect(vars!.opening_line).toMatch(/Buona giornata\.$/);
      });

      it("resta dentro le fasce della struttura e non chiama dopo l'inizio della partita", async () => {
        const out = await setup("gestore.move_result", { payload: payload("accepted") });
        // nessuna fascia configurata: la predefinita 09-21; fuori fascia la riga slitta, dentro chiama (l'ora del test non conta: si guarda solo il rinvio)
        await M.dispatcher.processRow(out.row);
        const after = await reload(out.row.id);
        if (after.status === "pending") expect(romeHm(after.nextAttemptAt)).toBe("09:00");
        else expect(sent.calls).toHaveLength(1);
        sent.calls.length = 0;
        const late = await setup("gestore.move_result", { allDay: true, payload: payload("accepted", -1000) });
        await M.dispatcher.processRow(late.row);
        expect(sent.calls).toHaveLength(0);
        expect(await reload(late.row.id)).toMatchObject({ status: "failed", lastError: "expired_after_start" });
        expect((await M.db.select().from(M.schema.eventsAudit).where(eq(M.schema.eventsAudit.type, "booking.move_result.call.expired"))).length).toBeGreaterThan(0);
      });
    });

    describe("move.fallback_call (Trello #79/#80 S6b)", () => {
      const movePayload = () => ({
        requestId: randomUUID(),
        recipientRole: "gestore",
        structureName: "Sporting",
        counterpartName: "Luca Rossi",
        newFieldName: "Campo 1",
        startAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
        endAt: new Date(Date.now() + 4.5 * 3600_000).toISOString(),
        toStartAt: new Date(Date.now() + 5 * 3600_000).toISOString(),
        toEndAt: new Date(Date.now() + 6.5 * 3600_000).toISOString(),
        expiresAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
      });

      it("a gestore already on a call with us is deferred 60 s, not dialed", async () => {
        const { phone, row } = await setup("move.fallback_call", { allDay: true, payload: movePayload() });
        await M.voice.markActiveCall(phone, "cc-busy-move");
        const before = Date.now();
        await M.dispatcher.processRow(row);
        const after = await reload(row.id);
        expect(after.status).toBe("pending");
        expect(after.attempts).toBe(2);
        expect(after.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + M.dispatcher.ACTIVE_CALL_DEFER_MS);
        expect(sent.calls).toHaveLength(0);
      });

      it("outside the call window it waits for the opening; past the request's expiry the row is retired, not dialed", async () => {
        const out = await setup("move.fallback_call", { payload: movePayload() });
        await M.db
          .insert(M.schema.callWindows)
          .values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: out.row.structureId!, dayOfWeek: d, startMinute: 180, endMinute: 181 })));
        await M.dispatcher.processRow(out.row);
        const deferred = await reload(out.row.id);
        expect(deferred.status).toBe("pending");
        expect(deferred.attempts).toBe(2);
        expect(romeHm(deferred.nextAttemptAt)).toBe("03:00");

        const late = await setup("move.fallback_call", { allDay: true, payload: { ...movePayload(), expiresAt: new Date(Date.now() - 1000).toISOString() } });
        await M.dispatcher.processRow(late.row);
        expect(await reload(late.row.id)).toMatchObject({ status: "failed", lastError: "request_expired" });
        expect(sent.calls).toHaveLength(0);
      });

      it("no enabled window: the row is retired and expireFallbackNoWindow (escalated audit) runs; no recordCallOutcome", async () => {
        const { row } = await setup("move.fallback_call", { payload: movePayload() });
        await M.db
          .insert(M.schema.callWindows)
          .values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: row.structureId!, dayOfWeek: d, startMinute: 0, endMinute: 1440, enabled: false })));
        const outcome = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
        const expire = vi.spyOn(domainCommands, "expireFallbackNoWindow").mockResolvedValue();
        try {
          await M.dispatcher.processRow(row);
          expect(await reload(row.id)).toMatchObject({ status: "failed", lastError: "no_window" });
          expect(sent.calls).toHaveLength(0);
          expect(outcome).not.toHaveBeenCalled();
          expect(expire).toHaveBeenCalledWith({ outboxId: row.id });
        } finally {
          outcome.mockRestore();
          expire.mockRestore();
        }
      });

    });

    it("a gestore already on a call with us is deferred 60 s, not dialed", async () => {
      const { phone, row } = await setup("check.fallback_call");
      // finestre di chiamata aperte tutto il giorno: senza, fuori dalla finestra predefinita 09-21 (prima delle 08:59 o
      // dalle 20:59, Europe/Rome) il rinvio slitta all'apertura successiva
      await M.db
        .insert(M.schema.callWindows)
        .values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: row.structureId!, dayOfWeek: d, startMinute: 0, endMinute: 1440 })));
      await M.voice.markActiveCall(phone, "cc-busy");
      const before = Date.now();
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("pending");
      expect(after.attempts).toBe(2);
      expect(after.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + M.dispatcher.ACTIVE_CALL_DEFER_MS);
      expect(after.nextAttemptAt.getTime()).toBeLessThan(before + M.dispatcher.ACTIVE_CALL_DEFER_MS + 10_000);
      expect(sent.calls).toHaveLength(0);
    });

    it("a deferred check.fallback_call lands inside the call window, not at now + 60 s", async () => {
      const { phone, row } = await setup("check.fallback_call");
      // un solo minuto abilitato al giorno (03:00-03:01): il rinvio deve slittare all'apertura
      await M.db
        .insert(M.schema.callWindows)
        .values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: row.structureId!, dayOfWeek: d, startMinute: 180, endMinute: 181 })));
      await M.voice.markActiveCall(phone, "cc-window");
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("pending");
      expect(after.attempts).toBe(2);
      expect(romeHm(after.nextAttemptAt)).toBe("03:00");
      expect(sent.calls).toHaveLength(0);
    });

    it("a check.fallback_call due outside the call window is deferred to its opening, not dialed, attempt kept", async () => {
      const { row } = await setup("check.fallback_call");
      await M.db
        .insert(M.schema.callWindows)
        .values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: row.structureId!, dayOfWeek: d, startMinute: 180, endMinute: 181 })));
      await M.dispatcher.processRow(row);
      const after = await reload(row.id);
      expect(after.status).toBe("pending");
      expect(after.attempts).toBe(2);
      expect(romeHm(after.nextAttemptAt)).toBe("03:00");
      expect(sent.calls).toHaveLength(0);
    });

    it("a check.fallback_call with no enabled call window is retired, not dialed, and the check is expired", async () => {
      const { phone, row } = await setup("check.fallback_call");
      await M.db
        .insert(M.schema.callWindows)
        .values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId: row.structureId!, dayOfWeek: d, startMinute: 0, endMinute: 1440, enabled: false })));
      await M.voice.markActiveCall(phone, "cc-nowindow");
      const outcome = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
      const expire = vi.spyOn(domainCommands, "expireFallbackNoWindow").mockResolvedValue();
      try {
        await M.dispatcher.processRow(row);
        const after = await reload(row.id);
        expect(after.status).toBe("failed");
        expect(after.lastError).toBe("no_window");
        expect(sent.calls).toHaveLength(0);
        expect(outcome).not.toHaveBeenCalled();
        expect(expire).toHaveBeenCalledWith({ outboxId: row.id });
      } finally {
        outcome.mockRestore();
        expire.mockRestore();
      }
    });

    it("a successful dial marks the number as on a call and stores peerPhone", async () => {
      const { phone, row } = await setup("booking.notice");
      await M.dispatcher.processRow(row);
      expect(sent.calls).toHaveLength(1);
      expect(await M.voice.isOnActiveCall(phone)).toBe(true);
      expect((await M.voice.getVoiceContext(sent.calls[0]!.callControlId))?.peerPhone).toBe(phone);
    });

    it("Telnyx 90042 is a deferral: pending, deferrals incremented, attempt kept, no recordCallOutcome", async () => {
      const { row } = await setup("booking.notice", { payload: { deferrals: 2 } });
      const spy = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
      failNext.call = new ProviderError("Telnyx /calls 403: 90042 concurrent", "telnyx", false, "90042");
      try {
        const before = Date.now();
        await M.dispatcher.processRow(row);
        const after = await reload(row.id);
        expect(after.status).toBe("pending");
        expect(after.attempts).toBe(2);
        expect((after.payload as { deferrals: number; code: string }).deferrals).toBe(3);
        expect((after.payload as { code: string }).code).toBe("CC-1");
        expect(after.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + M.domainConfig.phoneBusyDeferSec * 1000);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it("the 90042 deferral follows phoneBusyDeferSec read at the moment of use", async () => {
      const { row } = await setup("booking.notice");
      const spy = vi.spyOn(domainCommands, "recordCallOutcome").mockResolvedValue();
      const saved = M.domainConfig.phoneBusyDeferSec;
      M.domainConfig.phoneBusyDeferSec = 45;
      failNext.call = new ProviderError("Telnyx /calls 403: 90042 concurrent", "telnyx", false, "90042");
      try {
        const before = Date.now();
        await M.dispatcher.processRow(row);
        const after = await reload(row.id);
        expect(after.status).toBe("pending");
        expect(after.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 45_000);
        expect(after.nextAttemptAt.getTime()).toBeLessThan(before + 90_000);
      } finally {
        M.domainConfig.phoneBusyDeferSec = saved;
        spy.mockRestore();
      }
    });

    it("beyond the deferral cap a 90042 runs the real no_answer path: original failed, retry row without deferrals", async () => {
      const { row } = await setup("booking.notice", { payload: { deferrals: M.dispatcher.MAX_BUSY_DEFERRALS } });
      failNext.call = new ProviderError("Telnyx /calls 403: 90042 concurrent", "telnyx", false, "90042");
      const before = Date.now();
      await M.dispatcher.processRow(row);
      const original = await reload(row.id);
      expect(original.status).toBe("failed");
      expect(original.lastError).toBe("no_answer");
      const rows = await M.db.select().from(M.schema.notificationsOutbox).where(eq(M.schema.notificationsOutbox.userId, row.userId!));
      const retry = rows.find((r) => r.id !== row.id && r.kind === "booking.notice");
      expect(retry).toBeTruthy();
      expect(retry!.status).toBe("pending");
      expect(retry!.channel).toBe("phone");
      const rp = retry!.payload as Record<string, unknown>;
      expect(rp.phoneAttempt).toBe(2);
      expect(rp).not.toHaveProperty("deferrals");
      const expected = before + M.domainConfig.phoneRetryIntervalMin * 60_000;
      expect(Math.abs(retry!.nextAttemptAt.getTime() - expected)).toBeLessThan(30_000);
    });

    it("webhook: an authorized inbound call marks the number, a rejected one does not, hangup clears it", async () => {
      const phone = newPhone();
      await newUser("gestore", { phoneE164: phone, phoneVerifiedAt: new Date() });
      const stranger = newPhone();
      const base = { connection_id: "voice-app-test", direction: "incoming", to: "+390000000001" };
      await M.webhook.onInitiated({ ...base, call_control_id: "in-ok", from: phone });
      expect(await M.voice.isOnActiveCall(phone)).toBe(true);
      expect((await M.voice.getVoiceContext("in-ok"))?.peerPhone).toBe(phone);
      await M.webhook.onInitiated({ ...base, call_control_id: "in-no", from: stranger });
      expect(await M.voice.isOnActiveCall(stranger)).toBe(false);
      await M.webhook.onHangup({ call_control_id: "in-ok", from: phone });
      expect(await M.voice.isOnActiveCall(phone)).toBe(false);
    });

    it("webhook: hangup without a stored context frees the line from from/to; a different call id leaves it", async () => {
      const phone = newPhone();
      await M.voice.markActiveCall(phone, "cc-x");
      await M.webhook.onHangup({ call_control_id: "cc-other", from: phone });
      expect(await M.voice.isOnActiveCall(phone)).toBe(true);
      await M.webhook.onHangup({ call_control_id: "cc-x", from: phone });
      expect(await M.voice.isOnActiveCall(phone)).toBe(false);
    });

    describe("riaggancio di sicurezza (Trello #68)", () => {
      const hangups: { id: string; peer?: string; at: Date; reason: string }[] = [];
      beforeEach(() => {
        hangups.length = 0;
        M.installScheduler({
          async scheduleVoiceHangup(id: string, peer: string | undefined, at: Date, reason: string) {
            hangups.push({ id, peer, at, reason });
          },
        });
      });
      afterEach(() => M.installScheduler({ async scheduleVoiceHangup() {} }));

      it("onAnswered of an outbound call schedules the max duration of its call_mode", async () => {
        for (const [kind, ms] of [["booking.notice", 330_000], ["check.fallback_call", 330_000]] as const /* chiamate con il gestore: 330 s (Trello #136, D63) */) {
          hangups.length = 0;
          const { phone, row } = await setup(kind, { allDay: true });
          await M.dispatcher.processRow(row);
          const id = sent.calls.at(-1)!.callControlId;
          const before = Date.now();
          await M.webhook.onAnswered({ call_control_id: id, client_state: Buffer.from(JSON.stringify({ outboxId: row.id })).toString("base64") });
          expect(hangups).toHaveLength(1);
          expect(hangups[0]).toMatchObject({ id, peer: phone, reason: "max_duration" });
          expect(hangups[0]!.at.getTime() - before).toBeGreaterThanOrEqual(ms - 1000);
          expect(hangups[0]!.at.getTime() - before).toBeLessThan(ms + 10_000);
        }
      });

      it("onAnswered of an outbound call passes the full variables to ai_assistant_start; /init returns the same ones", async () => {
        const { phone, row } = await setup("check.fallback_call", { allDay: true });
        await M.dispatcher.processRow(row);
        const id = sent.calls.at(-1)!.callControlId;
        await M.webhook.onAnswered({ call_control_id: id, client_state: Buffer.from(JSON.stringify({ outboxId: row.id })).toString("base64") });
        const start = sent.assistantStarts.find((s) => s.callControlId === id)!;
        const dv = start.dynamicVariables!;
        expect(dv.call_mode).toBe("availability_check");
        expect(dv.opening_line).not.toMatch(/Come posso aiutarti/);
        expect(dv.opening_line).toContain(dv.question!);
        expect(dv.today).toBeTruthy();
        expect((await M.voice.getCallToken(dv.call_token!))?.callControlId).toBe(id);
        // /init (Telnyx può chiamarlo comunque): stesse variabili, stesso token, nessun nuovo token
        const { prepareAssistantVariables } = await import("../src/routes/webhooks/telnyx-voice");
        expect(await prepareAssistantVariables(id)).toEqual(dv);
        expect(phone).toBeTruthy();
      });

      it("onAnswered of an inbound call schedules only the max duration (Trello #155)", async () => {
        await M.webhook.onAnswered({ call_control_id: `in-${randomUUID()}` });
        expect(hangups.map((h) => h.reason)).toEqual(["max_duration"]);
      });

      it("an outbound call without its voice variables is hung up at once, never started with the portal defaults", async () => {
        const id = `cc-${randomUUID()}`;
        await M.webhook.onAnswered({ call_control_id: id, client_state: Buffer.from(JSON.stringify({ outboxId: randomUUID(), kind: "booking.notice" })).toString("base64") });
        expect(sent.assistantStarts.find((s) => s.callControlId === id)).toBeUndefined();
        expect(sent.hangups).toContain(id);
      });

      it("the dispatcher prepares the variables while the phone rings; onAnswered reuses them", async () => {
        const { row } = await setup("booking.notice");
        await M.dispatcher.processRow(row);
        const id = sent.calls.at(-1)!.callControlId;
        const ready = (await M.voice.getVoiceContext(id))?.assistantVariables;
        expect(ready?.call_mode).toBe("booking_notice");
        expect(ready?.call_token).toBeTruthy();
        await M.webhook.onAnswered({ call_control_id: id, client_state: Buffer.from(JSON.stringify({ outboxId: row.id })).toString("base64") });
        expect(sent.assistantStarts.find((s) => s.callControlId === id)?.dynamicVariables).toEqual(ready);
      });

      it("ai_assistant_start rejected with the variables: retried once without them", async () => {
        const { row } = await setup("check.fallback_call", { allDay: true });
        await M.dispatcher.processRow(row);
        const id = sent.calls.at(-1)!.callControlId;
        assistantStartFailures.push(new ProviderError("Telnyx 422: invalid", "telnyx", false, "10015"));
        await M.webhook.onAnswered({ call_control_id: id, client_state: Buffer.from(JSON.stringify({ outboxId: row.id })).toString("base64") });
        const start = sent.assistantStarts.find((s) => s.callControlId === id);
        expect(start).toBeDefined();
        expect(start!.dynamicVariables).toBeUndefined();
        expect(sent.hangups).not.toContain(id);
        expect(hangups.some((h) => h.id === id && h.reason === "max_duration")).toBe(true);
      });

      it("ai_assistant_start failing twice: hung up, max duration still scheduled, outcome no_answer", async () => {
        const { row } = await setup("check.fallback_call", { allDay: true });
        await M.dispatcher.processRow(row);
        const id = sent.calls.at(-1)!.callControlId;
        assistantStartFailures.push(new ProviderError("Telnyx 503", "telnyx", true, "99"), new ProviderError("Telnyx 503", "telnyx", true, "99"));
        await M.webhook.onAnswered({ call_control_id: id, client_state: Buffer.from(JSON.stringify({ outboxId: row.id })).toString("base64") });
        expect(sent.assistantStarts.find((s) => s.callControlId === id)).toBeUndefined();
        expect(sent.hangups).toContain(id);
        expect(hangups.some((h) => h.id === id && h.reason === "max_duration")).toBe(true);
        expect((await M.voice.getVoiceContext(id))?.startFailed).toBe(true);
      });

      it("concurrent context writes keep both fields (atomic merge)", async () => {
        const id = `cc-${randomUUID()}`;
        await Promise.all([M.voice.setVoiceContext(id, { answeredAt: "2026-11-18T17:00:00.000Z" }), M.voice.setVoiceContext(id, { endedAt: "2026-11-18T17:01:00.000Z" })]);
        const ctx = await M.voice.getVoiceContext(id);
        expect(ctx).toMatchObject({ answeredAt: "2026-11-18T17:00:00.000Z", endedAt: "2026-11-18T17:01:00.000Z" });
      });

      it("the worker hangs up unless the call ended or the line passed to another call", async () => {
        const { runVoiceHangup } = await import("../src/channels/voice-hangup");
        const phone = newPhone();
        const live = `cc-${randomUUID()}`;
        await M.voice.markActiveCall(phone, live);
        expect(await runVoiceHangup(live, phone)).toBe(true);
        expect(sent.hangups).toEqual([live]);
        // another call took the line over: the old one is not touched
        expect(await runVoiceHangup(`cc-${randomUUID()}`, phone)).toBe(false);
        // the voice-active row is missing (e.g. markActiveCall failed): still hung up, the POST targets the call id
        const noRow = `cc-${randomUUID()}`;
        expect(await runVoiceHangup(noRow, newPhone())).toBe(true);
        // call.hangup already arrived: nothing to do
        await M.webhook.onHangup({ call_control_id: live, from: phone });
        expect(await runVoiceHangup(live, phone)).toBe(false);
        expect(sent.hangups).toEqual([live, noRow]);
      });

      it("a tool after the outcome pushes the outcome hangup forward; the older job does nothing", async () => {
        const { runVoiceHangup, scheduleHangup, extendHangupGrace, HANGUP_GRACE_MS } = await import("../src/channels/voice-hangup");
        const id = `cc-${randomUUID()}`;
        const phone = newPhone();
        await M.voice.setVoiceContext(id, { peerPhone: phone });
        // no outcome yet: nothing to extend
        await extendHangupGrace(id);
        expect(hangups).toHaveLength(0);
        await scheduleHangup(id, "outcome", HANGUP_GRACE_MS);
        const first = hangups[0]!.at;
        await new Promise((r) => setTimeout(r, 1100));
        await extendHangupGrace(id);
        expect(hangups).toHaveLength(2);
        expect(hangups[1]!.at.getTime()).toBeGreaterThan(first.getTime());
        // the first job fires at its own time: the renewed deadline is later, so it skips
        expect(await runVoiceHangup(id, phone, "outcome", first)).toBe(false);
        // the renewed job hangs up; max_duration ignores the outcome deadline
        expect(await runVoiceHangup(id, phone, "outcome", hangups[1]!.at)).toBe(true);
        expect(await runVoiceHangup(id, phone, "max_duration", first)).toBe(true);
      });
    });

    it("active-call helpers: mark, clear only on a matching id, expire", async () => {
      const phone = newPhone();
      expect(await M.voice.isOnActiveCall(phone)).toBe(false);
      await M.voice.markActiveCall(phone, "cc-1");
      expect(await M.voice.isOnActiveCall(phone)).toBe(true);
      await M.voice.clearActiveCall(phone, "cc-other");
      expect(await M.voice.isOnActiveCall(phone)).toBe(true);
      await M.voice.clearActiveCall(phone, "cc-1");
      expect(await M.voice.isOnActiveCall(phone)).toBe(false);
      // a newer call replaces the row: the old call hanging up must not free the line
      await M.voice.markActiveCall(phone, "cc-2");
      await M.voice.markActiveCall(phone, "cc-3");
      await M.voice.clearActiveCall(phone, "cc-2");
      expect(await M.voice.isOnActiveCall(phone)).toBe(true);
      // expired rows are ignored
      expect(await M.voice.isOnActiveCall(phone, new Date(Date.now() + M.voice.ACTIVE_CALL_TTL_MS + 1000))).toBe(false);
    });
  });
});
