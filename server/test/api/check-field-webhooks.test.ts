import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { app, checkFor, closeDb, db, sent, slot, World } from "./helpers";
import { failNext } from "../fakes/providers";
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

describe("webhook: scelta del campo dopo il sì (Trello #47)", () => {
  it("WhatsApp: il quick reply di un template risponde alla verifica", async () => {
    const x = await scenario(2, 40);
    expect((await waTemplateTap(x.phone, `chk:${x.check.id}:y`, "Sì, libero")).status).toBe(200);
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Quale campo è libero?"))).toBe(true));
  });
  it("WhatsApp: sì con 2 campi manda i bottoni, la scelta registra, la scelta ripetuta non scade", async () => {
    const x = await scenario(2, 40);
    expect((await wa(x.phone, `chk:${x.check.id}:y`)).status).toBe(200);
    await vi.waitFor(() => expect(sent.whatsapp.find((m) => m.text.startsWith("Quale campo è libero?"))).toBeTruthy());
    const msg = sent.whatsapp.find((m) => m.text.startsWith("Quale campo è libero?"))!;
    expect(msg.list).toBeUndefined();
    expect(msg.buttons!.map((b) => b.id)).toEqual([`chf:${x.check.id}:1`, `chf:${x.check.id}:2`]);
    expect(msg.buttons![0]!.title.length).toBeLessThanOrEqual(20);

    await wa(x.phone, `chf:${x.check.id}:2`);
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    const after = await checkFor(x.fields[0]!.id, x.start);
    expect(after).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: x.fields[1]!.id });
    // the yes booked the player's first choice: the reply IS the booking notice, with «Segnala variazione»
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[1]!.id));
    const reply = sent.whatsapp.find((m) => m.text.startsWith("Prenotazione effettuata") && m.buttons?.[0]?.id === `cfl:${b!.id}`)!;
    expect(reply).toBeTruthy();
    expect(reply.text).toContain(`#${b!.code}`);
    expect(reply.buttons).toEqual([{ id: `cfl:${b!.id}`, title: "Segnala variazione" }]);
    expect(await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, b!.id), eq(schema.notificationsOutbox.kind, "booking.notice")))).toHaveLength(0);
  });

  it("WhatsApp: se la risposta con l'avviso non parte, il gestore riceve comunque il booking.notice normale", async () => {
    const x = await scenario(1, 52);
    failNext.whatsapp = new Error("provider down");
    await wa(x.phone, `chk:${x.check.id}:y`);
    const [b] = await vi.waitFor(async () => {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[0]!.id));
      expect(rows).toHaveLength(1);
      return rows;
    });
    await vi.waitFor(async () => {
      const n = await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, b!.id), eq(schema.notificationsOutbox.kind, "booking.notice")));
      expect(n).toHaveLength(1);
    });
  });

  it("Telegram: se la risposta con l'avviso non parte, il gestore riceve comunque il booking.notice normale", async () => {
    const x = await scenario(1, 53);
    failNext.telegram = new Error("provider down");
    await tg(x.tgId, `chk:${x.check.id}:y`);
    const [b] = await vi.waitFor(async () => {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[0]!.id));
      expect(rows).toHaveLength(1);
      return rows;
    });
    await vi.waitFor(async () => {
      const n = await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, b!.id), eq(schema.notificationsOutbox.kind, "booking.notice")));
      expect(n).toHaveLength(1);
    });
  });

  it("WhatsApp e Telegram: un sì con un solo campo prenota e risponde con l'avviso e «Segnala variazione»", async () => {
    const x = await scenario(1, 49);
    await wa(x.phone, `chk:${x.check.id}:y`);
    const [b] = await vi.waitFor(async () => {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.fields[0]!.id));
      expect(rows).toHaveLength(1);
      return rows;
    });
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.buttons?.[0]?.id === `cfl:${b!.id}`)).toBe(true));
    // a repeated tap on the old message (new webhook id) gets the confirmation again
    await wa(x.phone, `chk:${x.check.id}:y`);
    await vi.waitFor(() => expect(sent.whatsapp.filter((m) => m.buttons?.[0]?.id === `cfl:${b!.id}`)).toHaveLength(2));
    // Telegram: same text, inline button
    await tg(x.tgId, `chk:${x.check.id}:y`);
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text.startsWith("Prenotazione effettuata") && JSON.stringify(m.keyboard).includes(`cfl:${b!.id}`))).toBe(true));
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
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: x.fields[0]!.id });
  });

  it("scelta su un vecchio messaggio dopo che la verifica è stata chiusa con un altro campo: non più attiva", async () => {
    const x = await scenario(2, 45);
    await answerCheck({ checkId: x.check.id, answer: "yes", fieldId: x.fields[0]!.id, actor: { userId: x.s.gestoreId, role: "gestore", channel: "pwa" } });
    await tg(x.tgId, `chf:${x.check.id}:2`);
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text === "Verifica non più attiva.")).toBe(true));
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
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.includes("Scrivi il nome del campo: "))).toBe(true));
    const q = sent.whatsapp.find((m) => m.text.includes("Scrivi il nome del campo: "))!;
    expect(q.list).toBeUndefined();
    expect(q.buttons).toBeUndefined();
    expect(q.text.startsWith("Quale campo è libero?\n")).toBe(true);
    expect(q.text).toContain("Campo 3");

    await waText(x.phone, "campo"); // matches every field: the choices again
    await vi.waitFor(() => expect(sent.whatsapp.filter((m) => m.text.includes("Scrivi il nome del campo: ")).length).toBe(2));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "CHECKING" });

    await waText(x.phone, "il campo 3, grazie");
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: x.fields[2]!.id });
  });

  it("WhatsApp: il tap su una riga della lista (list_reply) arriva al handler", async () => {
    const x = await scenario(4, 48);
    await wa(x.phone, `chk:${x.check.id}:y`);
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.list)).toBe(true));
    await request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from: x.phone, type: "interactive", interactive: { type: "list_reply", list_reply: { id: `chf:${x.check.id}:3`, title: "Campo 3" } } }] } } }));
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
    expect(await checkFor(x.fields[0]!.id, x.start)).toMatchObject({ status: "ANSWERED", fieldId: (await candidatesOf(x.check.id)).find((c) => c.ord === 3)!.fieldId });
  });

  it("Telegram: il nome scritto prenota il campo", async () => {
    const x = await scenario(2, 49);
    await tg(x.tgId, `chk:${x.check.id}:y`);
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text.startsWith("Quale campo è libero?"))).toBe(true));
    await request(app)
      .post("/webhooks/telegram")
      .set("X-Telegram-Bot-Api-Secret-Token", env.TELEGRAM_WEBHOOK_SECRET!)
      .send({ update_id: Math.floor(Math.random() * 2e9), message: { text: "campo 2", chat: { id: Number(x.tgId), type: "private" }, from: { id: Number(x.tgId) } } });
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text.startsWith("Prenotazione effettuata"))).toBe(true));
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
    await vi.waitFor(() => expect(sent.telegram.some((m) => m.text === "Verifica non più attiva.")).toBe(true));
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

    it("un numero o una lettera sola non è un nome di campo se l'agente ha appena mostrato opzioni numerate", async () => {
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
      expect((await answerTypedField(s.gestoreId, "2", actorOf(s.gestoreId), `wa:txt:${randomUUID()}`, conv(key))).kind).toBe("none");
      await db.update(schema.conversations).set({ scope: null }).where(eq(schema.conversations.externalKey, key));
      expect((await answerTypedField(s.gestoreId, "2", actorOf(s.gestoreId), `wa:txt:${randomUUID()}`, conv(key))).kind).toBe("answered");
      await w2.cleanup();
    });
  });
});

