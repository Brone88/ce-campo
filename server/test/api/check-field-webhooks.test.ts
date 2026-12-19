import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { app, checkFor, closeDb, db, sent, slot, World } from "./helpers";
import { failNext } from "../fakes/providers";
import { bookingOfSearch, candidatesOf, delegate, outbox, search } from "../domain/helpers";
import { processRow } from "../../src/channels/dispatcher";
import { resolveGestoreMoveTap } from "../../src/channels/template-taps";
import { answerCheck, requestMove, setDomainConfig } from "../../src/domain";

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

/** Tap su un bottone di template (formato `button.payload`, non `interactive.button_reply`). */
const waTemplateTap = (from: string, payload: string, text: string) =>
  request(app)
    .post("/webhooks/telnyx-whatsapp")
    .set("Content-Type", "application/json")
    .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from, type: "button", button: { payload, text } }] } } }));

const tg = (from: string, data: string) =>
  request(app)
    .post("/webhooks/telegram")
    .set("X-Telegram-Bot-Api-Secret-Token", env.TELEGRAM_WEBHOOK_SECRET!)
    .send({
      update_id: Math.floor(Math.random() * 2e9),
      callback_query: { id: randomUUID(), data, from: { id: Number(from) }, message: { message_id: 1, chat: { id: Number(from), type: "private" } } },
    });

env.TELEGRAM_WEBHOOK_SECRET = "tg-secret-test";

/** Le risposte ai webhook sono asincrone: sotto carico servono piu' dei 1000 ms predefiniti. */
const waitFor5 = <T,>(fn: () => T | Promise<T>, opts: { timeout?: number; interval?: number } = {}) => vi.waitFor(fn, { timeout: 5000, interval: 25, ...opts });

