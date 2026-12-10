import { describe, expect, test } from "vitest";
import type { ChatMessage, ChatWidget } from "@cecampo/shared";
import { cardKey, groupOf, isBookingCard, isEventCard, isListing, lastPractice, pathOfGroup, pickPinned, planKey, planThread, type PlanContext } from "./bookingGroups";
import type { ResultCardWidget } from "./buttonsUsable";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S1 = uuid(10);
const S2 = uuid(11);
const ST_A = uuid(40);
const ST_B = uuid(41);
const BK = uuid(50);

const option = (searchId: string, structureId: string, over: Partial<ResultCardWidget> = {}): ResultCardWidget => ({
  type: "result_card",
  state: "pending",
  title: "Struttura",
  refs: { searchId, structureId },
  ...over,
});
const booking = (bookingId: string, over: Partial<ResultCardWidget> = {}): ResultCardWidget => ({ type: "result_card", state: "booked", title: "Struttura · Campo 1", refs: { bookingId }, endsAt: "2026-12-10T22:00:00.000Z", ...over });
/** Proposta di un altro campo dopo un problema: `bookingId` e `fieldId`, senza `endsAt`, con il suo pulsante. */
const alternative = (title: string, bookingId = BK): ResultCardWidget => ({ type: "result_card", state: "available", title, refs: { bookingId, fieldId: uuid(22) }, actions: [{ id: "alt", label: "Autorizza", variant: "primary", action: { type: "command", command: "alt_accept" } }] });
const act = { id: "y", label: "Sì, prenota", variant: "primary" as const, action: { type: "command" as const, command: "option_accept" as const } };

let n = 100;
const msg = (widgets: ChatWidget[], over: Partial<ChatMessage> = {}): ChatMessage => ({ id: uuid(n++), role: "assistant", text: null, widgets, createdAt: `2026-12-09T10:${String(n % 60).padStart(2, "0")}:00.000Z`, ...over });

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({ bookingOf: () => undefined, live: () => undefined, ...over });
const planOf = (messages: ChatMessage[], c: PlanContext = ctx()) => {
  const { plans } = planThread(messages, c);
  return messages.map((m) => m.widgets.map((_, i) => plans.get(planKey(m, i))));
};

describe("chiavi e gruppi", () => {
  test("prenotazione: booking:<id>; ricerca: search:<id>:<struttura>; senza riferimenti nessuna chiave", () => {
    expect(cardKey(booking(BK))).toBe(`booking:${BK}`);
    expect(cardKey(option(S1, ST_A))).toBe(`search:${S1}:${ST_A}`);
    expect(cardKey({ type: "result_card", state: "pending", title: "x" })).toBeNull();
    expect(cardKey({ type: "actions", actions: [] })).toBeNull();
  });

  test("l'opzione prenotata di una ricerca con prenotazione sta nel gruppo della prenotazione; le altre no", () => {
    const bookingOf = (s: string, st: string | undefined) => (s === S1 && st === ST_A ? BK : undefined);
    expect(groupOf(option(S1, ST_A), bookingOf)).toBe(`booking:${BK}`);
    expect(groupOf(option(S1, ST_B), bookingOf)).toBe(`search:${S1}`);
    expect(groupOf(booking(BK), bookingOf)).toBe(`booking:${BK}`);
  });

  test("percorso del gruppo", () => {
    expect(pathOfGroup(`booking:${BK}`)).toBe(`/storico/${BK}`);
    expect(pathOfGroup(`search:${S1}`)).toBe(`/prenota/ricerca/${S1}`);
  });

  test("schede evento: domanda, motivo, campo di testo, righe, conseguenze, aspetto", () => {
    expect(isEventCard(option(S1, ST_A))).toBe(false);
    for (const over of [{ note: "x" }, { question: "x" }, { noteInput: { label: "x", maxLength: 10 } }, { lines: ["x"] }, { impact: { title: "x" } }, { look: "closed" as const }]) {
      expect(isEventCard(option(S1, ST_A, over))).toBe(true);
    }
  });
});

