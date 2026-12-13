import { randomUUID } from "node:crypto";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { maintenanceCopy } from "../../src/agent/copy";
import { setInboundTextHandler } from "../../src/channels/inbound";
import { getVoiceContext } from "../../src/channels/voice-context";
import { setMaintenance } from "../../src/domain/maintenance";
import { onAnswered, onInitiated } from "../../src/routes/webhooks/telnyx-voice";
import { app, checkFor, closeDb, db, sent, slot, World } from "./helpers";
import { search } from "../domain/helpers";

const world = new World();
const copyText = maintenanceCopy();
vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

const originalEnv = { ...env };
const handler = vi.fn(async () => ({ text: "risposta dell'agente" }));

beforeAll(() => {
  env.TELEGRAM_WEBHOOK_SECRET = "tg-secret-test";
  setInboundTextHandler(handler);
});
afterEach(() => {
  setMaintenance({ player: false, gestore: false });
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
const tgText = (tgId: string, text: string) =>
  request(app)
    .post("/webhooks/telegram")
    .set("X-Telegram-Bot-Api-Secret-Token", "tg-secret-test")
    .send({ update_id: Math.floor(Math.random() * 2e9), message: { text, chat: { id: Number(tgId), type: "private" }, from: { id: Number(tgId) } } });
const wait = <T,>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 5000, interval: 25 });

async function linked(role: "gestore" | "player", day: number) {
  const s = await world.structure();
  const user = role === "gestore" ? { id: s.gestoreId } : await world.player({});
  const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
  const tgId = String(Math.floor(1e9 + Math.random() * 8e9));
  await db.insert(schema.channelLinks).values([
    { userId: user.id, provider: "whatsapp", externalUserId: phone },
    { userId: user.id, provider: "telegram", externalUserId: tgId, chatId: tgId },
  ]);
  return { s, user, phone, tgId, day };
}