describe("webhook: scelta del campo dopo il sì (Trello #47)", () => {
  it("WhatsApp: il quick reply di un template risponde alla verifica", async () => {
    const x = await scenario(2, 40);
    expect((await waTemplateTap(x.phone, `chk:${x.check.id}:y`, "Sì, libero")).status).toBe(200);
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Quale campo è libero?"))).toBe(true));
  });
  it("WhatsApp: sì con 2 campi manda i bottoni, la scelta registra, la scelta ripetuta non scade", async () => {
    const x = await scenario(2, 40);
    expect((await wa(x.phone, `chk:${x.check.id}:y`)).status).toBe(200);
    await waitFor5(() => expect(sent.whatsapp.find((m) => m.text.startsWith("Quale campo è libero?"))).toBeTruthy());
    const msg = sent.whatsapp.find((m) => m.text.startsWith("Quale campo è libero?"))!;
    expect(msg.list).toBeUndefined();
    expect(msg.buttons!.map((b) => b.id)).toEqual([`chf:${x.check.id}:1`, `chf:${x.check.id}:2`]);
    expect(msg.buttons![0]!.title.length).toBeLessThanOrEqual(20);

    await wa(x.phone, `chf:${x.check.id}:2`);
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    const after = await checkFor(x.fields[0]!.id, x.start);
    expect(after).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: x.fields[1]!.id });
    // the yes booked the player's first choice: the reply IS the booking notice, without buttons
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[1]!.id));
    const reply = sent.whatsapp.find((m) => m.text.startsWith("Prenotazione effettuata") && m.text.includes(`#${b!.code}`))!;
    expect(reply).toBeTruthy();
    expect(reply.text).toContain(`#${b!.code}`);
    expect(reply.buttons ?? []).toEqual([]);
    expect(reply.text).toContain("Se devi segnalare una variazione scrivimelo.");
    expect(await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, b!.id), eq(schema.notificationsOutbox.kind, "booking.notice")))).toHaveLength(0);
  });

  it("WhatsApp: se la risposta con l'avviso non parte, il gestore riceve comunque il booking.notice normale", async () => {
    const x = await scenario(1, 52);
    failNext.whatsapp = new Error("provider down");
    await wa(x.phone, `chk:${x.check.id}:y`);
    const [b] = await waitFor5(async () => {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[0]!.id));
      expect(rows).toHaveLength(1);
      return rows;
    });
    await waitFor5(async () => {
      const n = await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, b!.id), eq(schema.notificationsOutbox.kind, "booking.notice")));
      expect(n).toHaveLength(1);
    });
  });

  it("Telegram: se la risposta con l'avviso non parte, il gestore riceve comunque il booking.notice normale", async () => {
    const x = await scenario(1, 53);
    failNext.telegram = new Error("provider down");
    await tg(x.tgId, `chk:${x.check.id}:y`);
    const [b] = await waitFor5(async () => {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[0]!.id));
      expect(rows).toHaveLength(1);
      return rows;
    });
    await waitFor5(async () => {
      const n = await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, b!.id), eq(schema.notificationsOutbox.kind, "booking.notice")));
      expect(n).toHaveLength(1);
    });
  });

  it("WhatsApp e Telegram: un sì con un solo campo prenota e risponde con l'avviso senza bottoni", async () => {
    const x = await scenario(1, 49);
    await wa(x.phone, `chk:${x.check.id}:y`);
    const [b] = await waitFor5(async () => {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[0]!.id));
      expect(rows).toHaveLength(1);
      return rows;
    });
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Prenotazione effettuata") && !m.buttons?.length)).toBe(true));
    // a repeated tap on the old message (new webhook id) gets the confirmation again
    await wa(x.phone, `chk:${x.check.id}:y`);
    await waitFor5(() => expect(sent.whatsapp.filter((m) => m.text.startsWith("Prenotazione effettuata") && !m.buttons?.length)).toHaveLength(2));
    // Telegram: same text, no inline button
    await tg(x.tgId, `chk:${x.check.id}:y`);
    await waitFor5(() => expect(sent.telegram.some((m) => m.text.startsWith("Prenotazione effettuata") && !m.keyboard)).toBe(true));
  });

  it("WhatsApp: oltre 3 campi usa la lista", async () => {
    const x = await scenario(4, 41);
    await wa(x.phone, `chk:${x.check.id}:y`);
    await waitFor5(() => expect(sent.whatsapp.find((m) => m.list)).toBeTruthy());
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
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text === "Quel campo non è più disponibile.")).toBe(true));
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Quale campo è libero?") && m.buttons?.length === 2)).toBe(true));
  });

  it("Telegram: sì con 2 campi manda un bottone per riga, la scelta registra", async () => {
    const x = await scenario(2, 43);
    expect((await tg(x.tgId, `chk:${x.check.id}:y`)).status).toBe(200);
    await waitFor5(() => expect(sent.telegram.find((m) => m.text.startsWith("Quale campo è libero?"))).toBeTruthy());
    const kb = sent.telegram.find((m) => m.text.startsWith("Quale campo è libero?"))!.keyboard!;
    expect(kb).toHaveLength(2);
    expect(kb.map((r) => r[0]!.callback_data)).toEqual([`chf:${x.check.id}:1`, `chf:${x.check.id}:2`]);
    expect(kb.every((r) => Buffer.byteLength(r[0]!.callback_data) <= 64)).toBe(true);

    await tg(x.tgId, `chf:${x.check.id}:1`);
    await waitFor5(() => expect(sent.telegram.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: x.fields[0]!.id });
  });

  it("scelta su un vecchio messaggio dopo che la verifica è stata chiusa con un altro campo: non più attiva", async () => {
    const x = await scenario(2, 45);
    await answerCheck({ checkId: x.check.id, answer: "yes", fieldId: x.fields[0]!.id, actor: { userId: x.s.gestoreId, role: "gestore", channel: "pwa" } });
    await tg(x.tgId, `chf:${x.check.id}:2`);
    await waitFor5(() => expect(sent.telegram.some((m) => m.text === "Verifica non più attiva.")).toBe(true));
    expect(sent.telegram.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(false);
  });

  const waText = (from: string, text: string) =>
    request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from, type: "text", text: { body: text } }] } } }));

  it("WhatsApp: oltre 10 campi è una domanda aperta con i nomi; il nome scritto prenota il campo giusto; un errore di battitura richiede", async () => {
    const x = await scenario(11, 46);
    await wa(x.phone, `chk:${x.check.id}:y`);
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text.includes("Scrivi il nome del campo: "))).toBe(true));
    const q = sent.whatsapp.find((m) => m.text.includes("Scrivi il nome del campo: "))!;
    expect(q.list).toBeUndefined();
    expect(q.buttons).toBeUndefined();
    expect(q.text.startsWith("Quale campo è libero?\n")).toBe(true);
    expect(q.text).toContain("Campo 3");

    await waText(x.phone, "campo"); // matches every field: the choices again
    await waitFor5(() => expect(sent.whatsapp.filter((m) => m.text.includes("Scrivi il nome del campo: ")).length).toBe(2));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "CHECKING" });

    await waText(x.phone, "il campo 3, grazie");
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: x.fields[2]!.id });
  });

  it("WhatsApp: il tap su una riga della lista (list_reply) arriva al handler", async () => {
    const x = await scenario(4, 48);
    await wa(x.phone, `chk:${x.check.id}:y`);
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.list)).toBe(true));
    await request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from: x.phone, type: "interactive", interactive: { type: "list_reply", list_reply: { id: `chf:${x.check.id}:3`, title: "Campo 3" } } }] } } }));
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: (await candidatesOf(x.check.id)).find((c) => c.ord === 3)!.fieldId });
  });

  it("Telegram: il nome scritto prenota il campo", async () => {
    const x = await scenario(2, 49);
    await tg(x.tgId, `chk:${x.check.id}:y`);
    await waitFor5(() => expect(sent.telegram.some((m) => m.text.startsWith("Quale campo è libero?"))).toBe(true));
    await request(app)
      .post("/webhooks/telegram")
      .set("X-Telegram-Bot-Api-Secret-Token", env.TELEGRAM_WEBHOOK_SECRET!)
      .send({ update_id: Math.floor(Math.random() * 2e9), message: { text: "campo 2", chat: { id: Number(x.tgId), type: "private" }, from: { id: Number(x.tgId) } } });
    await waitFor5(() => expect(sent.telegram.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: x.fields[1]!.id });
  });

  it("due verifiche in attesa del campo: il nome vale solo se è di una sola; altrimenti passa all'agente", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: `Alfa ${randomUUID().slice(0, 4)}` });
    const b = await world.field(s.id, { name: `Beta ${randomUUID().slice(0, 4)}` });
    const p = await world.player({ order: [a.id, b.id] });
    const p2 = await world.player({ order: [a.id, b.id] });
    const start1 = slot(50);
    const start2 = slot(51);
    await search(p.id, start1);
    await search(p2.id, start2);
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "whatsapp" as const };
    for (const st of [start1, start2]) await answerCheck({ checkId: (await checkFor(a.id, st))!.id, answer: "yes", actor: { ...actor, channel: "pwa" } });
    // drop Beta from the second check only
    const second = (await checkFor(a.id, start2))!;
    await db.update(schema.availabilityCheckFields).set({ droppedAt: new Date(), droppedReason: "test" }).where(and(eq(schema.availabilityCheckFields.checkId, second.id), eq(schema.availabilityCheckFields.fieldId, b.id)));

    const { answerTypedField } = await import("../../src/routes/webhooks/field-reply");
    expect((await answerTypedField(s.gestoreId, a.name, actor, `wa:txt:${randomUUID()}`, { channel: "whatsapp", externalKey: "x" })).kind).toBe("none"); // Alfa is in both
    expect((await answerTypedField(s.gestoreId, "qualcosa", actor, `wa:txt:${randomUUID()}`, { channel: "whatsapp", externalKey: "x" })).kind).toBe("none");
    expect((await answerTypedField(s.gestoreId, b.name, actor, `wa:txt:${randomUUID()}`, { channel: "whatsapp", externalKey: "x" })).kind).toBe("answered"); // Beta only in the first
    expect(await checkFor(a.id, start1)).toMatchObject({ status: "ANSWERED", fieldId: b.id });
  });

  it("verifica non più attiva: risposta dedicata", async () => {
    const x = await scenario(2, 44);
    await answerCheck({ checkId: x.check.id, answer: "no", actor: { userId: x.s.gestoreId, role: "gestore", channel: "pwa" } });
    await tg(x.tgId, `chf:${x.check.id}:1`);
    await waitFor5(() => expect(sent.telegram.some((m) => m.text === "Verifica non più attiva.")).toBe(true));
  });

  describe("testo scritto dal gestore (answerTypedField)", () => {
    const actorOf = (id: string) => ({ userId: id, role: "gestore" as const, channel: "whatsapp" as const });
    const conv = (externalKey: string) => ({ channel: "whatsapp" as const, externalKey });

    it("un testo che non è un nome di campo va all'agente; un nome con convenevoli vale", async () => {
      const x = await scenario(2, 52);
      await answerCheck({ checkId: x.check.id, answer: "yes", actor: { ...actorOf(x.s.gestoreId), channel: "pwa" } });
      const { answerTypedField } = await import("../../src/routes/webhooks/field-reply");
      for (const t of ["no scusa è occupato", "ok grazie", "👍", ""]) {
        expect((await answerTypedField(x.s.gestoreId, t, actorOf(x.s.gestoreId), `wa:txt:${randomUUID()}`, conv(x.phone))).kind).toBe("none");
      }
      expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "CHECKING" });
      const r = await answerTypedField(x.s.gestoreId, "Il campo 2 grazie", actorOf(x.s.gestoreId), `wa:txt:${randomUUID()}`, conv(x.phone));
      expect(r.kind).toBe("answered");
      expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: x.fields[1]!.id });
    });

    it("una frase di comando non è una risposta sul campo: «sposta la prenotazione sul campo 2», «annulla la prenotazione delle 18» passano all'agente", async () => {
      const x = await scenario(2, 56);
      await answerCheck({ checkId: x.check.id, answer: "yes", actor: { ...actorOf(x.s.gestoreId), channel: "pwa" } });
      const { answerTypedField, looksLikeFieldReply } = await import("../../src/routes/webhooks/field-reply");
      const sentences = ["sposta la prenotazione sul campo 2", "annulla la prenotazione delle 18", "sposta sul campo 2", "annullala, è chiusa", "avvisa il giocatore che il campo 2 è chiuso", "campo 2 domani alle 20", "il campo 2 ma domani"];
      for (const t of sentences) {
        expect(looksLikeFieldReply(t), t).toBe(false);
        expect((await answerTypedField(x.s.gestoreId, t, actorOf(x.s.gestoreId), `wa:txt:${randomUUID()}`, conv(x.phone))).kind, t).toBe("none");
      }
      expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "CHECKING" });
      // solo il nome (o il numero), con al più dei convenevoli, è una risposta
      for (const t of ["campo 2", "Il campo 2 grazie", "campo 2, grazie", "2 per favore"]) expect(looksLikeFieldReply(t), t).toBe(true);
      expect(looksLikeFieldReply("")).toBe(false);
      expect(looksLikeFieldReply("campo 2 ".repeat(8))).toBe(false);
      expect(looksLikeFieldReply("campo 2?")).toBe(false);
      const r = await answerTypedField(x.s.gestoreId, "campo 2", actorOf(x.s.gestoreId), `wa:txt:${randomUUID()}`, conv(x.phone));
      expect(r.kind).toBe("answered");
    });

    it("un nome di campo con parole «da frase» vale: «Campo delle Rose»; la frase di comando con quel nome no", async () => {
      const w2 = new World();
      const s = await w2.structure();
      const f1 = await w2.field(s.id, { name: "Campo delle Rose" });
      const f2 = await w2.field(s.id, { name: "Campo Cancello Nord Est Ovest" });
      const p = await w2.player({ order: [f1.id, f2.id] });
      const start = slot(58);
      await search(p.id, start);
      const check = (await checkFor(f1.id, start))!;
      await answerCheck({ checkId: check.id, answer: "yes", actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
      const { answerTypedField, looksLikeFieldReply } = await import("../../src/routes/webhooks/field-reply");
      expect(looksLikeFieldReply("Campo delle Rose")).toBe(false); // senza i nomi «delle» è una parola da frase
      expect(looksLikeFieldReply("Campo delle Rose", ["Campo delle Rose"])).toBe(true);
      expect(looksLikeFieldReply("il campo Cancello Nord Est Ovest grazie", ["Campo Cancello Nord Est Ovest"])).toBe(true);
      const key = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
      expect((await answerTypedField(s.gestoreId, "sposta la prenotazione sul Campo delle Rose", actorOf(s.gestoreId), `wa:txt:${randomUUID()}`, conv(key))).kind).toBe("none");
      expect(await checkFor(f1.id, start)).toMatchObject({ status: "CHECKING" });
      expect((await answerTypedField(s.gestoreId, "Campo delle Rose", actorOf(s.gestoreId), `wa:txt:${randomUUID()}`, conv(key))).kind).toBe("answered");
      expect(await checkFor(f1.id, start)).toMatchObject({ status: "ANSWERED", fieldId: f1.id });
      await w2.cleanup();
    });

    it("le azioni silenziose (sì/no a un avviso) non sono opzioni numerate: «2» resta la scelta del campo", async () => {
      const w2 = new World();
      const s = await w2.structure();
      const f1 = await w2.field(s.id, { name: "1" });
      const f2 = await w2.field(s.id, { name: "2" });
      const p = await w2.player({ order: [f1.id, f2.id] });
      const start = slot(57);
      await search(p.id, start);
      const check = (await checkFor(f1.id, start))!;
      await answerCheck({ checkId: check.id, answer: "yes", actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
      const key = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
      const { answerTypedField } = await import("../../src/routes/webhooks/field-reply");
      await db.insert(schema.conversations).values({ channel: "whatsapp", externalKey: key, userId: s.gestoreId, role: "gestore", scope: { agent: { last: { options: [{ n: 0, silent: true, yes: true, actionId: "a", label: "Sì, libero" }, { n: 0, silent: true, no: true, actionId: "b", label: "No, occupato" }] } } } });
      expect((await answerTypedField(s.gestoreId, "2", actorOf(s.gestoreId), `wa:txt:${randomUUID()}`, conv(key))).kind).toBe("answered");
      await w2.cleanup();
    });

    it("un campo vero ma che nessuno vuole non si prenota: richiede le scelte", async () => {
      const x = await scenario(3, 53);
      const { answerTypedField } = await import("../../src/routes/webhooks/field-reply");
      const cands = await candidatesOf(x.check.id);
      await db.update(schema.availabilityCheckFields).set({ droppedAt: new Date(), droppedReason: "test" }).where(and(eq(schema.availabilityCheckFields.checkId, x.check.id), eq(schema.availabilityCheckFields.fieldId, cands[2]!.fieldId)));
      await answerCheck({ checkId: x.check.id, answer: "yes", actor: { ...actorOf(x.s.gestoreId), channel: "pwa" } });
      const name = x.fields.find((f) => f.id === cands[2]!.fieldId)!.name;
      const r = await answerTypedField(x.s.gestoreId, name, actorOf(x.s.gestoreId), `wa:txt:${randomUUID()}`, conv(x.phone));
      expect(r.kind).toBe("reask");
      expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "CHECKING" });
    });

    it("un numero secco e il nome intero di un campo «2» anche se in chat restano opzioni vecchie con i numeri (le scelte non hanno piu numeri, D37)", async () => {
      const w2 = new World();
      const s = await w2.structure();
      const f1 = await w2.field(s.id, { name: "1" });
      const f2 = await w2.field(s.id, { name: "2" });
      const p = await w2.player({ order: [f1.id, f2.id] });
      const start = slot(54);
      await search(p.id, start);
      const check = (await checkFor(f1.id, start))!;
      await answerCheck({ checkId: check.id, answer: "yes", actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
      const key = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
      const { answerTypedField } = await import("../../src/routes/webhooks/field-reply");
      await db.insert(schema.conversations).values({ channel: "whatsapp", externalKey: key, userId: s.gestoreId, role: "gestore", scope: { agent: { last: { options: [{ n: 1, actionId: "a", label: "x" }, { n: 2, actionId: "b", label: "y" }] } } } });
      expect((await answerTypedField(s.gestoreId, "2", actorOf(s.gestoreId), `wa:txt:${randomUUID()}`, conv(key))).kind).toBe("answered");
      await w2.cleanup();
    });
  });
});

