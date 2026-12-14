/** Piani (Trello #115): niente WhatsApp per il giocatore sul piano Free; servizio del gestore scaduto sui canali di chat. */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { planCopy } from "../../src/agent/copy";
import { setInboundTextHandler } from "../../src/channels/inbound";
import { createWhatsAppLinkRequest } from "../../src/channels/linking";
import { fallbackChannels, pickChannel, resolvePreferredChannel } from "../../src/domain/channels";
import { buildChannels } from "../../src/http/me";
import { app, as, closeDb, db, sent, World } from "./helpers";

const world = new World();
const copyText = planCopy();
vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

const originalEnv = { ...env };
const handler = vi.fn(async () => ({ text: "risposta dell'agente" }));

beforeAll(() => {
  env.TELEGRAM_WEBHOOK_SECRET = "tg-secret-test";
  setInboundTextHandler(handler);
});
afterEach(() => {
  handler.mockClear();
  Object.assign(env, originalEnv);
  env.TELEGRAM_WEBHOOK_SECRET = "tg-secret-test";
});
afterAll(async () => {
  setInboundTextHandler(null);
  Object.assign(env, originalEnv);
  await world.cleanup();
  await closeDb();
});

const telnyxPost = (path: string, event_type: string, payload: Record<string, unknown>) => {
  const raw = JSON.stringify({ data: { id: randomUUID(), event_type, payload } });
  return request(app).post(path).set("Content-Type", "application/json").send(raw);
};
const waText = (from: string, text: string) =>
  telnyxPost("/webhooks/telnyx-whatsapp", "whatsapp.messages", { messages: [{ id: randomUUID(), from, type: "text", text: { body: text } }] });
const waButton = (from: string, id: string) =>
  telnyxPost("/webhooks/telnyx-whatsapp", "whatsapp.messages", { messages: [{ id: randomUUID(), from, type: "interactive", interactive: { button_reply: { id } } }] });
const tgText = (tgId: string, text: string) =>
  request(app)
    .post("/webhooks/telegram")
    .set("X-Telegram-Bot-Api-Secret-Token", "tg-secret-test")
    .send({ update_id: Math.floor(Math.random() * 2e9), message: { text, chat: { id: Number(tgId), type: "private" }, from: { id: Number(tgId) } } });
