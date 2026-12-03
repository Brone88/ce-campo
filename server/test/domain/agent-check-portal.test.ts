/** Trello #104 phase 1 (D): the saved «No» of the portal chat never retracts a yes; WhatsApp and a written «no» still can. */
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatAction, ChatWidget } from "@cecampo/shared";
import { World, checkFor, closeDb, db, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./helpers";
import { env } from "../../src/config/env";
import { moveCheckSlot } from "./check-fixtures";
import { app, sent } from "../api/helpers";
import { handleTurn, type TurnResult } from "../../src/agent";
import { answerCheck } from "../../src/domain";
import { setOpenAIClient } from "../../src/metering/providers/openai";

vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));
env.TELEGRAM_WEBHOOK_SECRET = "tg-secret-test";

const STALE = "Questa azione non è più disponibile.";

type Step = (params: { input: unknown }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

function fakeOpenAI(script: Step[]) {
  let n = 0;
  setOpenAIClient({
    conversations: {
      create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }),
      items: { create: async () => ({ data: [], first_id: `item_${++n}` }) },
    },
    responses: {
      create: async (params: { input: unknown }) => {
        const step = script.shift();
        if (!step) throw new Error("fake model: script exhausted");
        const r = step(params);
        return {
          id: `resp_fake_${Math.random().toString(36).slice(2, 10)}`,
          output: (r.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${++n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
          output_text: r.text ?? "",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
}

const actionsOf = (w: ChatWidget): ChatAction[] => {
  switch (w.type) {
    case "actions":
    case "transcript":
    case "interval_picker":
      return w.actions;
    case "result_card":
      return w.actions ?? [];
    default:
      return [];
  }
};
const allActions = (r: TurnResult) => r.messages.flatMap((m) => m.widgets.flatMap(actionsOf));
const hasPicker = (r: TurnResult) => r.messages.some((m) => m.widgets.some((x) => x.type === "interval_picker"));
const find = (r: TurnResult, label: string) => {
  const a = allActions(r).find((x) => x.label === label);
  if (!a) throw new Error(`action "${label}" not found in ${JSON.stringify(allActions(r).map((x) => x.label))}`);
  return a;
};

describe.skipIf(!hasDb)("chat buttons on checks and the safe «no» (Trello #104 phase 1)", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    setOpenAIClient(null);
    await w.cleanup();
    await closeDb();
  });

  let day = 500;
  /** A structure with two fields, a check wanting both, and the gestore's chat showing its buttons on `channel`. */
  async function scenario(channel: "pwa" | "whatsapp" | "telegram") {
    const s = await w.structure();
    const a = await w.field(s.id);
    const b = await w.field(s.id);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(day++);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const key = `k-${check.id}`;
    const say = (text: string) => handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: { text } });
    const click = (actionId: string, input?: { from: string; to: string; reason: "external" }) =>
      handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: { actionId, ...(input ? { input } : {}) } });
    fakeOpenAI([() => ({ calls: [{ name: "list_pending_checks", args: {} }] }), () => ({ text: "Ecco." })]);
    const listed = await say("verifiche");
    const state = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    const interval = { from: check.startAt.toISOString(), to: check.endAt.toISOString(), reason: "external" as const };
    return { s, a, check, say, click, listed, state, actor, interval, key };
  }

  it("pwa: «No, occupato» before any yes opens the picker and its button answers", async () => {
    const x = await scenario("pwa");
    const r = await x.click(find(x.listed, "No, occupato").id);
    expect(hasPicker(r)).toBe(true);
    const done = await x.click(find(r, "Registra indisponibilità").id, x.interval);
    expect(done.plainText.length).toBeGreaterThan(0);
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
  });

  it("pwa: «No, occupato» after a yes pending its field is stale: no picker, the yes stays", async () => {
    const x = await scenario("pwa");
    await answerCheck({ checkId: x.check.id, answer: "yes", actor: x.actor });
    const r = await x.click(find(x.listed, "No, occupato").id);
    expect(hasPicker(r)).toBe(false);
    expect(r.plainText).toContain(STALE);
    expect(await x.state()).toMatchObject({ status: "CHECKING" });
    expect((await x.state()).yesAt).not.toBeNull();
  });

  it("pwa: a picker opened before the yes and confirmed after it is refused", async () => {
    const x = await scenario("pwa");
    const r = await x.click(find(x.listed, "No, occupato").id);
    expect(hasPicker(r)).toBe(true);
    await answerCheck({ checkId: x.check.id, answer: "yes", actor: x.actor });
    const refused = await x.click(find(r, "Registra indisponibilità").id, x.interval);
    expect(refused.plainText).toContain(STALE);
    const st = await x.state();
    expect(st.status).toBe("CHECKING");
    expect(st.yesAt).not.toBeNull();
  });

  it("pwa: a written «no» after a yes is a deliberate retraction: the picker carries it and answers", async () => {
    const x = await scenario("pwa");
    await answerCheck({ checkId: x.check.id, answer: "yes", actor: x.actor });
    fakeOpenAI([() => ({ calls: [{ name: "answer_check", args: { check_id: x.check.id, answer: "no" } }] }), () => ({ text: "Dimmi l'intervallo." })]);
    const r = await x.say("no, in realtà è occupato");
    expect(hasPicker(r)).toBe(true);
    await x.click(find(r, "Registra indisponibilità").id, x.interval);
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
  });

  it("pwa: a written «no» before any yes opens a picker without the flag: a yes that arrives later wins", async () => {
    const x = await scenario("pwa");
    fakeOpenAI([() => ({ calls: [{ name: "answer_check", args: { check_id: x.check.id, answer: "no" } }] }), () => ({ text: "Dimmi l'intervallo." })]);
    const r = await x.say("no, è occupato");
    expect(hasPicker(r)).toBe(true);
    await answerCheck({ checkId: x.check.id, answer: "yes", actor: x.actor });
    const refused = await x.click(find(r, "Registra indisponibilità").id, x.interval);
    expect(refused.plainText).toContain(STALE);
    expect((await x.state()).status).toBe("CHECKING");
    expect((await x.state()).yesAt).not.toBeNull();
  });

  it("whatsapp is unchanged: the old «No» still opens the picker after a yes and retracts it", async () => {
    const x = await scenario("whatsapp");
    await answerCheck({ checkId: x.check.id, answer: "yes", actor: x.actor });
    const r = await x.click(find(x.listed, "No, occupato").id);
    expect(hasPicker(r)).toBe(true);
    await x.click(find(r, "Registra indisponibilità").id, x.interval);
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
  });

  it("telegram is unchanged too: the old «No» still opens the picker after a yes and retracts it", async () => {
    const x = await scenario("telegram");
    await answerCheck({ checkId: x.check.id, answer: "yes", actor: x.actor });
    const r = await x.click(find(x.listed, "No, occupato").id);
    expect(hasPicker(r)).toBe(true);
    await x.click(find(r, "Registra indisponibilità").id, x.interval);
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
  });

  describe("old WhatsApp / Telegram «No» buttons (webhooks)", () => {
    const wa = (from: string, id: string) =>
      request(app)
        .post("/webhooks/telnyx-whatsapp")
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from, type: "interactive", interactive: { button_reply: { id } } }] } } }));
    const tg = (from: string, data: string) =>
      request(app)
        .post("/webhooks/telegram")
        .set("X-Telegram-Bot-Api-Secret-Token", env.TELEGRAM_WEBHOOK_SECRET!)
        .send({ update_id: Math.floor(Math.random() * 2e9), callback_query: { id: randomUUID(), data, from: { id: Number(from) }, message: { message_id: 1, chat: { id: Number(from), type: "private" } } } });

    async function linked() {
      const s = await w.structure();
      const a = await w.field(s.id);
      const b = await w.field(s.id);
      const p = await w.player({ order: [a.id, b.id] });
      const start = slot(day++);
      await search(p.id, start);
      const check = (await checkFor(a.id, start))!;
      const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
      const tgId = String(Math.floor(1e9 + Math.random() * 8e9));
      await db.insert(schema.channelLinks).values([
        { userId: s.gestoreId, provider: "whatsapp", externalUserId: phone },
        { userId: s.gestoreId, provider: "telegram", externalUserId: tgId, chatId: tgId },
      ]);
      const state = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
      const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
      return { s, check, phone, tgId, state, actor };
    }

    it.each(["whatsapp", "telegram"] as const)("%s: an old «No» after a pending yes still retracts it", async (channel) => {
      const x = await linked();
      await answerCheck({ checkId: x.check.id, answer: "yes", actor: x.actor });
      expect((await x.state()).yesAt).not.toBeNull();
      if (channel === "whatsapp") await wa(x.phone, `chk:${x.check.id}:n`);
      else await tg(x.tgId, `chk:${x.check.id}:n`);
      await vi.waitFor(async () => expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" }), { timeout: 5000, interval: 25 });
    });

    it.each(["whatsapp", "telegram"] as const)("control: %s: the same moved fixture with the slot still ahead, an old «No» is applied", async (channel) => {
      const x = await linked();
      await moveCheckSlot(x.check.id, new Date(Date.now() + 3_600_000));
      if (channel === "whatsapp") await wa(x.phone, `chk:${x.check.id}:n`);
      else await tg(x.tgId, `chk:${x.check.id}:n`);
      await vi.waitFor(async () => expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" }), { timeout: 5000, interval: 25 });
      expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, x.s.id))).length).toBeGreaterThan(0);
    });

    it.each(["whatsapp", "telegram"] as const)("%s: an old «No» on a started slot is stale and changes nothing", async (channel) => {
      const x = await linked();
      await moveCheckSlot(x.check.id, new Date(Date.now() - 1000));
      const before = await x.state();
      if (channel === "whatsapp") await wa(x.phone, `chk:${x.check.id}:n`);
      else await tg(x.tgId, `chk:${x.check.id}:n`);
      await vi.waitFor(
        () => {
          const list = channel === "whatsapp" ? sent.whatsapp.filter((m) => m.to.includes(x.phone.replace("+", ""))) : sent.telegram.filter((m) => m.chatId === x.tgId);
          expect(list.some((m) => m.text === "Verifica non più attiva.")).toBe(true);
        },
        { timeout: 5000, interval: 25 },
      );
      expect(await x.state()).toEqual(before);
      expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, x.s.id))).toHaveLength(0);
    });
  });
});
