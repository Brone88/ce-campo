import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { schema } from "../../src/db/client";
import { resolvePlayerTap } from "../../src/channels/template-taps";
import { env } from "../../src/config/env";
import { ProviderError } from "../../src/metering/providers/errors";
import { processRow } from "../../src/channels/dispatcher";
import { reportConflict } from "../../src/domain";
import { app, closeDb, db, sent, slot, World, answer } from "./helpers";
import { legacyReportConflict } from "../domain/legacy-conflict";
import { bookingOfSearch, delegate, gestoreActor, optionState, outbox, search } from "../domain/helpers";

vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

const world = new World();
/** Un mondo (posizione) a parte per i test che dipendono dall'esaurimento delle strutture vicine. */
const others: World[] = [];
const isolated = () => (others.push(new World()), others[others.length - 1]!);
afterAll(async () => {
  await world.cleanup();
  for (const w of others) await w.cleanup();
  await closeDb();
});

/** Giocatore manuale con due strutture: il sì della seconda lascia una proposta «available» da accettare. */
async function offerScenario(day: number) {
  const world = isolated();
  const s1 = await world.structure();
  const f1 = await world.field(s1.id);
  const s2 = await world.structure();
  const f2 = await world.field(s2.id);
  const p = await world.player({ order: [f1.id, f2.id] });
  const start = slot(day);
  const sr = await search(p.id, start);
  await answer(s2, f2.id, start, "yes");
  const opt = (await optionState(sr.id, f2.id))!;
  expect(opt.state).toBe("available");
  const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
  await db.insert(schema.channelLinks).values({ userId: p.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
  return { p, sr, opt, phone, f2 };
}

const tapWith = (from: string, payload: string, text: string, id: string = randomUUID()) =>
  request(app)
    .post("/webhooks/telnyx-whatsapp")
    .set("Content-Type", "application/json")
    .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id, from, type: "button", button: { payload, text } }] } } }));

const bookingsOn = (fieldId: string) => db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, fieldId));

describe("bottoni dei template del giocatore", () => {
  it("pop:y esegue option_accept una sola volta (stesso messageId: nessuna doppia prenotazione)", async () => {
    const x = await offerScenario(60);
    const msgId = randomUUID();
    expect((await tapWith(x.phone, `pop:${x.opt.id}:y`, "Sì, prenota", msgId)).status).toBe(200);
    await vi.waitFor(async () => expect(await bookingsOn(x.f2.id)).toHaveLength(1), { timeout: 10_000 });
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === x.phone)).toBe(true), { timeout: 10_000 });
    // la stessa consegna ripetuta è scartata dal dedupe dell'evento; un messaggio diverso sulla stessa proposta non prenota di nuovo
    await tapWith(x.phone, `pop:${x.opt.id}:y`, "Sì, prenota", msgId);
    await tapWith(x.phone, `pop:${x.opt.id}:y`, "Sì, prenota");
    await new Promise((r) => setTimeout(r, 300));
    expect(await bookingsOn(x.f2.id)).toHaveLength(1);
    const [conv] = await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, "whatsapp"), eq(schema.conversations.externalKey, x.phone)));
    const msgs = conv ? await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id)) : [];
    expect(msgs.some((m) => m.role === "user" && m.text === "Sì, prenota")).toBe(true);
  });

  it("pop:n rifiuta la proposta (la ricerca continua)", async () => {
    const x = await offerScenario(61);
    await tapWith(x.phone, `pop:${x.opt.id}:n`, "No, continua");
    await vi.waitFor(async () => {
      const [o] = await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.id, x.opt.id));
      expect(o!.declinedAt).not.toBeNull();
    });
    expect(await bookingsOn(x.f2.id)).toHaveLength(0);
  });

  it("pop:n sull'ultima proposta chiude la ricerca: risposta con la proposta e avviso già dato in chat non reinviato", async () => {
    const world = isolated();
    const s1 = await world.structure();
    const f1 = await world.field(s1.id);
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const p = await world.player({ order: [f1.id, f2.id] });
    const start = slot(67);
    const sr = await search(p.id, start);
    await answer(s1, f1.id, start, "no");
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    await db.insert(schema.channelLinks).values({ userId: p.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    await tapWith(phone, `pop:${opt.id}:n`, "No, continua");
    await vi.waitFor(async () => {
      const [s] = await db.select().from(schema.searches).where(eq(schema.searches.id, sr.id));
      expect(s!.status).toBe("NO_AVAILABILITY");
    });
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === phone && JSON.stringify(m).includes("Vuoi riprovare con un altro orario?"))).toBe(true));
    const [row] = await outbox({ kind: "player.search_exhausted", userId: p.id });
    expect(row).toMatchObject({ status: "sent", lastError: "answered_in_chat" });
  });

  it("l'optionId di un altro giocatore è respinto: nessuna prenotazione, risposta di proposta non più attiva", async () => {
    const x = await offerScenario(62);
    const intruder = await world.player({});
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    await db.insert(schema.channelLinks).values({ userId: intruder.id, provider: "whatsapp", externalUserId: phone, chatId: phone });
    expect(await resolvePlayerTap(`pop:${x.opt.id}:y`, intruder.id, "m1")).toEqual({ kind: "stale" });
    await tapWith(phone, `pop:${x.opt.id}:y`, "Sì, prenota");
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === phone && m.text === "Questa proposta non è più attiva.")).toBe(true), { timeout: 10_000 });
    expect(await bookingsOn(x.f2.id)).toHaveLength(0);
  });

  it("risolutore: command, args e chiave di idempotenza dei tocchi", async () => {
    const x = await offerScenario(63);
    expect(await resolvePlayerTap(`pop:${x.opt.id}:y`, x.p.id, "m9")).toEqual({
      kind: "tap",
      tap: { label: "Sì, prenota", command: "option_accept", args: { searchId: x.sr.id, optionId: x.opt.id }, idempotencyKey: "wa:btn:m9" },
    });
    const ex = await resolvePlayerTap(`pex:${x.sr.id}`, x.p.id, "m10");
    expect(ex).toMatchObject({ kind: "tap", tap: { label: "Sì, riproviamo" } });
    expect((ex as { tap: { command?: string } }).tap.command).toBeUndefined();
    expect(await resolvePlayerTap(`pex:${x.sr.id}`, randomUUID(), "m11")).toEqual({ kind: "stale" });
    expect(await resolvePlayerTap(`pcf:${randomUUID()}:y`, x.p.id, "m12")).toEqual({ kind: "stale" });
    expect(await resolvePlayerTap("chk:abc", x.p.id, "m13")).toBeNull();
  });
});