const wait = <T,>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 5000, interval: 25 });
const phoneNo = () => `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;

async function linkedPlayer(plan: "trial" | "free" | "paid", primary: "whatsapp" | "telegram" | null = null) {
  const user = await world.player({});
  await db.update(schema.users).set({ playerPlan: plan }).where(eq(schema.users.id, user.id));
  const phone = phoneNo();
  const tgId = String(Math.floor(1e9 + Math.random() * 8e9));
  await db.insert(schema.channelLinks).values([
    { userId: user.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: primary === "whatsapp" },
    { userId: user.id, provider: "telegram", externalUserId: tgId, chatId: tgId, isPrimary: primary === "telegram" },
  ]);
  return { user, phone, tgId };
}

describe("piano Free: nessun WhatsApp", () => {
  it("WhatsApp: testo e tocco di un giocatore Free ricevono il testo fisso, senza agente; in prova no", async () => {
    const free = await linkedPlayer("free");
    await waText(free.phone, "ciao");
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === free.phone).map((m) => m.text)).toEqual([copyText.waExcluded]));
    await waButton(free.phone, `chk:${randomUUID()}:y`);
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === free.phone)).toHaveLength(2));
    expect(handler).not.toHaveBeenCalled();

    const trial = await linkedPlayer("trial");
    await waText(trial.phone, "ciao");
    await wait(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(sent.whatsapp.some((m) => m.to === trial.phone && m.text === copyText.waExcluded)).toBe(false);
  });

  it("WhatsApp: il codice di collegamento di un giocatore Free e' rifiutato e non crea il link", async () => {
    const p = await world.player({});
    await db.update(schema.users).set({ playerPlan: "free" }).where(eq(schema.users.id, p.id));
    const { code } = await createWhatsAppLinkRequest(p.id);
    const phone = phoneNo();
    await waText(phone, code);
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === phone).map((m) => m.text)).toEqual([copyText.waLinkExcluded]));
    const links = await db.select().from(schema.channelLinks).where(eq(schema.channelLinks.userId, p.id));
    expect(links.filter((l) => l.provider === "whatsapp")).toHaveLength(0);
  });

  it("API: collegare WhatsApp o sceglierlo come principale e' 403 plan_required; in prova no", async () => {
    const free = await linkedPlayer("free", "telegram");
    const link = await as(free.user.id).post("/api/me/channels/whatsapp/link");
    expect(link.status).toBe(403);
    expect(link.body).toMatchObject({ error: "plan_required" });
    const primary = await as(free.user.id).put("/api/me/channels/primary").send({ provider: "whatsapp" });
    expect(primary.status).toBe(403);
    expect(primary.body).toMatchObject({ error: "plan_required" });

    const trial = await linkedPlayer("trial", "telegram");
    expect((await as(trial.user.id).put("/api/me/channels/primary").send({ provider: "whatsapp" })).status).toBe(200);
  });

  it("buildChannels: planExcluded solo sulla voce WhatsApp del giocatore Free", async () => {
    const free = await linkedPlayer("free");
    const trial = await linkedPlayer("trial");
    const wa = (r: Awaited<ReturnType<typeof buildChannels>>) => r!.channels.find((c) => c.provider === "whatsapp") as { planExcluded?: boolean };
    expect(wa(await buildChannels(free.user.id)).planExcluded).toBe(true);
    expect((await buildChannels(free.user.id))!.channels.filter((c) => (c as { planExcluded?: boolean }).planExcluded)).toHaveLength(1);
    expect(wa(await buildChannels(trial.user.id)).planExcluded).toBeUndefined();
  });

  it("pickChannel, fallbackChannels e resolvePreferredChannel non risolvono mai WhatsApp per il Free", async () => {
    const input = {
      role: "player" as const,
      user: { email: "a@b.it", emailVerifiedAt: null, phoneE164: null, phoneVerifiedAt: null },
      links: [
        { provider: "whatsapp" as const, status: "active" as const, isPrimary: true, chatId: "+393331112222", externalUserId: "+393331112222" },
        { provider: "telegram" as const, status: "active" as const, isPrimary: false, chatId: "1", externalUserId: "1" },
      ],
    };
    expect(pickChannel(input)).toMatchObject({ channel: "whatsapp" });
    expect(pickChannel({ ...input, noWhatsApp: true }).channel).not.toBe("whatsapp");
    expect(fallbackChannels({ ...input, noWhatsApp: true }, []).map((c) => c.channel)).toEqual(["telegram"]);

    const free = await linkedPlayer("free", "whatsapp");
    expect((await resolvePreferredChannel({ userId: free.user.id })).channel).not.toBe("whatsapp");
    const paid = await linkedPlayer("paid", "whatsapp");
    expect((await resolvePreferredChannel({ userId: paid.user.id })).channel).toBe("whatsapp");
  });
});

describe("servizio del gestore scaduto", () => {
  async function gestore(state: "trial" | "expired") {
    const s = await world.structure();
    await db.update(schema.structures).set({ serviceState: state }).where(eq(schema.structures.id, s.id));
    const phone = phoneNo();
    const tgId = String(Math.floor(1e9 + Math.random() * 8e9));
    await db.insert(schema.channelLinks).values([
      { userId: s.gestoreId, provider: "whatsapp", externalUserId: phone, chatId: phone },
      { userId: s.gestoreId, provider: "telegram", externalUserId: tgId, chatId: tgId },
    ]);
    return { s, phone, tgId };
  }

  it("WhatsApp e Telegram: testo fisso, senza agente; con la struttura in prova passa all'agente", async () => {
    const g = await gestore("expired");
    await waText(g.phone, "ciao");
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === g.phone).map((m) => m.text)).toEqual([copyText.gestoreExpiredChat]));
    await tgText(g.tgId, "ciao");
    await wait(() => expect(sent.telegram.filter((m) => m.chatId === g.tgId).map((m) => m.text)).toEqual([copyText.gestoreExpiredChat]));
    expect(handler).not.toHaveBeenCalled();

    const ok = await gestore("trial");
    await waText(ok.phone, "ciao");
    await wait(() => expect(handler).toHaveBeenCalledTimes(1));
  });
});