describe("«Altro» sul bottone di «Che cosa è cambiato?»: niente segnalazione senza motivo (Trello #79)", () => {
  async function booked(day: number) {
    const x = await scenario(1, day);
    await wa(x.phone, `chk:${x.check.id}:y`);
    const [b] = await vi.waitFor(async () => {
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
    return ((c?.scope as { agent?: { notes?: string[] } } | undefined)?.agent?.notes ?? []) as string[];
  };
  const OTHER_NOTE = (code: string) => `(Il gestore ha scelto "Altro" per la prenotazione #${code} e gli è già stato chiesto il motivo: il suo prossimo messaggio è il motivo. Usa cancel_booking con reason other e quel testo in details.)`;

  it("WhatsApp: cfr:o non segnala: risposta fissa «Qual è il motivo?» e nota per il modello nella chat; cfr:c segnala come prima", async () => {
    const x = await booked(74);
    expect((await wa(x.phone, `cfr:${x.b.id}:o`)).status).toBe(200);
    await vi.waitFor(() => expect(lastSent(sent.whatsapp, x.phone)).toContain("Qual è il motivo? Scrivimelo: lo riporto al giocatore."), { timeout: 8000 });
    await vi.waitFor(async () => expect(await notesOf(x.phone)).toContain(OTHER_NOTE(x.b.code)), { timeout: 8000 });
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });

    await wa(x.phone, `cfr:${x.b.id}:c`);
    await vi.waitFor(async () => expect((await state(x.b.id)).conflicts).toBe(1), { timeout: 8000 });
    // già in conflitto: «Segnalazione già registrata.», non lo stale
    await wa(x.phone, `cfr:${x.b.id}:o`);
    await vi.waitFor(() => expect(lastSent(sent.whatsapp, x.phone)).toContain("Segnalazione già registrata."), { timeout: 8000 });
  });

  it("WhatsApp: cfr:o di un altro gestore o su una prenotazione inesistente: non più attiva, nessuna nota", async () => {
    const x = await booked(75);
    const y = await scenario(1, 76);
    await wa(y.phone, `cfr:${x.b.id}:o`);
    await vi.waitFor(() => expect(lastSent(sent.whatsapp, y.phone).some((t) => t.includes("non è più attiva"))).toBe(true), { timeout: 8000 });
    expect(await notesOf(y.phone)).toEqual([]);
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });
  });

  it("Telegram: cfr:o invia la domanda fissa, registra la nota e non segnala; cfr:a segnala; altro gestore: non più attiva", async () => {
    const x = await booked(77);
    expect((await tg(x.tgId, `cfr:${x.b.id}:o`)).status).toBe(200);
    await vi.waitFor(() => expect(lastSent(sent.telegram, x.tgId)).toContain("Qual è il motivo? Scrivimelo: lo riporto al giocatore."), { timeout: 8000 });
    await vi.waitFor(async () => expect(await notesOf(x.tgId)).toContain(OTHER_NOTE(x.b.code)), { timeout: 8000 });
    expect(await state(x.b.id)).toEqual({ booking: "BOOKED", conflicts: 0 });

    const y = await scenario(1, 78);
    await tg(y.tgId, `cfr:${x.b.id}:o`);
    await vi.waitFor(() => expect(lastSent(sent.telegram, y.tgId).some((t) => t.includes("non è più attiva"))).toBe(true), { timeout: 8000 });
    expect(await notesOf(y.tgId)).toEqual([]);

    await tg(x.tgId, `cfr:${x.b.id}:a`);
    await vi.waitFor(async () => expect((await state(x.b.id)).conflicts).toBe(1), { timeout: 8000 });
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