describe("schede di prenotazione e proposte di un altro campo (B1)", () => {
  test("solo la scheda di bookingCard (bookingId, niente searchId, con endsAt) è una scheda di prenotazione", () => {
    expect(isBookingCard(booking(BK))).toBe(true);
    expect(isBookingCard(alternative("Altro"))).toBe(false);
    expect(isBookingCard(option(S1, ST_A, { refs: { searchId: S1, structureId: ST_A, bookingId: BK }, endsAt: "2026-12-10T22:00:00.000Z" }))).toBe(false);
  });

  test("le proposte restano intere (1 o 2), senza chiave né gruppo, anche con la prenotazione fissata; non sono un elenco", () => {
    const pinned = ctx();
    expect(cardKey(alternative("Altro"))).toBeNull();
    expect(groupOf(alternative("Altro"), () => undefined)).toBeNull();
    expect(planOf([msg([booking(BK)]), msg([alternative("Altro")])], pinned)).toEqual([["ref"], ["card"]]);
    expect(planOf([msg([booking(BK)]), msg([alternative("Altro"), alternative("Terzo")])], pinned)).toEqual([["ref"], ["card", "card"]]);
    // due proposte non sono un elenco: la prenotazione nello stesso messaggio resta compattabile
    expect(planOf([msg([booking(BK)]), msg([booking(BK), alternative("Altro"), alternative("Terzo")])], pinned)).toEqual([["ref"], ["ref", "card", "card"]]);
    expect(lastPractice([msg([alternative("Altro")])], () => undefined)).toBeNull();
  });
});

