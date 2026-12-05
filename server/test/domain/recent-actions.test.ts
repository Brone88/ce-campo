/**
 * Ponte fra telefono e chat per i gestori (D38): il registro porta canale e struttura, una lettura alimenta il blocco
 * «Già fatto al telefono» in chat e la variabile `recent_actions` al telefono.
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { World, bookedSlot, bookingOfSearch, checkFor, closeDb, closeSeen, db, delegate, gestoreActor, hasDb, migrateOnce, plus, resetConfig, schema, search, slot } from "./helpers";
import { dayRange, openSlots, previewOpenSlots, reopenClosure, addBookingNote, answerCheck, answerMoveRequest, cancelMoveRequest, recordExternalEvent, removeBookingNote, removeExternalEvent, reportConflict, requestMove, setDomainConfig, updateExternalEvent } from "../../src/domain";
import type { Actor } from "../../src/domain/commands";
import { audit } from "../../src/domain/tx";
import * as recent from "../../src/channels/recent-actions";
import {
  CHAT_SIDE_CHANNELS,
  MAX_ITEMS,
  VOICE_MAX_CHARS,
  VOICE_SIDE_CHANNELS,
  formatForChat,
  formatForVoice,
  intervalPhrase,
  recentActions,
  type RecentAction,
} from "../../src/channels/recent-actions";
import { baseVoiceVariables } from "../../src/channels/templates";
import { buildAssistantVariables, prepareAssistantVariables } from "../../src/channels/voice-variables";
import { setVoiceContext } from "../../src/channels/voice-context";
import { buildInstructions } from "../../src/agent/prompt";
import { loadConversation } from "../../src/agent/state";
import { makeTurn } from "../../src/agent/turn";
import { localToUtc } from "../../src/domain/time";

const rome = (y: number, m: number, d: number, h: number, mi = 0) => localToUtc(y, m, d, h, mi);
const act = (over: Partial<RecentAction>): RecentAction => ({ at: new Date("2037-06-01T10:00:00Z"), type: "external.booking.recorded", structureName: "Sporting", fieldName: "Campo di marte", ...over });

describe("recent-actions: formato (puro)", () => {
  it("parole per tipo, Europe/Rome, mezzanotte e ora legale", () => {
    const sat = rome(2037, 11, 28, 15);
    const items = [
        act({ from: sat, to: rome(2037, 11, 28, 17), kind: "busy" }),
        act({ from: sat, to: rome(2037, 11, 28, 17), kind: "closed" }),
        act({ type: "external.booking.released", from: sat, to: rome(2037, 11, 28, 17), kind: "busy" }),
        act({ type: "booking.conflict.reported", fieldName: "Campo 2", code: "CC-7K4M", from: rome(2037, 11, 28, 19), reason: "closure" }),
        act({ type: "booking.note.added", fieldName: "Campo 2", code: "CC-7K4M", from: rome(2037, 11, 28, 19) }),
        act({ type: "availability.check.answered", fieldName: "Campo 2", from: rome(2037, 11, 28, 19), answer: "yes", footballType: 5 }),
        act({ type: "availability.check.answered", fieldName: null, from: rome(2037, 11, 28, 19), answer: "no", footballType: 5 }),
        act({ type: "booking.move.requested", fieldName: "Campo 2", code: "CC-7K4M", from: rome(2037, 11, 28, 19), toFieldName: "Campo 3", toFrom: rome(2037, 11, 29, 18) }),
        act({ type: "booking.moved", fieldName: "Campo 2", code: "CC-7K4M", from: rome(2037, 11, 28, 19), toFieldName: "Campo 2", toFrom: rome(2037, 11, 29, 18) }),
        act({ type: "booking.move.declined", fieldName: "Campo 2", code: "CC-7K4M", from: rome(2037, 11, 28, 19) }),
    ];
    // il tetto e' di 5 righe: si formattano a gruppi
    const lines = [...formatForChat(items.slice(0, 5), false), ...formatForChat(items.slice(5), false)];
    expect(lines).toEqual([
      "Campo di marte segnato occupato sabato 28 novembre dalle 15:00 alle 17:00",
      "Campo di marte segnato chiuso sabato 28 novembre dalle 15:00 alle 17:00",
      "Campo di marte liberato sabato 28 novembre dalle 15:00 alle 17:00",
      "Prenotazione #CC-7K4M (Campo 2, sabato 28 novembre alle 19:00) annullata per chiusura",
      "Avviso inviato al giocatore sulla prenotazione #CC-7K4M (Campo 2, sabato 28 novembre alle 19:00)",
      "Verifica calcio a 5 di sabato 28 novembre alle 19:00: risposto sì (Campo 2)",
      "Verifica calcio a 5 di sabato 28 novembre alle 19:00: risposto no",
      "Spostamento della prenotazione #CC-7K4M (Campo 2, sabato 28 novembre alle 19:00) richiesto: Campo 3, domenica 29 novembre alle 18:00",
      "Spostamento della prenotazione #CC-7K4M (Campo 2, sabato 28 novembre alle 19:00) accettato: ora Campo 2, domenica 29 novembre alle 18:00",
      "Spostamento della prenotazione #CC-7K4M (Campo 2, sabato 28 novembre alle 19:00) rifiutato",
    ]);
  });

  it("l'ordine e' dal piu' recente; tutto il giorno, mezzanotte, giorni diversi, ora legale", () => {
    expect(intervalPhrase(rome(2037, 11, 28, 0), rome(2037, 11, 28, 23, 59))).toBe("sabato 28 novembre tutto il giorno");
    expect(intervalPhrase(rome(2037, 11, 28, 0), rome(2037, 11, 29, 0))).toBe("sabato 28 novembre tutto il giorno");
    expect(intervalPhrase(rome(2037, 11, 28, 22), rome(2037, 11, 29, 0))).toBe("sabato 28 novembre dalle 22:00 alle 00:00");
    expect(intervalPhrase(rome(2037, 11, 28, 22), rome(2037, 11, 29, 8))).toBe("da sabato 28 novembre alle 22:00 a domenica 29 novembre alle 08:00");
    // giorno del cambio all'ora legale (29 marzo 2037): 01:00 CET e 10:00 CEST
    expect(intervalPhrase(rome(2037, 3, 29, 10), rome(2037, 3, 29, 11))).toBe("domenica 29 marzo dalle 10:00 alle 11:00");
    const lines = formatForChat([act({ at: new Date("2037-06-01T08:00:00Z"), fieldName: "Vecchio" }), act({ at: new Date("2037-06-01T09:00:00Z"), fieldName: "Nuovo" })], false);
    expect(lines[0]).toContain("Nuovo");
  });

  it("massimo 5 e «e altre N»; prefisso della struttura solo con piu' strutture", () => {
    const many = Array.from({ length: 8 }, (_, i) => act({ at: new Date(Date.UTC(2037, 5, 1, 10, i)), from: rome(2037, 11, 28, 15), to: rome(2037, 11, 28, 16) }));
    const lines = formatForChat(many, false);
    expect(lines).toHaveLength(MAX_ITEMS + 1);
    expect(lines.at(-1)).toBe("e altre 3");
    expect(lines[0]).not.toContain("Sporting ·");
    expect(formatForChat(many.slice(0, 1), true)[0]).toMatch(/^Sporting · Campo di marte segnato occupato/);
    expect(formatForVoice(many, false).endsWith("; e altre 3")).toBe(true);
  });

  it("voce: taglio a 600 caratteri a confine di azione, niente codici, nomi o testo libero", () => {
    const long = Array.from({ length: 5 }, (_, i) =>
      act({ at: new Date(Date.UTC(2037, 5, 1, 10, i)), type: "booking.conflict.reported", fieldName: "Campo ".padEnd(100, "x"), code: "CC-7K4M", from: rome(2037, 11, 28, 19), reason: "other" }),
    );
    const v = formatForVoice(long, false);
    expect(v.length).toBeLessThanOrEqual(VOICE_MAX_CHARS);
    expect(v).toMatch(/e altre \d+$/);
    expect(v).not.toContain("CC-7K4M");
    expect(v).not.toContain("#");
    const one = formatForVoice([act({ type: "booking.note.added", code: "CC-7K4M", from: rome(2037, 11, 28, 19) })], false);
    expect(one).toBe("Avviso inviato al giocatore sulla prenotazione (Campo di marte, sabato 28 novembre alle 19:00)");
    expect(formatForVoice([], false)).toBe("");
    // una sola riga piu' lunga del limite: tagliata, non «e altre N»
    const huge = formatForVoice([act({ fieldName: "C".repeat(800), from: rome(2037, 11, 28, 15), to: rome(2037, 11, 28, 16) })], false);
    expect(huge.length).toBeLessThanOrEqual(VOICE_MAX_CHARS);
    expect(huge.startsWith("CCC")).toBe(true);
    // un solo avanzo: «e un'altra»; nessun «()» senza campo e orario
    const six = Array.from({ length: 6 }, (_, i) => act({ at: new Date(Date.UTC(2037, 5, 1, 10, i)), from: rome(2037, 11, 28, 15), to: rome(2037, 11, 28, 16) }));
    expect(formatForChat(six, false).at(-1)).toBe("e un'altra");
    expect(formatForVoice([act({ type: "booking.note.added", fieldName: null, from: undefined })], false)).toBe("Avviso inviato al giocatore sulla prenotazione");
  });

  it("baseVoiceVariables: recent_actions e' sempre presente e vuota", () => {
    for (const mode of ["inbound", "availability_check", "booking_notice", "booking_cancelled", "move_request", "move_result"]) {
      expect(baseVoiceVariables(mode).recent_actions).toBe("");
    }
  });
});

describe.skipIf(!hasDb)("recent-actions: registro, ponte in chat e al telefono", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => {
    resetConfig();
    setDomainConfig({ moveRequests: true });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    setDomainConfig({ moveRequests: false });
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const voiceActor = (userId: string | null): Actor => ({ userId, role: "gestore", channel: "voice" });
  const payloadOf = async (type: string, entityId: string) => {
    const rows = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, entityId));
    return rows.filter((r) => r.type === type).map((r) => r.payload as Record<string, unknown>);
  };
  async function setup() {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id, { name: "Campo di marte" });
    return { w, s, f };
  }
  const voiceOf = (s: { id: string }) => recentActions({ structureIds: [s.id], channels: VOICE_SIDE_CHANNELS });

  it("ogni comando scrive canale e struttura nel registro", async () => {
    const { s, f } = await setup();
    const ev = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(1, 15), to: slot(1, 17), kind: "closed", actor: voiceActor(s.gestoreId) });
    expect(ev.status).toBe("applied");
    expect((await payloadOf("external.booking.recorded", ev.eventId!))[0]).toMatchObject({ channel: "voice", structureId: s.id, kind: "closed" });
    const up = await updateExternalEvent({ eventId: ev.eventId!, from: slot(1, 15), to: slot(1, 18), kind: "closed", actor: gestoreActor(s.gestoreId) });
    expect((await payloadOf("external.booking.released", ev.eventId!))[0]).toMatchObject({ channel: "pwa", structureId: s.id });
    expect((await payloadOf("external.booking.recorded", up.eventId!))[0]).toMatchObject({ channel: "pwa", structureId: s.id, replaces: ev.eventId });
  });

  it("«Segna disponibile» (#103): una riga «segnato disponibile» (R1), più orari separati (R2), niente per il passato, niente per le righe senza perField", async () => {
    const { s, f } = await setup();
    const d = 40;
    const r = await openSlots(s.id, { kind: "multiple", fieldId: f.id, from: slot(d, 18, 30), to: slot(d, 21, 30) }, gestoreActor(s.gestoreId));
    expect(r.status).toBe("applied");
    const fromChat = async () => formatForVoice(await recentActions({ structureIds: [s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(await fromChat()).toBe(`Campo di marte segnato disponibile ${intervalPhrase(slot(d, 18, 30), slot(d, 21, 30))}`);
    expect(await fromChat()).not.toContain("CC-");

    // due intervalli separati nella stessa apertura → R2
    const g = await setup();
    const g2 = await openSlots(g.s.id, { kind: "multi", slots: [{ fieldId: g.f.id, startAt: slot(d, 15, 30) }, { fieldId: g.f.id, startAt: slot(d + 2, 20) }] }, gestoreActor(g.s.gestoreId));
    expect(g2.status).toBe("applied");
    const several = formatForVoice(await recentActions({ structureIds: [g.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(several).toMatch(/^Campo di marte segnato disponibile in 2 orari, da .+ a .+$/);

    // righe di prima di perField: nessuna riga; intervalli passati: nessuna riga
    const h = await setup();
    await audit(db, { type: "slots.opened", entityType: "structure", entityId: h.s.id, actorRole: "gestore", channel: "pwa", structureId: h.s.id, payload: { openingId: randomUUID(), fieldIds: [h.f.id], included: 1 } });
    await audit(db, { type: "slots.opened", entityType: "structure", entityId: h.s.id, actorRole: "gestore", channel: "pwa", structureId: h.s.id, payload: { openingId: randomUUID(), perField: [{ fieldId: h.f.id, ranges: [{ from: "2020-01-01T10:00:00Z", to: "2020-01-01T11:30:00Z" }] }] } });
    expect(await recentActions({ structureIds: [h.s.id], channels: CHAT_SIDE_CHANNELS })).toEqual([]);
  });

  it("«Segna disponibile» e poi occupato sullo stesso campo: nessuna riga per la parte coperta; con prenotazioni annullate il suffisso una volta e nessuna riga «Prenotazione annullata»", async () => {
    const { s, f } = await setup();
    const d = 45;
    await openSlots(s.id, { kind: "multiple", fieldId: f.id, from: slot(d, 18, 30), to: slot(d, 21, 30) }, gestoreActor(s.gestoreId));
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(d, 18, 30), to: slot(d, 20), actor: gestoreActor(s.gestoreId) });
    const lines = formatForChat(await recentActions({ structureIds: [s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(lines.some((l) => l.includes("segnato disponibile"))).toBe(true);
    expect(lines.find((l) => l.includes("segnato disponibile"))).toContain("dalle 20:00 alle 21:30");

    const y = await setup();
    const b = await bookedSlot(y.w, y.s, y.f, slot(d, 21, 30));
    const pv = (await previewOpenSlots(y.s.id, { kind: "multiple", fieldId: y.f.id, from: slot(d, 21, 30), to: slot(d, 23) }, { overwrite: true })) as { previewToken: string };
    const ow = await openSlots(y.s.id, { kind: "multiple", fieldId: y.f.id, from: slot(d, 21, 30), to: slot(d, 23) }, gestoreActor(y.s.gestoreId), { overwrite: true, previewToken: pv.previewToken });
    expect(ow.status).toBe("applied");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.b.id)))[0]!.status).toBe("CANCELLED");
    const out = formatForChat(await recentActions({ structureIds: [y.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(out.filter((l) => l.includes("(1 prenotazione annullata)"))).toHaveLength(1);
    expect(out.some((l) => l.startsWith("Prenotazione"))).toBe(false);
    expect(formatForVoice(await recentActions({ structureIds: [y.s.id], channels: CHAT_SIDE_CHANNELS }), false)).not.toContain("#");
  });

  it("filtra per struttura, canale e finestra; la voce e' letta dalla chat e il resto dal telefono", async () => {
    const { s, f } = await setup();
    const other = await setup();
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(2, 15), to: slot(2, 17), actor: voiceActor(s.gestoreId) });
    const got = await voiceOf(s);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ type: "external.booking.recorded", fieldName: "Campo di marte", kind: "busy", structureName: s.name });
    expect(await recentActions({ structureIds: [s.id], channels: CHAT_SIDE_CHANNELS })).toEqual([]);
    expect(await recentActions({ structureIds: [other.s.id], channels: VOICE_SIDE_CHANNELS })).toEqual([]);
    expect(await recentActions({ structureIds: [], channels: VOICE_SIDE_CHANNELS })).toEqual([]);
    // una riga di 49 ore fa esce dalla finestra
    const old = await db.insert(schema.eventsAudit).values({ type: "external.booking.recorded", entityType: "external_event", entityId: randomUUID(), actorRole: "gestore", createdAt: new Date(Date.now() - 49 * 3600_000), payload: { channel: "voice", structureId: other.s.id, fieldId: other.f.id, from: slot(3, 15), to: slot(3, 16), kind: "busy" } }).returning();
    expect(old).toHaveLength(1);
    expect(await recentActions({ structureIds: [other.s.id], channels: VOICE_SIDE_CHANNELS })).toEqual([]);
  });

  it("compattazione: occupazione tolta, sostituita o assorbita; slot passati esclusi", async () => {
    const { s, f } = await setup();
    const a = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(4, 15), to: slot(4, 17), actor: voiceActor(s.gestoreId) });
    await removeExternalEvent(a.eventId!, voiceActor(s.gestoreId));
    expect(await voiceOf(s)).toEqual([]);

    const b = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(5, 15), to: slot(5, 17), actor: voiceActor(s.gestoreId) });
    const c = await updateExternalEvent({ eventId: b.eventId!, from: slot(5, 15), to: slot(5, 18), kind: "busy", actor: voiceActor(s.gestoreId) });
    const rows = await voiceOf(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.to).toEqual(slot(5, 18));
    expect(c.status).toBe("applied");

    // doppione dello stesso (tipo, entita')
    await audit(db, { type: "external.booking.recorded", entityType: "external_event", entityId: c.eventId!, actorRole: "gestore", channel: "voice", structureId: s.id, payload: { fieldId: f.id, from: slot(5, 15), to: slot(5, 18), kind: "busy" } });
    expect(await voiceOf(s)).toHaveLength(1);

    // slot gia' finito
    const past = await setup();
    await audit(db, { type: "external.booking.recorded", entityType: "external_event", entityId: randomUUID(), actorRole: "gestore", channel: "voice", structureId: past.s.id, payload: { fieldId: past.f.id, from: plus(new Date(), -300), to: plus(new Date(), -240), kind: "busy" } });
    expect(await voiceOf(past.s)).toEqual([]);
  });

  async function booked() {
    const x = await setup();
    const start = slot(10, 20);
    await delegate(x.s, x.f.id, start);
    const f2 = await x.w.field(x.s.id, { name: "Campo 2" });
    const p = await x.w.player({ order: [x.f.id], auto: true });
    const sr = await search(p.id, start);
    const b = (await bookingOfSearch(sr.id))!;
    return { ...x, f2, p, b, start };
  }

  it("chiusura di struttura: una riga per serie con le prenotazioni annullate; mai il motivo, i codici o una riga per l'annullamento; la riapertura", async () => {
    const x = await booked();
    const actor = gestoreActor(x.s.gestoreId);
    const times = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
    const d11 = dayRange("2037-06-11", times)!;
    const d12 = dayRange("2037-06-12", times)!;
    const r = await closeSeen({ structureId: x.s.id, ranges: [d11, d12], note: "Ferie riservate", actor });
    expect(r.conflictBookingIds).toEqual([x.b.id]);
    const got = await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS });
    expect(got.map((g) => g.type)).toEqual(["structure.closure.recorded"]);
    const lines = formatForChat(got, false);
    expect(lines).toEqual(["Struttura chiusa da giovedì 11 giugno a venerdì 12 giugno (1 prenotazione annullata)"]);
    expect(lines.join(" ")).not.toContain("Ferie");
    expect(lines.join(" ")).not.toContain(x.b.code);
    expect(formatForVoice(got, false)).toBe(lines[0]);
    // il telefono non legge ciò che ha fatto lui, ma legge quello della chat
    expect(await voiceOf(x.s)).toEqual([]);

    // un giorno solo con ore, e una riapertura di un giorno
    const hours = { from: slot(20, 15), to: slot(20, 17) };
    await closeSeen({ structureId: x.s.id, ranges: [hours], actor });
    await reopenClosure({ structureId: x.s.id, ranges: [d11], actor });
    const after = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(after).toEqual(expect.arrayContaining(["Struttura chiusa venerdì 12 giugno tutto il giorno (1 prenotazione annullata)", "Struttura chiusa domenica 21 giugno dalle 15:00 alle 17:00"]));
    expect(after).toHaveLength(2);
    // riapertura di un intervallo chiuso prima della finestra: «riaperta»
    await reopenClosure({ structureId: x.s.id, ranges: [hours], actor });
    await reopenClosure({ structureId: x.s.id, ranges: [d12], actor });
    // niente più righe di chiusura: la prenotazione annullata torna a comparire da sola (la riga che la copriva non c'è più)
    const last = await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS });
    expect(last.map((g) => g.type)).toEqual(["booking.conflict.reported"]);
  });

  it("riapertura parziale di una chiusura per campo: il resto che resta chiuso compare ancora come «Campo X segnato chiuso»", async () => {
    const x = await setup();
    const actor = gestoreActor(x.s.gestoreId);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(2, 15), to: slot(2, 19), kind: "closed", actor });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [{ from: slot(2, 16), to: slot(2, 17) }], actor })).toEqual({ status: "applied" });
    const lines = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    // la lista intera: il resto ancora chiuso e la riapertura detta per campo, mai «Struttura di nuovo disponibile»
    expect([...lines].sort()).toEqual([
      "Campo di marte di nuovo disponibile mercoledì 3 giugno dalle 16:00 alle 17:00",
      "Campo di marte segnato chiuso mercoledì 3 giugno dalle 15:00 alle 16:00",
      "Campo di marte segnato chiuso mercoledì 3 giugno dalle 17:00 alle 19:00",
    ]);
    expect(lines.join(" ")).not.toContain("Struttura di nuovo disponibile");
  });

  it("chiusura di un campo e riapertura completa nella finestra: nessuna riga (si annullano), nemmeno «Campo di nuovo disponibile»", async () => {
    const x = await setup();
    const actor = gestoreActor(x.s.gestoreId);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(2, 15), to: slot(2, 19), kind: "closed", actor });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [{ from: slot(2, 15), to: slot(2, 19) }], actor })).toEqual({ status: "applied" });
    expect(formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false)).toEqual([]);
  });

  it("riapertura di un giorno chiuso solo in parte: il registro dice le ore riaperte davvero, non il giorno chiesto", async () => {
    const x = await setup();
    const actor = gestoreActor(x.s.gestoreId);
    const times = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
    const day = dayRange("2037-06-20", times)!;
    const band = { from: slot(19, 18), to: slot(19, 20) };
    await closeSeen({ structureId: x.s.id, ranges: [band], actor });
    await reopenClosure({ structureId: x.s.id, ranges: [day], actor });
    const rows = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, x.s.id));
    const released = rows.find((r) => r.type === "structure.closure.released")!;
    expect((released.payload as { ranges: Array<{ from: string; to: string }> }).ranges).toEqual([{ from: band.from.toISOString(), to: band.to.toISOString() }]);
    // chiusura e riapertura si annullano: nessuna riga «riaperta dalle 14 alle 18 / dalle 20 alle 23»
    expect(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS })).toEqual([]);
  });

  it("chiudi, riapri, richiudi nella finestra: la chiusura attiva resta; la riapertura e la prima chiusura si annullano", async () => {
    const x = await setup();
    const actor = gestoreActor(x.s.gestoreId);
    const times = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
    const d = dayRange("2037-06-15", times)!;
    await closeSeen({ structureId: x.s.id, ranges: [d], actor });
    await reopenClosure({ structureId: x.s.id, ranges: [d], actor });
    expect(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS })).toEqual([]);
    await closeSeen({ structureId: x.s.id, ranges: [d], actor });
    const got = await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS });
    expect(formatForChat(got, false)).toEqual(["Struttura chiusa lunedì 15 giugno tutto il giorno"]);
  });

  it("riapertura di una chiusura non vista nella finestra: «Struttura di nuovo disponibile …» e prefisso della struttura", () => {
    const from = rome(2037, 11, 28, 14);
    const to = rome(2037, 11, 28, 23);
    const a = act({ type: "structure.closure.released", fieldName: null, ranges: [{ from, to }], wholeDay: true });
    expect(formatForChat([a], false)).toEqual(["Struttura di nuovo disponibile sabato 28 novembre tutto il giorno"]);
    expect(formatForChat([a], true)).toEqual(["Sporting · Struttura di nuovo disponibile sabato 28 novembre tutto il giorno"]);
    expect(formatForChat([act({ type: "structure.closure.recorded", fieldName: null, ranges: [{ from, to }], cancelled: 2 })], false)).toEqual(["Struttura chiusa sabato 28 novembre dalle 14:00 alle 23:00 (2 prenotazioni annullate)"]);
  });

  it("chiusura di un campo solo (#118): «{campo} segnato chiuso …»; la riapertura della struttura la assorbe", async () => {
    const x = await booked();
    const actor = gestoreActor(x.s.gestoreId);
    const times = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
    const d14 = dayRange("2037-06-14", times)!;
    const d15 = dayRange("2037-06-15", times)!;
    // una chiusura di struttura il 15, una di un campo solo il 14
    await closeSeen({ structureId: x.s.id, ranges: [d15], actor });
    await closeSeen({ structureId: x.s.id, ranges: [d14], fieldId: x.f2.id, actor });
    const closures = async () => formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false).filter((l) => /chius/.test(l));
    let lines = await closures();
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(expect.arrayContaining(["Struttura chiusa lunedì 15 giugno tutto il giorno", `${x.f2.name} segnato chiuso domenica 14 giugno tutto il giorno`]));
    // riaprire la struttura il 14 e il 15: la riga del campo (14) sparisce per la parte riaperta, quella di struttura (15) anche
    await reopenClosure({ structureId: x.s.id, ranges: [d14, d15], actor });
    // la riapertura assorbe le due chiusure: niente righe di chiusura e niente «di nuovo disponibile» per la parte annullata
    lines = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(lines.filter((l) => /segnato chiuso|Struttura chiusa|di nuovo disponibile/.test(l))).toEqual([]);
  });

  describe("chiusura di un campo tolta dal dettaglio dell'evento (#118)", () => {
    const fieldClosure = async () => {
      const x = await setup();
      const actor = gestoreActor(x.s.gestoreId);
      expect(await closeSeen({ structureId: x.s.id, ranges: [{ from: slot(2, 15, 30), to: slot(2, 18, 30) }], fieldId: x.f.id, actor })).toMatchObject({ status: "applied" });
      const lines = async () => formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
      expect(await lines()).toEqual(["Campo di marte segnato chiuso mercoledì 3 giugno dalle 15:30 alle 18:30"]);
      const [ev] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, x.f.id));
      return { x, actor, lines, ev: ev! };
    };

    it("l'evento eliminato: la riga «segnato chiuso» sparisce", async () => {
      const { actor, lines, ev } = await fieldClosure();
      expect(await removeExternalEvent(ev.id, actor)).toMatchObject({ status: "applied" });
      expect(await lines()).toEqual([]);
    });

    it("l'evento accorciato: resta «segnato chiuso» solo per la parte che resta chiusa", async () => {
      const { actor, lines, ev } = await fieldClosure();
      expect(await updateExternalEvent({ eventId: ev.id, from: slot(2, 15, 30), to: slot(2, 17), kind: "closed", actor })).toMatchObject({ status: "applied" });
      const got = await lines();
      expect(got).toEqual(["Campo di marte segnato chiuso mercoledì 3 giugno dalle 15:30 alle 17:00"]);
    });

    it("«Segna disponibile» sopra la chiusura: nessuna riga «segnato chiuso», e nemmeno «di nuovo disponibile»", async () => {
      const { x, actor, lines } = await fieldClosure();
      const spec = { kind: "multiple" as const, fieldId: x.f.id, from: slot(2, 15, 30), to: slot(2, 18, 30) };
      const pv = (await previewOpenSlots(x.s.id, spec, { overwrite: true })) as { previewToken: string };
      expect(await openSlots(x.s.id, spec, actor, { overwrite: true, previewToken: pv.previewToken })).toMatchObject({ status: "applied" });
      expect((await lines()).filter((l) => l.includes("segnato chiuso"))).toEqual([]);
      expect((await lines()).filter((l) => l.includes("di nuovo disponibile"))).toEqual([]);
    });

    // campo chiuso, poi struttura chiusa sullo stesso intervallo: togliere il campo non lo riapre davvero, ma la riga del campo
    // dice comunque che il campo e' tornato disponibile (accanto alla chiusura di struttura)
    it("campo chiuso e poi struttura chiusa: l'evento eliminato lascia «di nuovo disponibile» accanto a «Struttura chiusa»", async () => {
      const { x, actor, lines, ev } = await fieldClosure();
      await closeSeen({ structureId: x.s.id, ranges: [{ from: slot(2, 15), to: slot(2, 19) }], actor });
      expect(await removeExternalEvent(ev.id, actor)).toMatchObject({ status: "applied" });
      const got = await lines();
      expect(got.filter((l) => l.includes("segnato chiuso"))).toEqual([]);
      expect(got.some((l) => l.startsWith("Struttura chiusa"))).toBe(true);
      expect(got.some((l) => l.includes("Campo di marte") && l.includes("di nuovo disponibile"))).toBe(true);
    });

    it("campo chiuso e poi struttura chiusa: «Segna disponibile» sul campo lascia la riga di disponibilita'", async () => {
      const { x, actor, lines } = await fieldClosure();
      await closeSeen({ structureId: x.s.id, ranges: [{ from: slot(2, 15), to: slot(2, 19) }], actor });
      const spec = { kind: "multiple" as const, fieldId: x.f.id, from: slot(2, 15, 30), to: slot(2, 18, 30) };
      const pv = (await previewOpenSlots(x.s.id, spec, { overwrite: true })) as { previewToken: string };
      expect(await openSlots(x.s.id, spec, actor, { overwrite: true, previewToken: pv.previewToken })).toMatchObject({ status: "applied" });
      const got = await lines();
      expect(got.filter((l) => l.includes("segnato chiuso"))).toEqual([]);
      expect(got.some((l) => l.startsWith("Struttura chiusa"))).toBe(true);
      expect(got.some((l) => l.includes("Campo di marte") && l.includes("disponibile") && !l.startsWith("Struttura"))).toBe(true);
    });
  });

  it("riapertura della struttura di una chiusura di un campo solo: nessuna riga, nemmeno «Struttura di nuovo disponibile»", async () => {
    const x = await setup();
    const actor = gestoreActor(x.s.gestoreId);
    await closeSeen({ structureId: x.s.id, ranges: [{ from: slot(2, 15), to: slot(2, 19) }], fieldId: x.f.id, actor });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [{ from: slot(2, 15), to: slot(2, 19) }], actor })).toEqual({ status: "applied" });
    expect(formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false)).toEqual([]);
  });

  it("riga pura: con fieldName «{campo} segnato chiuso …», con le prenotazioni annullate", () => {
    const from = rome(2037, 11, 28, 14);
    const to = rome(2037, 11, 28, 23);
    expect(formatForChat([act({ type: "structure.closure.recorded", fieldName: "Campo 2", ranges: [{ from, to }], wholeDay: true, cancelled: 1 })], false)).toEqual(["Campo 2 segnato chiuso sabato 28 novembre tutto il giorno (1 prenotazione annullata)"]);
  });

  it("avviso e spostamento fatti al telefono: nel registro; lo spostamento del giocatore no", async () => {
    const x = await booked();
    const n = await addBookingNote({ bookingId: x.b.id, text: "Le docce non funzionano", actor: voiceActor(x.s.gestoreId), idempotencyKey: `n-${randomUUID()}` });
    expect(n.status).toBe("applied");
    expect((await payloadOf("booking.note.added", x.b.id))[0]).toMatchObject({ channel: "voice", structureId: x.s.id });
    const mv = await requestMove({ bookingId: x.b.id, startAt: slot(11, 20), oldSlot: { outcome: "open" }, actor: voiceActor(x.s.gestoreId) });
    expect(mv.status).toBe("requested");
    const got = await voiceOf(x.s);
    expect(got.map((g) => g.type).sort()).toEqual(["booking.move.requested", "booking.note.added"]);
    const chat = formatForChat(got, false).join("\n");
    expect(chat).toContain(`#${x.b.code}`);
    const voice = formatForVoice(got, false);
    expect(voice).not.toContain(x.b.code);
    expect(voice).not.toContain("docce");
    expect(voice).not.toContain(x.p.name ?? "###");

    // chiesto dal giocatore (callee gestore escluso): attore player
    await audit(db, { type: "booking.move.requested", entityType: "booking", entityId: x.b.id, actorRole: "player", channel: "voice", structureId: x.s.id, payload: { requestId: randomUUID(), toStartAt: slot(12, 20), toEndAt: slot(12, 21) } });
    expect(await voiceOf(x.s)).toHaveLength(2);
  });

  it("la risposta di verifica data al telefono (attore di sistema) conta; quella in chat no", async () => {
    const x = await setup();
    const start = slot(20, 19);
    const p = await x.w.player({ order: [x.f.id], auto: true });
    await search(p.id, start);
    const c = await checkFor(x.f.id, start);
    expect(c).toBeTruthy();
    const r = await answerCheck({ checkId: c!.id, answer: "yes", actor: { userId: null, role: "system", channel: "voice" } });
    expect(r.status).not.toBe("rejected");
    const got = await voiceOf(x.s);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ type: "availability.check.answered", answer: "yes", footballType: 5 });
    expect(formatForChat(got, false)[0]).toMatch(/^Verifica calcio a 5 di .*: risposto sì \(Campo di marte\)$/);
    // la stessa risposta data in chat (gestore, pwa) non e' del telefono
    const start2 = slot(21, 19);
    await search(p.id, start2);
    const c2 = await checkFor(x.f.id, start2);
    await answerCheck({ checkId: c2!.id, answer: "yes", actor: gestoreActor(x.s.gestoreId) });
    expect(await voiceOf(x.s)).toHaveLength(1);
  });

  it("chat: il blocco «Già fatto al telefono» c'e' dopo un'azione al telefono; non c'e' per i giocatori, a vuoto, o con il lettore guasto", async () => {
    const { s, f } = await setup();
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(30, 15), to: slot(30, 17), actor: voiceActor(s.gestoreId) });
    const au = { id: s.gestoreId, role: "gestore" as const, name: "Gestore", structureIds: [s.id] };
    const build = async (user: typeof au | { id: string; role: "player"; name: string; structureIds: string[] }) =>
      buildInstructions(makeTurn({ user, channel: "pwa", conv: await loadConversation("pwa", user.id, user as never) }));
    const text = await build(au);
    expect(text).toContain("Già fatto al telefono nelle ultime 48 ore");
    expect(text).toContain("- Campo di marte segnato occupato");
    expect(text).toContain("Le righe \"Già fatto al telefono\" sono azioni già registrate");

    const empty = await setup();
    expect(await build({ ...au, id: empty.s.gestoreId, structureIds: [empty.s.id] })).not.toContain("Già fatto al telefono nelle ultime 48 ore");

    const p = await world().player({ verified: true });
    expect(await build({ id: p.id, role: "player", name: "Giocatore", structureIds: [] })).not.toContain("Già fatto al telefono nelle ultime 48 ore");

    vi.spyOn(recent, "recentActions").mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = await build(au);
    expect(broken).not.toContain("Già fatto al telefono nelle ultime 48 ore");
    expect(broken).toContain("Gestore: Gestore.");
  });

  it("telefono: la chiamata in ingresso di un gestore riconosciuto porta recent_actions (azioni da chat o app); sconosciuti e uscite no", async () => {
    const { s, f } = await setup();
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(40, 15), to: slot(40, 17), actor: gestoreActor(s.gestoreId) });
    // un'azione della voce stessa non rientra nella voce
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(41, 15), to: slot(41, 17), actor: voiceActor(s.gestoreId) });

    const id = `v3:${randomUUID()}`;
    await setVoiceContext(id, { structureIds: [s.id], gestoreUserId: s.gestoreId });
    const vars = await prepareAssistantVariables(id);
    expect(vars.recent_actions).toBe("Campo di marte segnato occupato sabato 11 luglio dalle 15:00 alle 17:00");
    expect(vars.fields_list).toBe("Campo di marte");

    const unknown = `v3:${randomUUID()}`;
    await setVoiceContext(unknown, { structureIds: [] });
    expect((await prepareAssistantVariables(unknown)).recent_actions).toBe("");

    const outbound = await buildAssistantVariables(baseVoiceVariables("booking_notice"), { outboxId: randomUUID(), structureIds: [s.id] });
    expect(outbound.recent_actions).toBe("");

    // un lettore guasto non toglie fields_list
    vi.spyOn(recent, "recentActions").mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const degraded = await buildAssistantVariables(baseVoiceVariables("inbound"), { structureIds: [s.id] });
    expect(degraded.recent_actions).toBe("");
    expect(degraded.fields_list).toBe("Campo di marte");
  });

  const playerActor = (id: string): Actor => ({ userId: id, role: "player", channel: "pwa" });

  it("spostamenti: il blocco del campo di arrivo non e' mai «liberato»; richiesta chiusa non e' piu' «richiesta»; il vecchio orario resta nel riferimento", async () => {
    // a) gestore chiede al telefono e poi ritira: nessuna riga (il blocco rilasciato non e' un'occupazione detta dal gestore)
    const a = await booked();
    const ra = await requestMove({ bookingId: a.b.id, startAt: slot(11, 20), fieldId: a.f2.id, oldSlot: { outcome: "open" }, actor: voiceActor(a.s.gestoreId) });
    if (ra.status !== "requested") throw new Error(ra.status);
    expect((await voiceOf(a.s)).map((x) => x.type)).toEqual(["booking.move.requested"]);
    expect((await cancelMoveRequest({ requestId: ra.requestId, actor: voiceActor(a.s.gestoreId) })).status).toBe("cancelled");
    expect(await voiceOf(a.s)).toEqual([]);

    // b) gestore chiede, il giocatore accetta: il blocco si rilascia, la richiesta e' chiusa (l'esito e' del giocatore): nessuna riga
    const b = await booked();
    const rb = await requestMove({ bookingId: b.b.id, startAt: slot(11, 20), fieldId: b.f2.id, oldSlot: { outcome: "open" }, actor: voiceActor(b.s.gestoreId) });
    if (rb.status !== "requested") throw new Error(rb.status);
    expect((await answerMoveRequest({ requestId: rb.requestId, answer: "accept", actor: playerActor(b.p.id) })).status).toBe("accepted");
    expect(await voiceOf(b.s)).toEqual([]);

    // c) il giocatore chiede, il gestore accetta al telefono: «ora» il nuovo orario, il riferimento e' quello vecchio
    const c = await booked();
    const rc = await requestMove({ bookingId: c.b.id, startAt: slot(11, 20), actor: playerActor(c.p.id) });
    if (rc.status !== "requested") throw new Error(rc.status);
    expect((await answerMoveRequest({ requestId: rc.requestId, answer: "accept", actor: voiceActor(c.s.gestoreId) })).status).toBe("accepted");
    const gc = await voiceOf(c.s);
    expect(gc).toHaveLength(1);
    const lc = formatForChat(gc, false)[0]!;
    expect(lc).toBe(`Spostamento della prenotazione #${c.b.code} (Campo di marte, giovedì 11 giugno alle 20:00) accettato: ora Campo di marte, venerdì 12 giugno alle 20:00`);

    // d) il giocatore chiede, il gestore rifiuta: «rifiutato» con il riferimento della prenotazione
    const d = await booked();
    const rd = await requestMove({ bookingId: d.b.id, startAt: slot(11, 20), actor: playerActor(d.p.id) });
    if (rd.status !== "requested") throw new Error(rd.status);
    expect((await answerMoveRequest({ requestId: rd.requestId, answer: "decline", actor: voiceActor(d.s.gestoreId) })).status).toBe("declined");
    const gd = await voiceOf(d.s);
    expect(gd.map((x) => x.type)).toEqual(["booking.move.declined"]);
    expect(formatForChat(gd, false)[0]).toMatch(/^Spostamento della prenotazione #CC-\w+ \(Campo di marte, .* alle 20:00\) rifiutato$/);
  });

  it("avviso poi tolto: la riga sparisce; annullamento per chiusura e chiusura restano due righe", async () => {
    const x = await booked();
    const n = await addBookingNote({ bookingId: x.b.id, text: "Docce chiuse", actor: voiceActor(x.s.gestoreId), idempotencyKey: `n-${randomUUID()}` });
    expect(await voiceOf(x.s)).toHaveLength(1);
    await removeBookingNote({ noteId: n.noteId!, actor: voiceActor(x.s.gestoreId) });
    expect(await voiceOf(x.s)).toEqual([]);

    // la chiusura detta al telefono (occupazione chiusa sull'orario della prenotazione) e l'annullamento per chiusura
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: plus(x.start, -300), to: plus(x.start, -240), kind: "closed", actor: voiceActor(x.s.gestoreId) });
    expect(ev.status).toBe("applied");
    const cf = await reportConflict({ bookingId: x.b.id, reason: "closure", actor: voiceActor(x.s.gestoreId) });
    expect(cf.status).toBe("applied");
    const got = await voiceOf(x.s);
    expect(got.map((g) => g.type).sort()).toEqual(["booking.conflict.reported", "external.booking.recorded"]);
    const lines = formatForChat(got, false);
    expect(lines.some((l) => l.startsWith("Campo di marte segnato chiuso"))).toBe(true);
    expect(lines.some((l) => l.includes(`#${x.b.code}`) && l.endsWith("annullata per chiusura"))).toBe(true);
  });

  it("una chiusura che ha fatto annullare una prenotazione resta una riga a se': non e' assorbita dall'annullamento", async () => {
    const x = await booked();
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: plus(x.start, -300), to: plus(x.start, -240), kind: "closed", actor: voiceActor(x.s.gestoreId) });
    await audit(db, { type: "booking.conflict.reported", entityType: "booking", entityId: x.b.id, actorRole: "gestore", channel: "voice", structureId: x.s.id, payload: { conflictId: randomUUID(), reason: "closure", externalEventId: ev.eventId } });
    const got = await voiceOf(x.s);
    expect(got.map((g) => g.type).sort()).toEqual(["booking.conflict.reported", "external.booking.recorded"]);
  });

  it("«liberato» e «riaperto» arrivano dal lettore quando l'occupazione e' piu' vecchia della finestra; confine delle 48 ore", async () => {
    const { s, f } = await setup();
    const busy = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(50, 15), to: slot(50, 17), actor: voiceActor(s.gestoreId) });
    const closed = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(51, 15), to: slot(51, 17), kind: "closed", actor: voiceActor(s.gestoreId) });
    for (const e of [busy, closed]) {
      await db.execute(sql`update events_audit set created_at = now() - interval '50 hours' where entity_id = ${e.eventId!} and type = 'external.booking.recorded'`);
      await removeExternalEvent(e.eventId!, voiceActor(s.gestoreId));
    }
    const lines = formatForChat(await voiceOf(s), false);
    expect([...lines].sort()).toEqual(
      [`Campo di marte liberato ${intervalPhrase(slot(50, 15), slot(50, 17))}`, `Campo di marte di nuovo disponibile ${intervalPhrase(slot(51, 15), slot(51, 17))}`].sort(),
    );

    // dentro le 48 ore: incluso
    const w = await setup();
    await db.insert(schema.eventsAudit).values({ type: "external.booking.recorded", entityType: "external_event", entityId: randomUUID(), actorRole: "gestore", createdAt: new Date(Date.now() - 47 * 3600_000), payload: { channel: "voice", structureId: w.s.id, fieldId: w.f.id, from: slot(3, 15), to: slot(3, 16), kind: "busy" } });
    expect(await voiceOf(w.s)).toHaveLength(1);
  });

  it("whatsapp e telegram contano come canali di testo; piu' strutture: ognuna col suo nome", async () => {
    const a = await setup();
    const b = await setup();
    for (const channel of ["whatsapp", "telegram"] as const) {
      await recordExternalEvent({ structureId: a.s.id, fieldId: a.f.id, from: slot(60 + (channel === "whatsapp" ? 0 : 1), 15), to: slot(60 + (channel === "whatsapp" ? 0 : 1), 16), actor: { userId: a.s.gestoreId, role: "gestore", channel } });
    }
    await recordExternalEvent({ structureId: b.s.id, fieldId: b.f.id, from: slot(62, 15), to: slot(62, 16), actor: { userId: b.s.gestoreId, role: "gestore", channel: "pwa" } });
    expect(await recentActions({ structureIds: [a.s.id], channels: VOICE_SIDE_CHANNELS })).toEqual([]);
    const got = await recentActions({ structureIds: [a.s.id, b.s.id], channels: CHAT_SIDE_CHANNELS });
    expect(got).toHaveLength(3);
    const lines = formatForVoice(got, true);
    expect(lines).toContain(`${a.s.name} · Campo di marte segnato occupato`);
    expect(lines).toContain(`${b.s.name} · Campo di marte segnato occupato`);
  });

  it("telefono: lettura lenta (oltre 400 ms) = stringa vuota in fretta, fields_list intatto, una riga di log", async () => {
    const { s } = await setup();
    vi.spyOn(recent, "recentActions").mockImplementation(() => new Promise((r) => setTimeout(() => r([]), 1500)));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const t0 = Date.now();
    const v = await buildAssistantVariables(baseVoiceVariables("inbound"), { structureIds: [s.id] });
    expect(Date.now() - t0).toBeLessThan(1200);
    expect(v.recent_actions).toBe("");
    expect(v.fields_list).toBe("Campo di marte");
    expect(log).toHaveBeenCalledWith("[voice] recent_actions timeout");
  });
});
