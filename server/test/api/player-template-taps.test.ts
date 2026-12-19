import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { schema } from "../../src/db/client";
import { resolvePlayerTap } from "../../src/channels/template-taps";
import { env } from "../../src/config/env";
import { ProviderError } from "../../src/metering/providers/errors";
import { processRow } from "../../src/channels/dispatcher";
import { reportConflict, requestMove, setDomainConfig } from "../../src/domain";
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
    // l'avviso è già nella memoria (dall'app): ciò che vale solo su WhatsApp resta una nota di quella chat (D76)
    const notes = (conv!.scope as { agent: { chatNotes: string[] } }).agent.chatNotes;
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
    const [app] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, p.id));
    const appNotes = (app!.scope as { agent: { notes: string[] } }).agent.notes;
    const scope = conv!.scope as { agent: { notes: string[]; chatNotes: string[] }; last?: { options?: { action?: { command?: string } }[] } };
    expect(appNotes.some((n) => n.includes("la struttura ha annullato la prenotazione"))).toBe(true);
    expect([...scope.agent.notes, ...scope.agent.chatNotes].some((n) => n.includes("Offerta forse non recapitata") || n.includes("retry_search"))).toBe(false);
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

/** Bottoni «Sì, cerca» / «No, grazie» (`prt:`) e «Sì, va bene» / «No, resta così» (`pmv:`) dei template fuori finestra (Trello #93, fase 2b). */
describe("bottoni dei template: annullamento con nuova ricerca (prt:) e richiesta di spostamento della struttura (pmv:)", () => {
  const phoneOf = async (userId: string) => {
    const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
    await db.insert(schema.channelLinks).values({ userId, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true });
    return phone;
  };
  const STALE = "Questa proposta non è più attiva.";
  const defaultKeys = "check,notice,option,conflict,exhausted";

  /** Invia la riga outbox con le env date (ripristinate dopo) e restituisce l'ultimo template partito. */
  const dispatchWith = async (kind: string, userId: string, envs: Record<string, string | undefined>) => {
    const [row] = await outbox({ kind, userId });
    expect(row).toBeTruthy();
    const e = env as Record<string, unknown>;
    const prev = Object.fromEntries(Object.keys(envs).map((k) => [k, e[k]]));
    Object.assign(e, envs);
    try {
      await processRow({ ...row!, attempts: 1 });
    } finally {
      Object.assign(e, prev);
    }
    return sent.whatsappTemplates[sent.whatsappTemplates.length - 1]!;
  };

  async function cancelled(day: number) {
    const s = await world.structure();
    const f = await world.field(s.id);
    const s2 = await world.structure();
    const f2 = await world.field(s2.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await world.player({ order: [f.id, f2.id], auto: true });
    const phone = await phoneOf(p.id);
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    await reportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: gestoreActor(s.gestoreId) });
    return { s, p, b, phone, start };
  }
  const searchesOf = (userId: string) => db.select().from(schema.searches).where(eq(schema.searches.userId, userId));
  const RETRY = { TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY: "tpl_retry" };

  it("prenotazione annullata con offerta: i payload prt: partono solo con la chiave conflictCancelledRetry; con l'env vuota ripiega su prenotazione_annullata senza bottoni", async () => {
    const a = await cancelled(100);
    const off = await dispatchWith("player.conflict", a.p.id, { ...RETRY, TELNYX_WA_TEMPLATE_BUTTON_KEYS: defaultKeys });
    expect(off.name).toBe("tpl_retry");
    expect(off.payloads).toEqual([]);
    const b = await cancelled(101);
    const on = await dispatchWith("player.conflict", b.p.id, { ...RETRY, TELNYX_WA_TEMPLATE_BUTTON_KEYS: `${defaultKeys},conflictCancelledRetry` });
    expect(on.payloads).toEqual([`prt:${b.b.id}:y`, `prt:${b.b.id}:n`]);
    const c = await cancelled(102);
    const fb = await dispatchWith("player.conflict", c.p.id, {
      TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED: "tpl_cancelled",
      TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY: undefined,
      TELNYX_WA_TEMPLATE_BUTTON_KEYS: `${defaultKeys},conflictCancelledRetry`,
    });
    expect(fb.name).toBe("tpl_cancelled");
    expect(fb.payloads).toEqual([]);
  });

  it("prt:y esegue retry_search una sola volta (stesso messageId e messageId diverso); poi il tocco è stantio", async () => {
    const x = await cancelled(103);
    const tap = await resolvePlayerTap(`prt:${x.b.id}:y`, x.p.id, "r1");
    expect(tap).toEqual({ kind: "tap", tap: { label: "Sì, cerca", command: "retry_search", args: { bookingId: x.b.id }, idempotencyKey: "wa:btn:r1" } });
    const msgId = randomUUID();
    expect((await tapWith(x.phone, `prt:${x.b.id}:y`, "Sì, cerca", msgId)).status).toBe(200);
    await vi.waitFor(async () => expect(await searchesOf(x.p.id)).toHaveLength(2), { timeout: 10_000 });
    await tapWith(x.phone, `prt:${x.b.id}:y`, "Sì, cerca", msgId);
    // l ultimo tocco (messageId nuovo) ha sempre una risposta: quando arriva i precedenti sono stati elaborati (coda per mittente)
    const seen = sent.whatsapp.filter((m) => m.to === x.phone).length;
    await tapWith(x.phone, `prt:${x.b.id}:y`, "Sì, cerca");
    await vi.waitFor(() => expect(sent.whatsapp.filter((m) => m.to === x.phone).length).toBeGreaterThan(seen), { timeout: 10_000 });
    expect(await searchesOf(x.p.id)).toHaveLength(2);
    expect(await resolvePlayerTap(`prt:${x.b.id}:y`, x.p.id, "r2")).toEqual({ kind: "stale" });
    expect(await resolvePlayerTap(`prt:${x.b.id}:n`, x.p.id, "r3")).toEqual({ kind: "stale" });
    const [conv] = await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, "whatsapp"), eq(schema.conversations.externalKey, x.phone)));
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv!.id));
    expect(msgs.some((m) => m.role === "user" && m.text === "Sì, cerca")).toBe(true);
  });

  it("prt:n esegue retry_skip (nessuna nuova ricerca); un altro giocatore riceve la risposta di proposta non più attiva", async () => {
    const x = await cancelled(104);
    expect(await resolvePlayerTap(`prt:${x.b.id}:n`, x.p.id, "r4")).toEqual({ kind: "tap", tap: { label: "No, grazie", command: "retry_skip", args: { bookingId: x.b.id }, idempotencyKey: "wa:btn:r4" } });
    sent.whatsapp.length = 0;
    await tapWith(x.phone, `prt:${x.b.id}:n`, "No, grazie");
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === x.phone)).toBe(true), { timeout: 10_000 });
    expect(sent.whatsapp.some((m) => m.to === x.phone && m.text === STALE)).toBe(false);
    expect(sent.whatsapp.some((m) => m.to === x.phone && m.text === "Va bene, non cerco altro.")).toBe(true);
    expect(await searchesOf(x.p.id)).toHaveLength(1);

    const intruder = await world.player({});
    const phone = await phoneOf(intruder.id);
    expect(await resolvePlayerTap(`prt:${x.b.id}:y`, intruder.id, "r5")).toEqual({ kind: "stale" });
    await tapWith(phone, `prt:${x.b.id}:y`, "Sì, cerca");
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === phone && m.text === STALE)).toBe(true), { timeout: 10_000 });
    expect(await searchesOf(x.p.id)).toHaveLength(1);
  });

  it("prt: dopo l inizio della partita: tocco stantio, nessuna ricerca", async () => {
    const x = await cancelled(105);
    expect(await resolvePlayerTap(`prt:${x.b.id}:y`, x.p.id, "r6")).toMatchObject({ kind: "tap" });
    await db.update(schema.bookings).set({ startAt: new Date(Date.now() - 3600_000), endAt: new Date(Date.now() - 1800_000) }).where(eq(schema.bookings.id, x.b.id));
    expect(await resolvePlayerTap(`prt:${x.b.id}:y`, x.p.id, "r7")).toEqual({ kind: "stale" });
    expect(await resolvePlayerTap(`prt:${x.b.id}:n`, x.p.id, "r8")).toEqual({ kind: "stale" });
    await tapWith(x.phone, `prt:${x.b.id}:y`, "Sì, cerca");
    await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === x.phone && m.text === STALE)).toBe(true), { timeout: 10_000 });
    expect(await searchesOf(x.p.id)).toHaveLength(1);
  });

  describe("richiesta di spostamento della struttura (pmv:)", () => {
    beforeAll(() => setDomainConfig({ moveRequests: true }));
    afterAll(() => setDomainConfig({ moveRequests: false }));
    const MOVE = { TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER: "tpl_move_player" };

    async function asked(day: number, by: "gestore" | "player" = "gestore", onDecline?: "keep" | "cancel", w: World = world) {
      const s = await w.structure();
      const f = await w.field(s.id);
      const f2 = await w.field(s.id, { priceCents: 9500, name: `Arena-${w.tag}` });
      const start = slot(day, 20);
      await delegate(s, f.id, start);
      const p = await w.player({ order: [f.id], auto: true });
      const phone = await phoneOf(p.id);
      const b = (await bookingOfSearch((await search(p.id, start)).id))!;
      await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.bookingId, b.id));
      const actor = by === "gestore" ? gestoreActor(s.gestoreId) : { userId: p.id, role: "player" as const, channel: "pwa" as const };
      const r = await requestMove({ bookingId: b.id, startAt: slot(day, 22), fieldId: by === "gestore" ? f2.id : undefined, note: "Serve il campo", oldSlot: { outcome: "open" }, onDecline, actor });
      expect(r.status).toBe("requested");
      return { s, f, f2, p, b, phone, to: slot(day, 22), requestId: (r as { requestId: string }).requestId };
    }
    const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
    const requestRow = async (id: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id)))[0]!;

    it("i payload pmv: partono solo con la chiave moveRequestPlayer", async () => {
      const a = await asked(110);
      const off = await dispatchWith("player.move_request", a.p.id, { ...MOVE, TELNYX_WA_TEMPLATE_BUTTON_KEYS: defaultKeys });
      expect(off.name).toBe("tpl_move_player");
      expect(off.payloads).toEqual([]);
      const b = await asked(111);
      const on = await dispatchWith("player.move_request", b.p.id, { ...MOVE, TELNYX_WA_TEMPLATE_BUTTON_KEYS: `${defaultKeys},moveRequestPlayer` });
      expect(on.payloads).toEqual([`pmv:${b.requestId}:y`, `pmv:${b.requestId}:n`]);
      expect(on.params).toHaveLength(6);
      expect(on.params[5]).toBe("Serve il campo");
    });

    it("env del giocatore vuota: mai il template del gestore (con o senza la chiave moveRequest), solo il messaggio di sessione", async () => {
      for (const [i, keys] of [defaultKeys, `${defaultKeys},moveRequest`].entries()) {
        const x = await asked(117 + i * 2);
        const before = sent.whatsappTemplates.length;
        sent.whatsapp.length = 0;
        const [row] = await outbox({ kind: "player.move_request", userId: x.p.id });
        const e = env as Record<string, unknown>;
        const prev = { a: e.TELNYX_WA_TEMPLATE_MOVE_REQUEST, b: e.TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER, k: e.TELNYX_WA_TEMPLATE_BUTTON_KEYS };
        Object.assign(e, { TELNYX_WA_TEMPLATE_MOVE_REQUEST: "tpl_move_gestore", TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER: undefined, TELNYX_WA_TEMPLATE_BUTTON_KEYS: keys });
        try {
          await processRow({ ...row!, attempts: 1 });
        } finally {
          Object.assign(e, { TELNYX_WA_TEMPLATE_MOVE_REQUEST: prev.a, TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER: prev.b, TELNYX_WA_TEMPLATE_BUTTON_KEYS: prev.k });
        }
        expect(sent.whatsappTemplates).toHaveLength(before);
        expect(sent.whatsapp.some((m) => m.to === x.phone)).toBe(true);
      }
    });

    it("pmv:y accetta lo spostamento una sola volta (il tocco è la conferma); poi il tocco è stantio", async () => {
      const x = await asked(113);
      expect(await resolvePlayerTap(`pmv:${x.requestId}:y`, x.p.id, "v1")).toEqual({
        kind: "tap",
        tap: { label: "Sì, va bene", command: "p_move_answer", args: { requestId: x.requestId, bookingId: x.b.id, answer: "accept" }, idempotencyKey: "wa:btn:v1" },
      });
      const msgId = randomUUID();
      expect((await tapWith(x.phone, `pmv:${x.requestId}:y`, "Sì, va bene", msgId)).status).toBe(200);
      await vi.waitFor(async () => expect((await requestRow(x.requestId)).status).toBe("accepted"), { timeout: 10_000 });
      const moved = await bookingRow(x.b.id);
      expect(moved.fieldId).toBe(x.f2.id);
      expect(moved.startAt.getTime()).toBe(x.to.getTime());
      await tapWith(x.phone, `pmv:${x.requestId}:y`, "Sì, va bene", msgId);
      const seen = sent.whatsapp.filter((m) => m.to === x.phone).length;
      await tapWith(x.phone, `pmv:${x.requestId}:y`, "Sì, va bene");
      await vi.waitFor(() => expect(sent.whatsapp.filter((m) => m.to === x.phone).length).toBeGreaterThan(seen), { timeout: 10_000 });
      expect((await bookingRow(x.b.id)).startAt.getTime()).toBe(x.to.getTime());
      expect(await outbox({ kind: "gestore.move_result", bookingId: x.b.id })).toHaveLength(1);
      expect(await resolvePlayerTap(`pmv:${x.requestId}:y`, x.p.id, "v2")).toEqual({ kind: "stale" });
      const [conv] = await db.select().from(schema.conversations).where(and(eq(schema.conversations.channel, "whatsapp"), eq(schema.conversations.externalKey, x.phone)));
      const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv!.id));
      expect(msgs.some((m) => m.role === "user" && m.text === "Sì, va bene")).toBe(true);
    });

    const w111 = isolated();

    it("proposta che annulla (#111): template richiesta_spostamento_annulla con i bottoni pmv; senza la sua env vale quello di sempre; senza la chiave niente payload", async () => {
      const CANCEL = { TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER_CANCEL: "tpl_move_cancel" };
      const a = await asked(130, "gestore", "cancel", w111);
      const on = await dispatchWith("player.move_request", a.p.id, { ...MOVE, ...CANCEL, TELNYX_WA_TEMPLATE_BUTTON_KEYS: `${defaultKeys},moveRequestPlayerCancel` });
      expect(on.name).toBe("tpl_move_cancel");
      expect(on.payloads).toEqual([`pmv:${a.requestId}:y`, `pmv:${a.requestId}:n`]);
      expect(on.params).toHaveLength(6);
      const b = await asked(131, "gestore", "cancel", w111);
      const noKey = await dispatchWith("player.move_request", b.p.id, { ...MOVE, ...CANCEL, TELNYX_WA_TEMPLATE_BUTTON_KEYS: defaultKeys });
      expect(noKey.name).toBe("tpl_move_cancel");
      expect(noKey.payloads).toEqual([]);
      // env del template nuovo vuota: il template di sempre, stessi parametri e bottoni (chiave moveRequestPlayer)
      const c = await asked(132, "gestore", "cancel", w111);
      const fallback = await dispatchWith("player.move_request", c.p.id, { ...MOVE, TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER_CANCEL: undefined, TELNYX_WA_TEMPLATE_BUTTON_KEYS: `${defaultKeys},moveRequestPlayer` });
      expect(fallback.name).toBe("tpl_move_player");
      expect(fallback.payloads).toEqual([`pmv:${c.requestId}:y`, `pmv:${c.requestId}:n`]);
      expect(fallback.params).toHaveLength(6);
      // keep: sempre il template di prima
      const d = await asked(133, "gestore", "keep", w111);
      const keep = await dispatchWith("player.move_request", d.p.id, { ...MOVE, ...CANCEL, TELNYX_WA_TEMPLATE_BUTTON_KEYS: `${defaultKeys},moveRequestPlayer,moveRequestPlayerCancel` });
      expect(keep.name).toBe("tpl_move_player");
    });

    it("pmv:n su una proposta che annulla non annulla: etichetta «No, annulla», risposta «Confermi?», la richiesta resta in attesa", async () => {
      const x = await asked(134, "gestore", "cancel", w111);
      expect(await resolvePlayerTap(`pmv:${x.requestId}:n`, x.p.id, "v9")).toMatchObject({ kind: "tap", tap: { label: "No, annulla", command: "p_move_answer", args: { answer: "decline" } } });
      await tapWith(x.phone, `pmv:${x.requestId}:n`, "No, annulla");
      await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === x.phone && /Se rifiuti, la prenotazione di .+ viene annullata\. Confermi\?/.test(m.text))).toBe(true), { timeout: 10_000 });
      expect((await requestRow(x.requestId)).status).toBe("pending");
      expect((await bookingRow(x.b.id)).status).toBe("BOOKED");
      expect(await outbox({ kind: "gestore.move_result", bookingId: x.b.id })).toHaveLength(0);
      // il tocco su «Sì, va bene» accetta come sempre
      await tapWith(x.phone, `pmv:${x.requestId}:y`, "Sì, va bene");
      await vi.waitFor(async () => expect((await requestRow(x.requestId)).status).toBe("accepted"), { timeout: 10_000 });
    });

    it("pmv:n rifiuta (la prenotazione resta com'è, una sola volta)", async () => {
      const x = await asked(114);
      expect(await resolvePlayerTap(`pmv:${x.requestId}:n`, x.p.id, "v3")).toMatchObject({ kind: "tap", tap: { label: "No, resta così", command: "p_move_answer", args: { answer: "decline" } } });
      const msgId = randomUUID();
      await tapWith(x.phone, `pmv:${x.requestId}:n`, "No, resta così", msgId);
      await vi.waitFor(async () => expect((await requestRow(x.requestId)).status).toBe("declined"), { timeout: 10_000 });
      await tapWith(x.phone, `pmv:${x.requestId}:n`, "No, resta così", msgId);
      const seen = sent.whatsapp.filter((m) => m.to === x.phone).length;
      await tapWith(x.phone, `pmv:${x.requestId}:n`, "No, resta così");
      await vi.waitFor(() => expect(sent.whatsapp.filter((m) => m.to === x.phone).length).toBeGreaterThan(seen), { timeout: 10_000 });
      const b = await bookingRow(x.b.id);
      expect(b.fieldId).toBe(x.f.id);
      expect(b.startAt.getTime()).toBe(x.b.startAt.getTime());
      expect(await outbox({ kind: "gestore.move_result", bookingId: x.b.id })).toHaveLength(1);
    });

    it("richiesta non più in attesa, di un altro giocatore o fatta dal giocatore stesso: risposta di proposta non più attiva, nulla cambia", async () => {
      const x = await asked(115);
      const intruder = await world.player({});
      const phone = await phoneOf(intruder.id);
      expect(await resolvePlayerTap(`pmv:${x.requestId}:y`, intruder.id, "v4")).toEqual({ kind: "stale" });
      await tapWith(phone, `pmv:${x.requestId}:y`, "Sì, va bene");
      await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === phone && m.text === STALE)).toBe(true), { timeout: 10_000 });
      expect((await requestRow(x.requestId)).status).toBe("pending");
      expect((await bookingRow(x.b.id)).startAt.getTime()).toBe(x.b.startAt.getTime());
      // ritirata/chiusa: stantia
      await db.update(schema.changeRequests).set({ status: "cancelled" }).where(eq(schema.changeRequests.id, x.requestId));
      expect(await resolvePlayerTap(`pmv:${x.requestId}:y`, x.p.id, "v5")).toEqual({ kind: "stale" });
      sent.whatsapp.length = 0;
      await tapWith(x.phone, `pmv:${x.requestId}:y`, "Sì, va bene");
      await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === x.phone && m.text === STALE)).toBe(true), { timeout: 10_000 });
      // scaduta ma ancora pending (lo sweep non è passato): stantia, e nulla cambia
      const z = await asked(118);
      await db.update(schema.changeRequests).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(schema.changeRequests.id, z.requestId));
      expect(await resolvePlayerTap(`pmv:${z.requestId}:y`, z.p.id, "v8")).toEqual({ kind: "stale" });
      sent.whatsapp.length = 0;
      await tapWith(z.phone, `pmv:${z.requestId}:y`, "Sì, va bene");
      await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.to === z.phone && m.text === STALE)).toBe(true), { timeout: 10_000 });
      expect((await bookingRow(z.b.id)).startAt.getTime()).toBe(z.b.startAt.getTime());
      // la richiesta è del giocatore (risponde il gestore): il suo pmv: non vale
      const y = await asked(116, "player");
      expect(await resolvePlayerTap(`pmv:${y.requestId}:y`, y.p.id, "v6")).toEqual({ kind: "stale" });
      expect(await resolvePlayerTap(`pmv:${randomUUID()}:y`, y.p.id, "v7")).toEqual({ kind: "stale" });
    });
  });
});