describe("planThread", () => {
  test("tre emissioni della stessa ricerca con pulsanti usabili: una sola primaria intera, l'ultima", () => {
    const w = option(S1, ST_A, { state: "available", actions: [act] });
    const messages = [msg([w]), msg([w]), msg([w])];
    expect(planOf(messages, ctx({ live: () => ({ state: "available" }) }))).toEqual([["ref"], ["ref"], ["card"]]);
  });

  test("strutture diverse della stessa ricerca restano ciascuna primaria", () => {
    const a = option(S1, ST_A, { state: "available", actions: [act] });
    const b = option(S1, ST_B, { state: "available", actions: [act] });
    const messages = [msg([a, b]), msg([a, b])];
    expect(planOf(messages, ctx({ live: () => ({ state: "available" }) }))).toEqual([
      ["ref", "ref"],
      ["card", "card"],
    ]);
  });

  test("ricerca attiva: tutte riferimenti, tranne la scheda con pulsanti usabili", () => {
    const withButtons = option(S1, ST_A, { state: "available", actions: [act] });
    const messages = [msg([option(S1, ST_A)]), msg([option(S1, ST_B)]), msg([withButtons])];
    const usable = ctx({ live: () => ({ state: "available" }) });
    expect(planOf(messages, usable)).toEqual([["ref"], ["ref"], ["card"]]);
    // pulsanti non più usabili (stato vivo diverso): anche l'ultima diventa riferimento
    const stale = ctx({ live: () => ({ state: "booked" }) });
    expect(planOf(messages, stale)).toEqual([["ref"], ["ref"], ["ref"]]);
  });

  test("pratica non fissata senza pulsanti (chiusa, annullata, vecchia): sempre riga, anche l'ultima occorrenza", () => {
    const messages = [msg([option(S1, ST_A)]), msg([option(S1, ST_A, { state: "unavailable" })]), msg([booking(BK, { state: "unavailable" })])];
    expect(planOf(messages)).toEqual([["ref"], ["ref"], ["ref"]]);
  });

  test("pulsanti ancora usabili: scheda intera; non più usabili (stato vivo diverso): riga; superseded: riga anche con pulsanti usabili", () => {
    const withButtons = option(S1, ST_A, { state: "available", actions: [act] });
    expect(planOf([msg([withButtons])], ctx({ live: () => ({ state: "available" }) }))).toEqual([["card"]]);
    expect(planOf([msg([withButtons])], ctx({ live: () => ({ state: "booked" }) }))).toEqual([["ref"]]);
    expect(planOf([msg([withButtons])], ctx({ live: () => ({ state: "available" }), superseded: new Set([`search:${S1}:${ST_A}`]) }))).toEqual([["ref"]]);
  });

  test("opzione prenotata e scheda di prenotazione: stesso gruppo, fissato insieme", () => {
    const bookingOf = (s: string, st: string | undefined) => (s === S1 && st === ST_A ? BK : undefined);
    const messages = [msg([option(S1, ST_A, { state: "booked" })]), msg([booking(BK)])];
    const { groups, plans } = planThread(messages, ctx({ bookingOf }));
    expect(groups.get(planKey(messages[0]!, 0))).toBe(`booking:${BK}`);
    expect(groups.get(planKey(messages[1]!, 0))).toBe(`booking:${BK}`);
    expect([...plans.values()]).toEqual(["ref", "ref"]);
  });

  test("elenco di 2 o più prenotazioni diverse: righe a fisarmonica, non conta come occorrenza", () => {
    const list = msg([booking(BK), booking(uuid(51))]);
    const single = msg([booking(BK)]);
    expect(planOf([single, list, single], ctx())).toEqual([["ref"], ["listing", "listing"], ["ref"]]);
    expect(lastPractice([list], () => undefined)).toBeNull();
  });

  test("due schede della stessa prenotazione (dettagli e conferma) non sono un elenco; una scheda evento in un elenco resta intera", () => {
    const gate = booking(BK, { question: "Vuoi annullare?" });
    expect(isListing(msg([booking(BK), gate]))).toBe(false);
    expect(isListing(msg([booking(BK), booking(BK)]))).toBe(false);
    expect(isListing(msg([booking(BK), booking(uuid(51)), booking(uuid(52), { question: "x" })]))).toBe(true);
    expect(isListing(msg([booking(BK), booking(uuid(51), { question: "x" })]))).toBe(false);
    expect(planOf([msg([booking(BK), booking(uuid(51)), booking(uuid(52), { question: "x" })])])).toEqual([["listing", "listing", "card"]]);
  });

  test("senza stato vivo conta mayOffer: pulsanti salvati non offribili → riga; con lo stato vivo mayOffer non conta", () => {
    const w = option(S1, ST_A, { state: "available", actions: [act] });
    expect(planOf([msg([w])], ctx())).toEqual([["card"]]);
    expect(planOf([msg([w])], ctx({ mayOffer: () => true }))).toEqual([["card"]]);
    expect(planOf([msg([w])], ctx({ mayOffer: () => false }))).toEqual([["ref"]]);
    expect(planOf([msg([w])], ctx({ mayOffer: () => false, live: () => ({ state: "available" }) }))).toEqual([["card"]]);
  });

  test("schede evento, accesso e senza riferimenti: sempre intere", () => {
    const event = option(S1, ST_A, { question: "Vuoi che cerchi un altro campo?" });
    const access = option(S1, ST_A, { refs: { access: true } });
    const plain: ResultCardWidget = { type: "result_card", state: "pending", title: "x" };
    const messages = [msg([option(S1, ST_A)]), msg([event]), msg([access]), msg([plain]), msg([option(S1, ST_A)])];
    expect(planOf(messages, ctx())).toEqual([["ref"], ["card"], ["card"], ["card"], ["ref"]]);
  });

  test("«Prima di partire» (search_confirm): sempre intera, sia come ultimo messaggio sia prima delle schede di una ricerca successiva", () => {
    const confirm: ChatWidget = { type: "search_confirm", recapId: "r1", rows: [], checkbox: { label: "x", checked: false, editable: true }, statement: "x", action: act, spent: true };
    expect(planOf([msg([confirm])])).toEqual([["card"]]);
    expect(planOf([msg([confirm]), msg([option(S1, ST_A)]), msg([option(S1, ST_A, { state: "unavailable" })])])).toEqual([["card"], ["ref"], ["ref"]]);
  });

  test("widget che non sono schede e messaggi del giocatore: sempre interi", () => {
    const user = msg([], { role: "user", text: "ciao" });
    const info: ChatWidget = { type: "info", text: "x" };
    expect(planOf([user, msg([info, option(S1, ST_A, { state: "available", actions: [act] })])], ctx({ live: () => ({ state: "available" }) }))).toEqual([[], ["card", "card"]]);
  });
});

