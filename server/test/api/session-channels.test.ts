import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { app, checkFor, closeDb, db, slot, World } from "./helpers";
import { search } from "../domain/helpers";

vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

const world = new World();
afterAll(async () => {
  await world.cleanup();
  await closeDb();
});
env.TELEGRAM_WEBHOOK_SECRET = "tg-secret-test";

async function scenario(day: number) {
  const s = await world.structure();
  const f1 = await world.field(s.id);
  const f2 = await world.field(s.id);
  const p = await world.player({ order: [f1.id, f2.id], auto: true });
  const start = slot(day);
  await search(p.id, start);
  const check = (await checkFor(f1.id, start))!;
  const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
  const tgId = String(Math.floor(1e9 + Math.random() * 8e9));
  await db.insert(schema.channelLinks).values([
    { userId: s.gestoreId, provider: "whatsapp", externalUserId: phone },
    { userId: s.gestoreId, provider: "telegram", externalUserId: tgId, chatId: tgId },
  ]);
  return { s, check, phone, tgId };
}
const sessionsOf = (userId: string) => db.select().from(schema.agentSessions).where(eq(schema.agentSessions.userId, userId));
const waitFor5 = <T,>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 5000, interval: 25 });

describe("sessioni sui canali: tocchi sui bottoni", () => {
  it("WhatsApp: il bottone conta come messaggio ricevuto e risposta, nella sessione del gestore", async () => {
    const x = await scenario(61);
    await request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from: x.phone, type: "interactive", interactive: { button_reply: { id: `chk:${x.check.id}:y` } } }] } } }));
    await waitFor5(async () => {
      const [s, ...rest] = await sessionsOf(x.s.gestoreId);
      expect(rest).toHaveLength(0);
      expect(s).toMatchObject({ kind: "chat", channel: "whatsapp", actorRole: "gestore", messagesIn: 1, messagesOut: 1, structureId: x.s.id });
    });
  });

  it("Telegram: il callback gira nella sessione del gestore (conteggi e consumi)", async () => {
    const x = await scenario(62);
    await request(app)
      .post("/webhooks/telegram")
      .set("X-Telegram-Bot-Api-Secret-Token", env.TELEGRAM_WEBHOOK_SECRET!)
      .send({ update_id: Math.floor(Math.random() * 2e9), callback_query: { id: randomUUID(), data: `chk:${x.check.id}:y`, from: { id: Number(x.tgId) }, message: { message_id: 1, chat: { id: Number(x.tgId), type: "private" } } } });
    await waitFor5(async () => {
      const [s, ...rest] = await sessionsOf(x.s.gestoreId);
      expect(rest).toHaveLength(0);
      expect(s).toMatchObject({ channel: "telegram", messagesIn: 1, messagesOut: 1 });
    });
  });
});