describe("manutenzione: canali di chat", () => {
  it("WhatsApp: il gestore in manutenzione riceve il testo fisso, senza agente; il giocatore no", async () => {
    const g = await linked("gestore", 70);
    setMaintenance({ player: false, gestore: true });
    await waText(g.phone, "ciao");
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === g.phone).map((m) => m.text)).toEqual([copyText.chat.gestore]));
    expect(handler).not.toHaveBeenCalled();

    const p = await linked("player", 71);
    await waText(p.phone, "ciao");
    await wait(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(sent.whatsapp.some((m) => m.to === p.phone && m.text === copyText.chat.player)).toBe(false);
  });

  it("WhatsApp: un tocco sul bottone non esegue la verifica", async () => {
    const g = await linked("gestore", 72);
    const start = slot(72);
    const f = await world.field(g.s.id);
    const p = await world.player({ order: [f.id], auto: true });
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    setMaintenance({ player: false, gestore: true });
    await telnyxPost("/webhooks/telnyx-whatsapp", "whatsapp.messages", { messages: [{ id: randomUUID(), from: g.phone, type: "interactive", interactive: { button_reply: { id: `chk:${check.id}:y` } } }] });
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === g.phone).map((m) => m.text)).toEqual([copyText.chat.gestore]));
    const [after] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id));
    expect(after?.answer).toBeNull();
  });

  it("WhatsApp: un mittente sconosciuto riceve il testo del giocatore solo con la manutenzione del giocatore", async () => {
    const phone = `+39334${Math.floor(1000000 + Math.random() * 8999999)}`;
    setMaintenance({ player: true, gestore: false });
    await waText(phone, "ciao");
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === phone).map((m) => m.text)).toEqual([copyText.chat.player]));
    const other = `+39334${Math.floor(1000000 + Math.random() * 8999999)}`;
    setMaintenance({ player: false, gestore: true });
    await waText(other, "ciao");
    await wait(() => expect(sent.whatsapp.filter((m) => m.to === other)).toHaveLength(1));
    expect(sent.whatsapp.find((m) => m.to === other)!.text).not.toBe(copyText.chat.player);
  });

  it("Telegram: testo e callback del ruolo in manutenzione ricevono il testo fisso; lo sconosciuto quello del giocatore", async () => {
    const g = await linked("gestore", 73);
    setMaintenance({ player: true, gestore: true });
    await tgText(g.tgId, "/start");
    await wait(() => expect(sent.telegram.filter((m) => m.chatId === g.tgId).map((m) => m.text)).toEqual([copyText.chat.gestore]));
    await request(app)
      .post("/webhooks/telegram")
      .set("X-Telegram-Bot-Api-Secret-Token", "tg-secret-test")
      .send({ update_id: Math.floor(Math.random() * 2e9), callback_query: { id: randomUUID(), data: `chk:${randomUUID()}:y`, from: { id: Number(g.tgId) }, message: { message_id: 1, chat: { id: Number(g.tgId), type: "private" } } } });
    await wait(() => expect(sent.telegram.filter((m) => m.chatId === g.tgId)).toHaveLength(2));
    expect(sent.telegram.filter((m) => m.chatId === g.tgId).every((m) => m.text === copyText.chat.gestore)).toBe(true);
    const unknown = String(Math.floor(1e9 + Math.random() * 8e9));
    await tgText(unknown, "ciao");
    await wait(() => expect(sent.telegram.filter((m) => m.chatId === unknown).map((m) => m.text)).toEqual([copyText.chat.player]));
    expect(handler).not.toHaveBeenCalled();
  });

  it("onInboundText e' una rete di sicurezza: con il ruolo fermo non chiama il gestore del testo", async () => {
    const { onInboundText } = await import("../../src/channels/inbound");
    setMaintenance({ player: true, gestore: false });
    const r = await onInboundText({ channel: "telegram", user: { id: randomUUID(), role: "player" }, externalKey: "x", text: "ciao" });
    expect(r).toEqual({ text: copyText.chat.player });
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("manutenzione: voce", () => {
  async function inbound() {
    env.VOICE_ENGINE = "elevenlabs";
    env.ELEVENLABS_SIP_URI = "sip:+390000000001@sip.rtc.elevenlabs.io:5060;transport=tcp";
    const caller = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    env.TELNYX_INBOUND_WHITELIST = caller;
    const callControlId = `v3:${randomUUID()}`;
    await onInitiated({ call_control_id: callControlId, direction: "incoming", connection_id: env.TELNYX_VOICE_APP_ID, from: caller, to: env.TELNYX_INBOUND_NUMBER });
    return callControlId;
  }

  it("risponde, dice il testo fisso e a fine messaggio chiude, senza trasferire all'agente", async () => {
    setMaintenance({ player: false, gestore: true });
    const callControlId = await inbound();
    expect(sent.answers).toEqual([callControlId]);
    expect((await getVoiceContext(callControlId))?.maintenance).toBe(true);
    expect((await getVoiceContext(callControlId))?.assistantVariables).toBeUndefined();
    await onAnswered({ call_control_id: callControlId });
    expect(sent.transfers).toHaveLength(0);
    expect(sent.speaks).toEqual([{ callControlId, text: copyText.voice }]);
    expect(sent.hangups).toHaveLength(0);
    const r = await telnyxPost("/webhooks/telnyx/voice/inbound", "call.speak.ended", { call_control_id: callControlId });
    expect(r.status).toBe(200);
    await wait(() => expect(sent.hangups).toEqual([callControlId]));
  });

  it("senza manutenzione trasferisce come sempre", async () => {
    const callControlId = await inbound();
    await onAnswered({ call_control_id: callControlId });
    expect(sent.speaks).toHaveLength(0);
    expect(sent.transfers).toHaveLength(1);
    await telnyxPost("/webhooks/telnyx/voice/inbound", "call.speak.ended", { call_control_id: callControlId });
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.hangups).toHaveLength(0);
  });
});