describe("pickPinned", () => {
  const now = Date.parse("2026-12-09T12:00:00.000Z");
  const base = { searchStatus: () => undefined, booking: () => undefined, bookingsLoaded: true, now };

  test("ricerca appena citata e non ancora nei dati: fissata solo mentre è in arrivo", () => {
    const last = { group: `search:${S2}`, at: "2026-12-09T11:30:00.000Z", state: "pending" as const };
    // la scheda salvata non dice «in verifica» (una ricerca nata e chiusa altrove): niente provvisorio
    expect(pickPinned({ ...base, last: { ...last, state: "unavailable" as const }, active: null, searchSettling: () => true })).toBeNull();
    // una ricerca attiva più recente vince comunque
    expect(pickPinned({ ...base, last, active: { id: S1, createdAt: "2026-12-09T11:45:00.000Z" }, searchSettling: () => true })?.group).toBe(`search:${S1}`);
    const old = { id: S1, createdAt: "2026-12-09T11:00:00.000Z" };
    expect(pickPinned({ ...base, last, active: old, searchSettling: () => true })?.group).toBe(`search:${S2}`);
    expect(pickPinned({ ...base, last, active: null, searchSettling: (id) => id === S2 })?.group).toBe(`search:${S2}`);
    // ferma e illeggibile: come prima, la ricerca attiva o nessuna
    expect(pickPinned({ ...base, last, active: old, searchSettling: () => false })?.group).toBe(`search:${S1}`);
    expect(pickPinned({ ...base, last, active: null })).toBeNull();
    // stato noto: vale quello, anche se è in rilettura
    expect(pickPinned({ ...base, last, active: null, searchStatus: () => "NO_AVAILABILITY", searchSettling: () => true })).toBeNull();
  });

  test("ricerca finita in una prenotazione (searchBooking): la prenotazione, provvisoria solo con i dati in arrivo e la ricerca futura", () => {
    const last = { group: `search:${S2}`, at: "2026-12-09T11:30:00.000Z", state: "pending" as const };
    const ended = (endAt = "2026-12-10T12:00:00.000Z") => () => ({ bookingId: BK, endAt });
    const bk = (over: object = {}) => () => ({ status: "BOOKED", endAt: "2026-12-10T12:00:00.000Z", ...over });
    const searchStatus = () => "COMPLETED";
    // nei dati e futura
    expect(pickPinned({ ...base, last, active: null, searchStatus, searchBooking: ended(), booking: bk() })?.group).toBe(`booking:${BK}`);
    // passata o annullata: nessuna
    expect(pickPinned({ ...base, last, active: null, searchStatus, searchBooking: ended(), booking: bk({ endAt: "2026-12-09T10:00:00.000Z" }) })).toBeNull();
    expect(pickPinned({ ...base, last, active: null, searchStatus, searchBooking: ended(), booking: bk({ status: "CANCELLED" }) })).toBeNull();
    // assente con i dati in arrivo: provvisoria; con la ricerca già finita: no
    expect(pickPinned({ ...base, last, active: null, searchStatus, searchBooking: ended(), bookingsSettling: true })?.group).toBe(`booking:${BK}`);
    expect(pickPinned({ ...base, last, active: null, searchStatus, searchBooking: ended("2026-12-09T10:00:00.000Z"), bookingsLoaded: false })).toBeNull();
    // assente a dati fermi: nessuna
    expect(pickPinned({ ...base, last, active: null, searchStatus, searchBooking: ended() })).toBeNull();
  });

  test("scheda di ricerca già mappata sulla prenotazione (viaSearch): provvisoria anche se la scheda salvata dice «in verifica»", () => {
    const last = { group: `booking:${BK}`, at: "2026-12-09T11:30:00.000Z", state: "pending" as const, viaSearch: S2 };
    const searchBooking = () => ({ bookingId: BK, endAt: "2026-12-10T12:00:00.000Z" });
    expect(pickPinned({ ...base, last, active: null, searchBooking, bookingsSettling: true })?.group).toBe(`booking:${BK}`);
    expect(pickPinned({ ...base, last, active: null, searchBooking })).toBeNull();
  });

  test("senza nulla: nessuna scheda fissata", () => {
    expect(pickPinned({ ...base, last: null, active: null })).toBeNull();
  });

  test("ricerca attiva avviata dal Modulo (mai citata in chat) o più recente dell'ultima pratica", () => {
    const active = { id: S1, createdAt: "2026-12-09T11:00:00.000Z" };
    expect(pickPinned({ ...base, last: null, active })?.group).toBe(`search:${S1}`);
    expect(pickPinned({ ...base, last: { group: `booking:${BK}`, at: "2026-12-09T10:00:00.000Z" }, active })?.group).toBe(`search:${S1}`);
  });

  test("solo l'ultima pratica: una prenotazione citata dopo la ricerca attiva prende il posto", () => {
    const active = { id: S1, createdAt: "2026-12-09T09:00:00.000Z" };
    const booked = { status: "BOOKED", endAt: "2026-12-10T12:00:00.000Z" };
    const p = pickPinned({ ...base, last: { group: `booking:${BK}`, at: "2026-12-09T10:00:00.000Z" }, active, booking: () => booked });
    expect(p).toEqual({ kind: "booking", id: BK, group: `booking:${BK}` });
  });

  test("prenotazione annullata, finita o sconosciuta: nessuna; con problema segnalato e futura: sì", () => {
    const last = { group: `booking:${BK}`, at: "2026-12-09T10:00:00.000Z" };
    expect(pickPinned({ ...base, last, active: null, booking: () => ({ status: "CANCELLED", endAt: "2026-12-10T12:00:00.000Z" }) })).toBeNull();
    expect(pickPinned({ ...base, last, active: null, booking: () => ({ status: "BOOKED", endAt: "2026-12-08T12:00:00.000Z" }) })).toBeNull();
    expect(pickPinned({ ...base, last, active: null })).toBeNull();
    expect(pickPinned({ ...base, last, active: null, booking: () => ({ status: "CONFLICT_REPORTED", endAt: "2026-12-10T12:00:00.000Z" }) })?.kind).toBe("booking");
  });

  test("l'ultima pratica citata non si può fissare: vale la ricerca attiva; una prenotazione fissabile citata dopo resta prima", () => {
    const active = { id: S1, createdAt: "2026-12-09T09:00:00.000Z" };
    const last = { group: `booking:${BK}`, at: "2026-12-09T10:00:00.000Z" };
    const cancelled = () => ({ status: "CANCELLED", endAt: "2026-12-10T12:00:00.000Z" });
    expect(pickPinned({ ...base, last, active, booking: cancelled })).toEqual({ kind: "search", id: S1, group: `search:${S1}` });
    expect(pickPinned({ ...base, last: { group: `search:${S2}`, at: last.at }, active, searchStatus: () => "NO_AVAILABILITY" })?.group).toBe(`search:${S1}`);
    expect(pickPinned({ ...base, last, active, booking: () => ({ status: "BOOKED", endAt: "2026-12-10T12:00:00.000Z" }) })?.group).toBe(`booking:${BK}`);
    expect(pickPinned({ ...base, last, active: null, booking: cancelled })).toBeNull();
  });

  test("prenotazione non ancora nei dati con la scheda salvata «prenotata» e futura: fissata in via provvisoria; altrimenti come prima", () => {
    const active = { id: S1, createdAt: "2026-12-09T09:00:00.000Z" };
    const at = "2026-12-09T10:00:00.000Z";
    const last = (state: ResultCardWidget["state"], endsAt?: string) => ({ group: `booking:${BK}`, at, state, endsAt });
    const future = "2026-12-10T12:00:00.000Z";
    expect(pickPinned({ ...base, bookingsSettling: true, last: last("booked", future), active })).toEqual({ kind: "booking", id: BK, group: `booking:${BK}` });
    expect(pickPinned({ ...base, bookingsSettling: true, last: last("conflict", future), active: null })?.kind).toBe("booking");
    expect(pickPinned({ ...base, bookingsSettling: true, last: last("booked"), active: null })?.kind).toBe("booking");
    // prenotazioni non ancora arrivate e scheda salvata «prenotata»: fissata
    expect(pickPinned({ ...base, last: last("booked", future), active, bookingsLoaded: false })?.group).toBe(`booking:${BK}`);
    // non fissabile: come oggi
    expect(pickPinned({ ...base, last: last("unavailable", future), active })?.group).toBe(`search:${S1}`);
    expect(pickPinned({ ...base, last: last("booked", "2026-12-08T12:00:00.000Z"), active: null })).toBeNull();
    expect(pickPinned({ ...base, last: last("unavailable", future), active, bookingsLoaded: false })).toBeNull();
    // a dati fermi (lista letta e nessuna rilettura) la prenotazione che manca non fissa più
    expect(pickPinned({ ...base, last: last("booked", future), active: null })).toBeNull();
    expect(pickPinned({ ...base, last: last("booked", future), active })?.group).toBe(`search:${S1}`);
    expect(pickPinned({ ...base, last: last("booked", future), active: null, bookingsSettling: true })?.kind).toBe("booking");
    // i dati vivi vincono sulla scheda salvata
    expect(pickPinned({ ...base, last: last("booked", future), active: null, booking: () => ({ status: "CANCELLED", endAt: future }) })).toBeNull();
  });

  test("prenotazioni non ancora arrivate: nessun ripiego sulla ricerca attiva (niente salto da ricerca a prenotazione)", () => {
    const active = { id: S1, createdAt: "2026-12-09T09:00:00.000Z" };
    const last = { group: `booking:${BK}`, at: "2026-12-09T10:00:00.000Z" };
    expect(pickPinned({ ...base, last, active, bookingsLoaded: false })).toBeNull();
    expect(pickPinned({ ...base, last, active, bookingsLoaded: true })?.group).toBe(`search:${S1}`);
  });

  test("ricerca citata in chat: fissata solo se ancora attiva", () => {
    const last = { group: `search:${S2}`, at: "2026-12-09T10:00:00.000Z" };
    expect(pickPinned({ ...base, last, active: null, searchStatus: () => "OPTIONS_AVAILABLE" })?.group).toBe(`search:${S2}`);
    expect(pickPinned({ ...base, last, active: null, searchStatus: () => "NO_AVAILABILITY" })).toBeNull();
    expect(pickPinned({ ...base, last, active: null })).toBeNull();
  });
});

describe("lastPractice", () => {
  test("l'ultima scheda con un gruppo, saltando accesso e messaggi del giocatore", () => {
    const messages = [msg([booking(BK)]), msg([option(S1, ST_A, { refs: { access: true } })]), msg([], { role: "user", text: "ok" })];
    expect(lastPractice(messages, () => undefined)?.group).toBe(`booking:${BK}`);
    expect(lastPractice([], () => undefined)).toBeNull();
  });
});
