import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { app, checkFor, closeDb, db, sent, slot, World } from "./helpers";
import { candidatesOf, search } from "../domain/helpers";
import { answerCheck } from "../../src/domain";

vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

const world = new World();
afterAll(async () => {
  await world.cleanup();
  await closeDb();
});

/** Structure with `n` fields of the same format, a searching player and the gestore's linked channels. */
async function scenario(n: number, day: number) {
  const s = await world.structure();
  const fields = [];
  for (let i = 0; i < n; i++) fields.push(await world.field(s.id, { name: `Campo ${i + 1} ${"x".repeat(i === 0 ? 30 : 0)}`.trim() }));
  const p = await world.player({ order: fields.map((f) => f.id), auto: true });
  const start = slot(day);
  await search(p.id, start);
  const check = (await checkFor(fields[0]!.id, start))!;
  const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
  const tgId = String(Math.floor(1e9 + Math.random() * 8e9));
  await db.insert(schema.channelLinks).values([
    { userId: s.gestoreId, provider: "whatsapp", externalUserId: phone },
    { userId: s.gestoreId, provider: "telegram", externalUserId: tgId, chatId: tgId },
  ]);
  return { s, fields, check, phone, tgId, start };
}

const wa = (from: string, id: string) =>
  request(app)
    .post("/webhooks/telnyx-whatsapp")
    .set("Content-Type", "application/json")
    .send(
      JSON.stringify({
        data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from, type: "interactive", interactive: { button_reply: { id } } }] } },
      }),
    );

const tg = (from: string, data: string) =>
  request(app)
    .post("/webhooks/telegram")
    .set("X-Telegram-Bot-Api-Secret-Token", env.TELEGRAM_WEBHOOK_SECRET!)
    .send({
      update_id: Math.floor(Math.random() * 2e9),
      callback_query: { id: randomUUID(), data, from: { id: Number(from) }, message: { message_id: 1, chat: { id: Number(from), type: "private" } } },
    });

env.TELEGRAM_WEBHOOK_SECRET = "tg-secret-test";

describe("webhook: scelta del campo dopo il sì (Trello #47)", () => {
  it("WhatsApp: sì con 2 campi manda i bottoni, la scelta registra, la scelta ripetuta non scade", async () => {
    const x = await scenario(2, 40);
    expect((await wa(x.phone, `chk:${x.check.id}:y`)).status).toBe(200);
    await vi.waitFor(() => expect(sent.whatsapp.find((m) => m.text.startsWith("Quale campo è libero?"))).toBeTruthy());
    const msg = sent.whatsapp.find((m) => m.text.startsWith("Quale campo è libero?"))!;
    expect(msg.list).toBeUndefined();
    expect(msg.buttons!.map((b) => b.id)).toEqual([`chf:${x.check.id}:1`, `chf:${x.check.id}:2`]);
    expect(msg.buttons![0]!.title.length).toBeLessThanOrEqual(20);

    await wa(x.phone, `chf:${x.check.id}:2`);
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text === "Risposta registrata.")).toBe(true));
    const after = await checkFor(x.fields[0]!.id, x.start);
    expect(after).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: x.fields[1]!.id });
  });

  it("WhatsApp: oltre 3 campi usa la lista", async () => {
    const x = await scenario(4, 41);
    await wa(x.phone, `chk:${x.check.id}:y`);
    await vi.waitFor(() => expect(sent.whatsapp.find((m) => m.list)).toBeTruthy());
    const msg = sent.whatsapp.find((m) => m.list)!;
    expect(msg.list).toBe("Scegli il campo");
    expect(msg.buttons).toHaveLength(4);
    expect(msg.buttons!.every((r) => r.title.length <= 24)).toBe(true);
  });

  it("WhatsApp: campo non più disponibile -> avviso e scelte rimaste", async () => {
    const x = await scenario(3, 42);
    await answerCheck({ checkId: x.check.id, answer: "yes", actor: { userId: x.s.gestoreId, role: "gestore", channel: "pwa" } });
    const cands = await candidatesOf(x.check.id);
    // un campo viene lasciato cadere: la sua scelta e' obsoleta
    await db
      .update(schema.availabilityCheckFields)
      .set({ droppedAt: new Date(), droppedReason: "test" })
      .where(and(eq(schema.availabilityCheckFields.checkId, x.check.id), eq(schema.availabilityCheckFields.fieldId, cands[2]!.fieldId)));
    await wa(x.phone, `chf:${x.check.id}:3`);
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text === "Quel campo non è più disponibile.")).toBe(true));
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Quale campo è libero?") && m.buttons?.length === 2)).toBe(true));
  });

  it("Telegram: sì con 2 campi manda un bottone per riga, la scelta registra", async () => {
    const x = await scenario(2, 43);
    expect((await tg(x.tgId, `chk:${x.check.id}:y`)).status).toBe(200);
    await vi.waitFor(() => expect(sent.telegram.find((m) => m.text.startsWith("Quale campo è libero?"))).toBeTruthy());
    const kb = sent.telegram.find((m) => m.text.startsWith("Quale campo è libero?"))!.keyboard!;
    expect(kb).toHaveLength(2);
    expect(kb.map((r) => r[0]!.callback_data)).toEqual([`chf:${x.check.id}:1`, `chf:${x.check.id}:2`]);
    expect(kb.every((r) => Buffer.byteLength(r[0]!.callback_data) <= 64)).toBe(true);

    await tg(x.tgId, `chf:${x.check.id}:1`);
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text === "Risposta registrata.")).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: x.fields[0]!.id });
  });

  it("scelta su un vecchio messaggio dopo che la verifica è stata chiusa con un altro campo: non più attiva", async () => {
    const x = await scenario(2, 45);
    await answerCheck({ checkId: x.check.id, answer: "yes", fieldId: x.fields[0]!.id, actor: { userId: x.s.gestoreId, role: "gestore", channel: "pwa" } });
    await tg(x.tgId, `chf:${x.check.id}:2`);
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text === "Verifica non più attiva.")).toBe(true));
    expect(sent.telegram.some((m) => m.text === "Risposta registrata.")).toBe(false);
  });

  it("WhatsApp: oltre 10 campi niente lista, un testo col link all'app; il tap su una riga della lista (list_reply) arriva al handler", async () => {
    const x = await scenario(11, 46);
    await wa(x.phone, `chk:${x.check.id}:y`);
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.includes(`/gestore/calendario?verifica=${x.check.id}`))).toBe(true));
    expect(sent.whatsapp.some((m) => m.list)).toBe(false);

    await request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from: x.phone, type: "interactive", interactive: { type: "list_reply", list_reply: { id: `chf:${x.check.id}:3`, title: "Campo 3" } } }] } } }));
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text === "Risposta registrata.")).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: (await candidatesOf(x.check.id)).find((c) => c.ord === 3)!.fieldId });
  });

  it("verifica non più attiva: risposta dedicata", async () => {
    const x = await scenario(2, 44);
    await answerCheck({ checkId: x.check.id, answer: "no", actor: { userId: x.s.gestoreId, role: "gestore", channel: "pwa" } });
    await tg(x.tgId, `chf:${x.check.id}:1`);
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text === "Verifica non più attiva.")).toBe(true));
  });
});