/** Dal percorso di dominio vero alla riga outbox, al template renderizzato e al comando risolto. */
describe("payload veri del dominio -> bottoni dei template", () => {
  /** `windowOpen`: il giocatore ha scritto un'ora fa (finestra di 24h aperta, D36); altrimenti nessun messaggio ricevuto. */
  const linkWa = async (userId: string, windowOpen = false) => {
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    await db.insert(schema.channelLinks).values({ userId, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true, lastInboundAt: windowOpen ? new Date(Date.now() - 3600_000) : null });
    return phone;
  };
  const dispatch = async (kind: string, userId: string, envKey: "OPTION" | "CONFLICT" | "CONFLICT_CANCELLED" | "EXHAUSTED") => {
    const [row] = await outbox({ kind, userId });
    expect(row).toBeTruthy();
    (env as Record<string, unknown>)[`TELNYX_WA_TEMPLATE_${envKey}`] = "tpl";
    try {
      await processRow({ ...row!, attempts: 1 });
    } finally {
      (env as Record<string, unknown>)[`TELNYX_WA_TEMPLATE_${envKey}`] = undefined;
    }
    return sent.whatsappTemplates[sent.whatsappTemplates.length - 1]!;
  };

  it("player.conflict (legacy, prenotazione sospesa): pcf:<bookingId>:y/n e alt_request con il bookingId giusto", async () => {
    const s = await world.structure();
    const f = await world.field(s.id);
    // un'alternativa nella ricerca: senza, la prenotazione si chiude subito e il template non ha bottoni
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const start = slot(64, 20);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await world.player({ order: [f.id, f2.id], auto: true });
    await linkWa(p.id);
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await legacyReportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s.gestoreId) });
    const t = await dispatch("player.conflict", p.id, "CONFLICT");
    expect(t.payloads).toEqual([`pcf:${b.id}:y`, `pcf:${b.id}:n`]);
    expect(t.params[3]).toBe("Campo allagato");
    expect(await resolvePlayerTap(t.payloads[0]!, p.id, "mc")).toMatchObject({ kind: "tap", tap: { command: "alt_request", args: { bookingId: b.id } } });
    // «No»: annulla la prenotazione (comando deterministico, non un messaggio al modello)
    expect(await resolvePlayerTap(t.payloads[1]!, p.id, "mn")).toEqual({
      kind: "tap",
      tap: { label: "No, grazie", command: "alt_decline", args: { bookingId: b.id }, idempotencyKey: "wa:btn:mn" },
    });
  });

  it("player.conflict (S3b, annullata subito): template prenotazione_annullata senza bottoni; fuori finestra niente testo di sessione dopo (D36)", async () => {
    const s = await world.structure();
    const f = await world.field(s.id);
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const start = slot(67, 20);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await world.player({ order: [f.id, f2.id], auto: true });
    const phone = await linkWa(p.id);
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await reportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s.gestoreId) });
    sent.whatsapp.length = 0;
    const t = await dispatch("player.conflict", p.id, "CONFLICT_CANCELLED");
    expect(t.payloads).toEqual([]);
    expect(t.params[3]).toBe("Campo allagato");
    expect(sent.whatsapp.some((m) => m.to === phone)).toBe(false);
  });

  it("player.conflict annullata, finestra aperta: un solo messaggio libero con l'offerta dentro, niente template", async () => {
    const s = await world.structure();
    const f = await world.field(s.id);
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const start = slot(69, 20);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await world.player({ order: [f.id, f2.id], auto: true });
    const phone = await linkWa(p.id, true);
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await reportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s.gestoreId) });
    sent.whatsapp.length = 0;
    sent.whatsappTemplates.length = 0;
    (env as Record<string, unknown>).TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED = "tpl";
    try {
      const [row] = await outbox({ kind: "player.conflict", userId: p.id });
      await processRow({ ...row!, attempts: 1 });
    } finally {
      (env as Record<string, unknown>).TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED = undefined;
    }
    expect(sent.whatsappTemplates).toHaveLength(0);
    const msgs = sent.whatsapp.filter((m) => m.to === phone);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.text).toContain("Vuoi che cerchi un altro campo alla stessa ora?");
  });

  it("offerta WhatsApp rifiutata (Meta ha chiuso la finestra): nessun errore, nota per il modello «forse non recapitata»", async () => {
    const s = await world.structure();
    const f = await world.field(s.id);
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const start = slot(68, 20);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await world.player({ order: [f.id, f2.id], auto: true });
    const phone = await linkWa(p.id, true);
    const { loadConversation } = await import("../../src/agent/state");
    await loadConversation("whatsapp", phone, { id: p.id, role: "player" });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await reportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s.gestoreId) });
    const telnyx = await import("../../src/metering/providers/telnyx");
    const spy = vi.spyOn(telnyx, "sendWhatsAppText").mockRejectedValue(new ProviderError("fuori finestra", "telnyx", false, "10015"));
    try {
      const t = await dispatch("player.conflict", p.id, "CONFLICT_CANCELLED");
      expect(t.payloads).toEqual([]);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    const { flushPlayerNotices } = await import("../../src/channels/dispatcher");
    await flushPlayerNotices();
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, phone));
    const notes = (conv!.scope as { agent: { notes: string[] } }).agent.notes;
    expect(notes.some((n) => n.includes("Offerta forse non recapitata") && n.includes("riproponila"))).toBe(true);
  });

  it("finestra chiusa, template a corpo fisso: la cronologia non porta l'offerta e il «sì» non e' armato (D36)", async () => {
    const s = await world.structure();
    const f = await world.field(s.id);
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const start = slot(70, 20);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await world.player({ order: [f.id, f2.id], auto: true });
    const phone = await linkWa(p.id); // nessun messaggio ricevuto: finestra chiusa
    const { loadConversation } = await import("../../src/agent/state");
    await loadConversation("whatsapp", phone, { id: p.id, role: "player" });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await reportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s.gestoreId) });
    await dispatch("player.conflict", p.id, "CONFLICT_CANCELLED");
    const { flushPlayerNotices } = await import("../../src/channels/dispatcher");
    await flushPlayerNotices();
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, phone));
    const scope = conv!.scope as { agent: { notes: string[] }; last?: { options?: { action?: { command?: string } }[] } };
    expect(scope.agent.notes.some((n) => n.includes("la struttura ha annullato la prenotazione"))).toBe(true);
    expect(scope.agent.notes.some((n) => n.includes("Offerta forse non recapitata") || n.includes("retry_search"))).toBe(false);
    expect(JSON.stringify(scope.last ?? {})).not.toContain("retry_search");
  });

  it("player.option_available (arbitraggio): pop:<optionId> si risolve in option_accept", async () => {
    const x = await offerScenario(65);
    const t = await dispatch("player.option_available", x.p.id, "OPTION");
    expect(t.payloads).toEqual([`pop:${x.opt.id}:y`, `pop:${x.opt.id}:n`]);
    expect(await resolvePlayerTap(t.payloads[0]!, x.p.id, "mo")).toMatchObject({ kind: "tap", tap: { command: "option_accept", args: { optionId: x.opt.id, searchId: x.sr.id } } });
  });

  it("player.search_exhausted: pex:<searchId> si risolve", async () => {
    const world = isolated();
    const s = await world.structure();
    const f = await world.field(s.id);
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const p = await world.player({ order: [f.id, f2.id] });
    await linkWa(p.id);
    const start = slot(66);
    const sr = await search(p.id, start);
    await answer(s, f.id, start, "no");
    await answer(s2, f2.id, start, "no");
    const t = await dispatch("player.search_exhausted", p.id, "EXHAUSTED");
    expect(t.payloads).toEqual([`pex:${sr.id}`]);
    expect(await resolvePlayerTap(t.payloads[0]!, p.id, "me")).toMatchObject({ kind: "tap", tap: { label: "Sì, riproviamo" } });
  });
});