describe("«Altro» sul bottone di «Che cosa è cambiato?»: niente segnalazione senza motivo (Trello #79)", () => {
  async function booked(day: number) {
    const x = await scenario(1, day);
    await wa(x.phone, `chk:${x.check.id}:y`);
    const [b] = await waitFor5(async () => {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[0]!.id));
      expect(rows).toHaveLength(1);
      return rows;
    }, { timeout: 8000 });
    return { ...x, b: b! };
  }
  const state = async (bookingId: string) => ({
    booking: (await db.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)))[0]!.status,
    conflicts: (await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, bookingId))).length,
  });

  const lastSent = (list: Array<{ to?: string; chatId?: string; text: string }>, to: string) => list.filter((m) => (m.to ?? m.chatId) === to).map((m) => m.text);
  const notesOf = async (externalKey: string) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, externalKey));
    return ((c?.scope as { agent?: { chatNotes?: string[] } } | undefined)?.agent?.chatNotes ?? []) as string[];
  };
  const OTHER_NOTE = (code: string) => `(Il gestore ha scelto "Altro" per la prenotazione #${code} e gli è stato chiesto il motivo e se si può giocare lo stesso: il suo prossimo messaggio risponde. Se non si può giocare usa cancel_booking con reason other e il motivo in details; se si può giocare usa add_booking_note con il motivo. Se non è chiaro, chiediglielo.)`;

  it("WhatsApp: cfr:o non segnala: risposta fissa «Qual è il motivo?» e nota per il modello nella chat; cfr:c segnala come prima", async () => {
    const x = await booked(74);
    expect((await wa(x.phone, `cfr:${x.b.id}:o`)).status).toBe(200);
    await waitFor5(() => expect(lastSent(sent.whatsapp, x.phone)).toContain("Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore."), { timeout: 8000 });
    await waitFor5(async () => expect(await notesOf(x.phone)).toContain(OTHER_NOTE(x.b.code)), { timeout: 8000 });
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });

    // cfr:c non annulla al tocco: conferma con un «sì» scritto, azione silenziosa nella chat del gestore
    await wa(x.phone, `cfr:${x.b.id}:c`);
    await waitFor5(() => expect(lastSent(sent.whatsapp, x.phone)).toContain(`Annullo la prenotazione #${x.b.code}. Motivo per il giocatore: «Chiusura». Dimmi sì per confermare.`), { timeout: 8000 });
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, x.phone));
    const agent = (conv!.scope as { agent: { pending: Record<string, { command: string; args: Record<string, unknown> }>; last?: { options: Array<{ yes?: boolean; silent?: boolean }> } } }).agent;
    expect(Object.values(agent.pending).some((p) => p.command === "conflict_report" && p.args.reason === "closure" && p.args.confirm === true)).toBe(true);
    expect(agent.last?.options).toEqual([expect.objectContaining({ yes: true, silent: true })]);
    // la conferma esplicita (l'azione silenziosa eseguita) annulla
    const { handleTurn } = await import("../../src/agent");
    const actionId = Object.entries(agent.pending).find(([, p]) => p.command === "conflict_report")![0];
    await handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "whatsapp", externalKey: x.phone, input: { actionId } });
    await waitFor5(async () => expect((await state(x.b.id)).conflicts).toBe(1), { timeout: 8000 });
    expect((await state(x.b.id)).booking).toBe("CANCELLED");
    // già annullata: «Prenotazione già annullata.», non lo stale
    await wa(x.phone, `cfr:${x.b.id}:o`);
    await waitFor5(() => expect(lastSent(sent.whatsapp, x.phone)).toContain("Prenotazione già annullata."), { timeout: 8000 });
  });

  /** Messaggio scritto dal gestore (non un tocco). */
  const waText = (from: string, body: string) =>
    request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from, type: "text", text: { body } }] } } }));
  const tgText = (from: string, text: string) =>
    request(app)
      .post("/webhooks/telegram")
      .set("X-Telegram-Bot-Api-Secret-Token", env.TELEGRAM_WEBHOOK_SECRET!)
      .send({ update_id: Math.floor(Math.random() * 2e9), message: { message_id: 7, from: { id: Number(from) }, chat: { id: Number(from), type: "private" }, text } });
  const armedPending = async (key: string) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    return { conv: c!, pending: ((c!.scope as { agent: { pending: Record<string, { command: string; createdAt: string; args: Record<string, unknown> }> } }).agent.pending ?? {}) };
  };
  const armedOn = async (key: string) => Object.entries((await armedPending(key)).pending).find(([, p]) => p.command === "conflict_report" && p.args.confirm === true);

  it("WhatsApp: «sì» scritto dopo cfr:c annulla (nessun modello); oltre 10 minuti scade; un altro avviso al gestore la disarma", async () => {
    const x = await booked(81);
    await wa(x.phone, `cfr:${x.b.id}:c`);
    await waitFor5(async () => expect(await armedOn(x.phone)).toBeTruthy(), { timeout: 8000 });
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
    await waText(x.phone, "sì");
    await waitFor5(async () => expect((await state(x.b.id)).booking).toBe("CANCELLED"), { timeout: 8000 });
    await waitFor5(async () => expect(await armedOn(x.phone)).toBeUndefined(), { timeout: 8000 });

    // scaduta: dopo 10 minuti il «sì» non annulla e lo dice
    const y = await booked(82);
    await wa(y.phone, `cfr:${y.b.id}:a`);
    await waitFor5(async () => expect(await armedOn(y.phone)).toBeTruthy(), { timeout: 8000 });
    const { conv, pending } = await armedPending(y.phone);
    const [id, p] = Object.entries(pending).find(([, q]) => q.command === "conflict_report")!;
    const scope = conv.scope as { agent: { pending: Record<string, unknown> } };
    scope.agent.pending[id] = { ...p, createdAt: new Date(Date.now() - 11 * 60_000).toISOString() };
    await db.update(schema.conversations).set({ scope }).where(eq(schema.conversations.id, conv.id));
    await waText(y.phone, "sì");
    await waitFor5(() => expect(lastSent(sent.whatsapp, y.phone)).toContain(`La conferma è scaduta: se vuoi ancora annullare la prenotazione #${y.b.code} scrivimelo.`), { timeout: 8000 });
    expect(await state(y.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });

    // un altro avviso arrivato nella chat del gestore: la conferma non vale più
    const z = await booked(83);
    await wa(z.phone, `cfr:${z.b.id}:c`);
    await waitFor5(async () => expect(await armedOn(z.phone)).toBeTruthy(), { timeout: 8000 });
    await db.update(schema.structures).set({ preferredChannel: "whatsapp" }).where(eq(schema.structures.id, z.s.id));
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "gestore.conflict_ack", structureId: z.s.id, userId: z.s.gestoreId, bookingId: z.b.id, payload: { code: z.b.code, stage: "reported" } }).returning();
    const { processRow } = await import("../../src/channels/dispatcher");
    await processRow({ ...row!, attempts: 1 });
    expect(await armedOn(z.phone)).toBeUndefined();
    await waText(z.phone, "sì");
    await new Promise((r) => setTimeout(r, 1500));
    expect(await state(z.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
  });

  const WHAT_CHANGED = "Che cosa è cambiato? Puoi avvisare il giocatore di un problema o annullare la prenotazione. Scrivimelo.";
  const lastNoticeOf = async (key: string) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    return (c?.scope as { agent?: { lastNotice?: { kind: string; bookingId?: string }; chatNotes?: string[]; last?: { options: unknown[] } } } | undefined)?.agent;
  };

  it("WhatsApp: la risposta a una verifica registra l'avviso della prenotazione; cfl: risponde con la domanda fissa (nessun bottone), lastNotice sulla prenotazione e nota; cfr:o resta vivo", async () => {
    const x = await booked(86);
    // la risposta al «sì» È l'avviso della prenotazione: la chat sa di quale si parla
    await waitFor5(async () => expect((await lastNoticeOf(x.phone))?.lastNotice).toMatchObject({ kind: "booking.notice", bookingId: x.b.id }), { timeout: 8000 });
    expect((await wa(x.phone, `cfl:${x.b.id}`)).status).toBe(200);
    await waitFor5(() => expect(lastSent(sent.whatsapp, x.phone)).toContain(WHAT_CHANGED), { timeout: 8000 });
    const reply = sent.whatsapp.filter((m) => m.to === x.phone).find((m) => m.text === WHAT_CHANGED)!;
    expect(reply.buttons).toBeUndefined();
    expect(reply.list).toBeUndefined();
    const agent = (await lastNoticeOf(x.phone))!;
    expect(agent.lastNotice).toMatchObject({ kind: "booking.notice", bookingId: x.b.id });
    expect(agent.last?.options).toEqual([]);
    expect(agent.chatNotes!.some((n) => n.includes("Segnala variazione") && n.includes(`#${x.b.code}`))).toBe(true);
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
    // i vecchi messaggi hanno ancora i bottoni dei motivi: gli handler restano
    await wa(x.phone, `cfr:${x.b.id}:o`);
    await waitFor5(() => expect(lastSent(sent.whatsapp, x.phone)).toContain("Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore."), { timeout: 8000 });
    // prenotazione di un'altra struttura / già annullata: nessuna domanda
    await db.update(schema.bookings).set({ status: "CANCELLED", cancelReason: "structure" }).where(eq(schema.bookings.id, x.b.id));
    await wa(x.phone, `cfl:${x.b.id}`);
    await waitFor5(() => expect(lastSent(sent.whatsapp, x.phone).filter((t) => t === WHAT_CHANGED)).toHaveLength(1), { timeout: 8000 });
    await waitFor5(() => expect(lastSent(sent.whatsapp, x.phone).slice(-1)[0]).toContain("Prenotazione già annullata."), { timeout: 8000 });
  });

  it("Telegram: cfl: risponde con la stessa domanda fissa, senza i bottoni dei motivi, e registra lastNotice", async () => {
    const x = await booked(87);
    await tg(x.tgId, `cfl:${x.b.id}`);
    await waitFor5(() => expect(sent.telegram.some((m) => m.chatId === x.tgId && m.text === WHAT_CHANGED)).toBe(true), { timeout: 8000 });
    expect(sent.telegram.find((m) => m.chatId === x.tgId && m.text === WHAT_CHANGED)!.keyboard).toBeUndefined();
    await waitFor5(async () => expect((await lastNoticeOf(x.tgId))?.lastNotice).toMatchObject({ kind: "booking.notice", bookingId: x.b.id }), { timeout: 8000 });
  });

  it("Telegram: «sì» scritto dopo cfr:a annulla; scaduta non annulla; un altro avviso la disarma", async () => {
    const x = await booked(84);
    await tg(x.tgId, `cfr:${x.b.id}:a`);
    await waitFor5(async () => expect(await armedOn(x.tgId)).toBeTruthy(), { timeout: 8000 });
    await tgText(x.tgId, "sì");
    await waitFor5(async () => expect((await state(x.b.id)).booking).toBe("CANCELLED"), { timeout: 8000 });

    const y = await booked(85);
    await tg(y.tgId, `cfr:${y.b.id}:c`);
    await waitFor5(async () => expect(await armedOn(y.tgId)).toBeTruthy(), { timeout: 8000 });
    const { conv, pending } = await armedPending(y.tgId);
    const [id, p] = Object.entries(pending).find(([, q]) => q.command === "conflict_report")!;
    const scope = conv.scope as { agent: { pending: Record<string, unknown> } };
    scope.agent.pending[id] = { ...p, createdAt: new Date(Date.now() - 11 * 60_000).toISOString() };
    await db.update(schema.conversations).set({ scope }).where(eq(schema.conversations.id, conv.id));
    await tgText(y.tgId, "sì");
    await waitFor5(() => expect(lastSent(sent.telegram, y.tgId)).toContain(`La conferma è scaduta: se vuoi ancora annullare la prenotazione #${y.b.code} scrivimelo.`), { timeout: 8000 });
    expect(await state(y.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });

    const z = await booked(88);
    await tg(z.tgId, `cfr:${z.b.id}:c`);
    await waitFor5(async () => expect(await armedOn(z.tgId)).toBeTruthy(), { timeout: 8000 });
    await db.update(schema.structures).set({ preferredChannel: "telegram" }).where(eq(schema.structures.id, z.s.id));
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "gestore.conflict_ack", structureId: z.s.id, userId: z.s.gestoreId, bookingId: z.b.id, payload: { code: z.b.code, stage: "reported" } }).returning();
    const { processRow } = await import("../../src/channels/dispatcher");
    await processRow({ ...row!, attempts: 1 });
    expect(await armedOn(z.tgId)).toBeUndefined();
    await tgText(z.tgId, "sì");
    await new Promise((r) => setTimeout(r, 1500));
    expect(await state(z.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
  });

  it("WhatsApp: cfr:o di un altro gestore o su una prenotazione inesistente: non più attiva, nessuna nota", async () => {
    const x = await booked(75);
    const y = await scenario(1, 76);
    await wa(y.phone, `cfr:${x.b.id}:o`);
    await waitFor5(() => expect(lastSent(sent.whatsapp, y.phone).some((t) => t.includes("non è più attiva"))).toBe(true), { timeout: 8000 });
    expect(await notesOf(y.phone)).toEqual([]);
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
  });

  it("Telegram: cfr:o invia la domanda fissa, registra la nota e non segnala; cfr:a segnala; altro gestore: non più attiva", async () => {
    const x = await booked(77);
    expect((await tg(x.tgId, `cfr:${x.b.id}:o`)).status).toBe(200);
    await waitFor5(() => expect(lastSent(sent.telegram, x.tgId)).toContain("Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore."), { timeout: 8000 });
    await waitFor5(async () => expect(await notesOf(x.tgId)).toContain(OTHER_NOTE(x.b.code)), { timeout: 8000 });
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });

    const y = await scenario(1, 78);
    await tg(y.tgId, `cfr:${x.b.id}:o`);
    await waitFor5(() => expect(lastSent(sent.telegram, y.tgId).some((t) => t.includes("non è più attiva"))).toBe(true), { timeout: 8000 });
    expect(await notesOf(y.tgId)).toEqual([]);

    await tg(x.tgId, `cfr:${x.b.id}:a`);
    await waitFor5(() => expect(lastSent(sent.telegram, x.tgId)).toContain(`Annullo la prenotazione #${x.b.code}. Motivo per il giocatore: «Già occupato». Dimmi sì per confermare.`), { timeout: 8000 });
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
  });

  it("resolveGestoreOtherTap: ask con nota col codice; duplicate se già in conflitto; stale per altra struttura o ruolo giocatore", async () => {
    const x = await booked(79);
    const { resolveGestoreOtherTap } = await import("../../src/channels/template-taps");
    expect(await resolveGestoreOtherTap(x.b.id, x.s.gestoreId, "gestore", "whatsapp")).toEqual({ kind: "ask", note: OTHER_NOTE(x.b.code) });
    const other = await world.structure();
    expect(await resolveGestoreOtherTap(x.b.id, other.gestoreId, "gestore", "whatsapp")).toEqual({ kind: "stale" });
    expect(await resolveGestoreOtherTap(x.b.id, x.s.gestoreId, "player", "whatsapp")).toEqual({ kind: "stale" });
    await db.update(schema.bookings).set({ status: "CONFLICT_REPORTED" }).where(eq(schema.bookings.id, x.b.id));
    expect(await resolveGestoreOtherTap(x.b.id, x.s.gestoreId, "gestore", "whatsapp")).toEqual({ kind: "duplicate" });
  });
});

describe("webhook: finestra WhatsApp di 24h (D36)", () => {
  const post = (message: Record<string, unknown>) =>
    request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), ...message }] } } }));
  const lastInbound = async (userId: string) =>
    (await db.select().from(schema.channelLinks).where(and(eq(schema.channelLinks.userId, userId), eq(schema.channelLinks.provider, "whatsapp"))))[0]!.lastInboundAt;
  const phoneOf = () => `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;

  it("il primo messaggio usa il timestamp del payload (secondi unix), al secondo", async () => {
    const x = await scenario(1, 52);
    expect(await lastInbound(x.s.gestoreId)).toBeNull();
    const at = Math.floor((Date.now() - 2 * 3600_000) / 1000);
    await post({ from: x.phone, type: "text", text: { body: "ciao" }, timestamp: String(at) });
    await waitFor5(async () => expect((await lastInbound(x.s.gestoreId))?.getTime()).toBe(at * 1000));
  });

  it("senza timestamp vale l'ora di arrivo", async () => {
    const x = await scenario(1, 55);
    const before = Date.now();
    await post({ from: x.phone, type: "text", text: { body: "ciao" } });
    await waitFor5(async () => expect((await lastInbound(x.s.gestoreId))?.getTime() ?? 0).toBeGreaterThanOrEqual(before - 1000));
  });

  it("il tocco di un bottone apre la finestra", async () => {
    const x = await scenario(1, 53);
    await waTemplateTap(x.phone, `chk:${x.check.id}:n`, "No");
    await waitFor5(async () => expect(await lastInbound(x.s.gestoreId)).not.toBeNull());
  });

  it("un messaggio non testuale (immagine) apre la finestra", async () => {
    const x = await scenario(1, 54);
    await post({ from: x.phone, type: "image", image: { id: "m1" } });
    await waitFor5(async () => expect(await lastInbound(x.s.gestoreId)).not.toBeNull());
  });

  it("il codice di collegamento apre la finestra del link appena creato", async () => {
    const { createWhatsAppLinkRequest } = await import("../../src/channels/linking");
    const p = await world.player({});
    const { code } = await createWhatsAppLinkRequest(p.id);
    const phone = phoneOf();
    await post({ from: phone, type: "text", text: { body: code } });
    await waitFor5(async () => expect(await lastInbound(p.id)).not.toBeNull());
  });

  it("un numero non collegato: nessun link creato e la risposta e' l'invito a collegare l'account", async () => {
    const phone = phoneOf();
    expect((await post({ from: phone, type: "text", text: { body: "ciao" } })).status).toBe(200);
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.to === phone && m.text.includes("collega il tuo account"))).toBe(true));
    const rows = await db.select().from(schema.channelLinks).where(eq(schema.channelLinks.chatId, phone));
    expect(rows).toHaveLength(0);
  });
});

/** Bottoni «Sì, accetto» / «No, rifiuto» (`gmv:`) sulla richiesta di spostamento del giocatore, fuori finestra (Trello #93, fase 2b). */
describe("richiesta di spostamento del giocatore: bottoni del template al gestore (gmv:)", () => {
  beforeAll(() => setDomainConfig({ moveRequests: true }));
  afterAll(() => setDomainConfig({ moveRequests: false }));
  const STALE = "Questa proposta non è più attiva.";
  const defaultKeys = "check,notice,option,conflict,exhausted";
  const linkWa = async (userId: string) => {
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    await db.insert(schema.channelLinks).values({ userId, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    return phone;
  };

  async function asked(day: number) {
    const s = await world.structure();
    const f = await world.field(s.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await world.player({ order: [f.id], auto: true });
    const phone = await linkWa(s.gestoreId);
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.bookingId, b.id));
    const r = await requestMove({ bookingId: b.id, startAt: slot(day, 22), note: "Posso un'ora dopo?", actor: { userId: p.id, role: "player", channel: "pwa" } });
    expect(r.status).toBe("requested");
    return { s, f, p, b, phone, to: slot(day, 22), requestId: (r as { requestId: string }).requestId };
  }
  const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
  const requestRow = async (id: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id)))[0]!;
  const dispatchWith = async (x: Awaited<ReturnType<typeof asked>>, keys: string) => {
    const [row] = await outbox({ kind: "gestore.move_request", structureId: x.s.id });
    expect(row).toBeTruthy();
    const e = env as Record<string, unknown>;
    const prev = { n: e.TELNYX_WA_TEMPLATE_MOVE_REQUEST, k: e.TELNYX_WA_TEMPLATE_BUTTON_KEYS };
    e.TELNYX_WA_TEMPLATE_MOVE_REQUEST = "tpl_move_gestore";
    e.TELNYX_WA_TEMPLATE_BUTTON_KEYS = keys;
    try {
      await processRow({ ...row!, attempts: 1 });
    } finally {
      e.TELNYX_WA_TEMPLATE_MOVE_REQUEST = prev.n;
      e.TELNYX_WA_TEMPLATE_BUTTON_KEYS = prev.k;
    }
    return sent.whatsappTemplates[sent.whatsappTemplates.length - 1]!;
  };

  it("i payload gmv: partono solo con la chiave moveRequest in TELNYX_WA_TEMPLATE_BUTTON_KEYS", async () => {
    const a = await asked(120);
    const off = await dispatchWith(a, defaultKeys);
    expect(off.name).toBe("tpl_move_gestore");
    expect(off.payloads).toEqual([]);
    const b = await asked(121);
    const on = await dispatchWith(b, `${defaultKeys},moveRequest`);
    expect(on.payloads).toEqual([`gmv:${b.requestId}:y`, `gmv:${b.requestId}:n`]);
  });

  it("gmv:y accetta una sola volta (il tocco è la conferma), con l'etichetta registrata nella chat; poi è stantio", async () => {
    const x = await asked(122);
    const msgId = randomUUID();
    const tap = (id: string) =>
      request(app)
        .post("/webhooks/telnyx-whatsapp")
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id, from: x.phone, type: "button", button: { payload: `gmv:${x.requestId}:y`, text: "Sì, accetto" } }] } } }));
    expect((await tap(msgId)).status).toBe(200);
    await waitFor5(async () => expect((await requestRow(x.requestId)).status).toBe("accepted"));
    const moved = await bookingRow(x.b.id);
    expect(moved.startAt.getTime()).toBe(x.to.getTime());
    await tap(msgId);
    const seen = sent.whatsapp.filter((m) => m.to === x.phone).length;
    await tap(randomUUID());
    await waitFor5(() => expect(sent.whatsapp.filter((m) => m.to === x.phone).length).toBeGreaterThan(seen));
    expect((await bookingRow(x.b.id)).startAt.getTime()).toBe(x.to.getTime());
    expect(await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, x.b.id), eq(schema.notificationsOutbox.kind, "player.move_result")))).toHaveLength(1);
    const [conv] = await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, "whatsapp"), eq(schema.conversations.externalKey, x.phone)));
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv!.id));
    expect(msgs.some((m) => m.role === "user" && m.text === "Sì, accetto")).toBe(true);
    expect(await resolveGestoreMoveTap(`gmv:${x.requestId}:y`, x.s.gestoreId, "gestore", "whatsapp", "g1")).toEqual({ kind: "stale" });
  });

  it("gmv:n rifiuta (la prenotazione resta com'è)", async () => {
    const x = await asked(123);
    expect(await resolveGestoreMoveTap(`gmv:${x.requestId}:n`, x.s.gestoreId, "gestore", "whatsapp", "g2")).toEqual({
      kind: "tap",
      tap: { label: "No, rifiuto", command: "g_move_answer", args: { requestId: x.requestId, bookingId: x.b.id, answer: "decline" }, idempotencyKey: "wa:btn:g2" },
    });
    await waTemplateTap(x.phone, `gmv:${x.requestId}:n`, "No, rifiuto");
    await waitFor5(async () => expect((await requestRow(x.requestId)).status).toBe("declined"));
    expect((await bookingRow(x.b.id)).startAt.getTime()).toBe(x.b.startAt.getTime());
  });

  it("richiesta scaduta ma ancora in attesa (lo sweep non è passato): tocco stantio, nulla cambia", async () => {
    const z = await asked(127);
    await db.update(schema.changeRequests).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(schema.changeRequests.id, z.requestId));
    expect(await resolveGestoreMoveTap(`gmv:${z.requestId}:y`, z.s.gestoreId, "gestore", "whatsapp", "g7")).toEqual({ kind: "stale" });
    sent.whatsapp.length = 0;
    await waTemplateTap(z.phone, `gmv:${z.requestId}:y`, "Sì, accetto");
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.to === z.phone && m.text === STALE)).toBe(true));
    expect((await bookingRow(z.b.id)).startAt.getTime()).toBe(z.b.startAt.getTime());
  });

  it("il gestore di un'altra struttura e il giocatore sono respinti (nulla cambia); una richiesta già chiusa è stantia", async () => {
    const x = await asked(124);
    const other = await world.structure();
    const otherPhone = await linkWa(other.gestoreId);
    expect(await resolveGestoreMoveTap(`gmv:${x.requestId}:y`, other.gestoreId, "gestore", "whatsapp", "g3")).toEqual({ kind: "stale" });
    await waTemplateTap(otherPhone, `gmv:${x.requestId}:y`, "Sì, accetto");
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.to === otherPhone && m.text === STALE)).toBe(true));
    // il giocatore (ruolo sbagliato) che tocca un gmv:
    const playerPhone = await linkWa(x.p.id);
    expect(await resolveGestoreMoveTap(`gmv:${x.requestId}:y`, x.p.id, "player", "whatsapp", "g4")).toEqual({ kind: "stale" });
    await waTemplateTap(playerPhone, `gmv:${x.requestId}:y`, "Sì, accetto");
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.to === playerPhone && m.text === STALE)).toBe(true));
    expect((await requestRow(x.requestId)).status).toBe("pending");
    expect((await bookingRow(x.b.id)).startAt.getTime()).toBe(x.b.startAt.getTime());
    // richiesta ritirata: stantia anche per il suo gestore
    await db.update(schema.changeRequests).set({ status: "cancelled" }).where(eq(schema.changeRequests.id, x.requestId));
    expect(await resolveGestoreMoveTap(`gmv:${x.requestId}:y`, x.s.gestoreId, "gestore", "whatsapp", "g5")).toEqual({ kind: "stale" });
    sent.whatsapp.length = 0;
    await waTemplateTap(x.phone, `gmv:${x.requestId}:y`, "Sì, accetto");
    await waitFor5(() => expect(sent.whatsapp.some((m) => m.to === x.phone && m.text === STALE)).toBe(true));
    // payload di un altro tipo: non è un gmv:
    expect(await resolveGestoreMoveTap("chk:abc", x.s.gestoreId, "gestore", "whatsapp", "g6")).toBeNull();
  });
});
