import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { World, answer, closeDb, db, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./domain/helpers";
import { installScheduler } from "../src/domain";
import { bus } from "../src/domain/ports";
import type { SearchStructureOption, SearchView } from "../src/domain/search";
import { dayLabel, hhmm } from "../src/agent/format";
import { startOperation } from "../src/metering";
import { ProviderError } from "../src/metering/providers/errors";
import { searchStatusText } from "../src/channels/search-status-text";
import { searchStatusRealigned, setupSearchStatus, startSearchStatus, teardownSearchStatus } from "../src/channels/search-status";
import { failNext, sent } from "./fakes/providers";

const START = new Date("2037-06-03T19:00:00Z");
const when = (d: Date) => `${dayLabel(d)} · ${hhmm(d)}`;

const opt = (over: Partial<SearchStructureOption> = {}): SearchStructureOption =>
  ({
    structureId: randomUUID(),
    structureName: "Sporting",
    rank: 0,
    state: "pending",
    optionId: null,
    fieldId: null,
    fieldName: null,
    fieldCount: 1,
    fieldIds: [],
    priceCents: null,
    priceMinCents: 0,
    priceMaxCents: 0,
    footballType: 7,
    photoUrl: null,
    progress: null,
    outcome: null,
    closedReason: null,
    unavailableReason: null,
    startAt: START,
    endAt: new Date(START.getTime() + 90 * 60_000),
    alternativeTo: null,
    ...over,
  }) as SearchStructureOption;
const view = (options: SearchStructureOption[], status: SearchView["status"] = "SEARCHING"): SearchView =>
  ({ id: "s", userId: "u", status, mode: "manual", startAt: START, endAt: START, createdAt: START, effectiveFirstChoiceStructureId: null, snapshot: {}, exhausted: false, options, legs: [], bookingId: null }) as SearchView;
const lines = (v: SearchView) => searchStatusText(v).text.split("\n");

describe("searchStatusText", () => {
  it("una riga per stato, con l'intestazione e una riga vuota", () => {
    const at = "2037-06-03T08:30:00Z";
    const t = (o: Partial<SearchStructureOption>) => lines(view([opt(o)])).slice(2)[0];
    const hm = hhmm(new Date(at));
    expect(lines(view([opt()]))).toEqual([`🔎 Ricerca in corso · ${when(START)}`, "", "⏳ Sporting · Verifica in corso"]);
    expect(t({ progress: { step: "sending" } })).toBe("⏳ Sporting · Invio della richiesta…");
    expect(t({ progress: { step: "sent" } })).toBe("💬 Sporting · Messaggio inviato, in attesa di risposta");
    expect(t({ progress: { step: "callScheduled", at } })).toBe(`📞 Sporting · Chiamata prevista alle ${hm}`);
    expect(t({ progress: { step: "calling", attempt: 2 } })).toBe("📞 Sporting · Tentativo di chiamata n. 2");
    expect(t({ progress: { step: "noAnswerRetry", at } })).toBe(`🔁 Sporting · Nessuna risposta, nuovo tentativo alle ${hm}`);
    expect(t({ progress: { step: "choosingField" } })).toBe("⏳ Sporting · Campo libero, in attesa di sapere quale");
    expect(t({ state: "available", fieldName: "Campo 2" })).toBe("🟢 Sporting · Campo 2 disponibile, non riservato");
    expect(t({ state: "available" })).toBe("🟢 Sporting · Calcetto 7 disponibile, non riservato");
    const alt = new Date("2037-06-03T20:00:00Z");
    expect(t({ state: "available", fieldName: "Campo 2", alternativeTo: START, startAt: alt })).toBe(`🟢 Sporting · Campo 2 disponibile, non riservato · orario proposto: ${hhmm(alt)}`);
    expect(t({ state: "booked", fieldName: "Campo 2" })).toBe("✅ Sporting · Campo 2 prenotato");
    expect(t({ state: "unavailable", outcome: "closed" })).toBe("🚫 Sporting · Chiuso");
    expect(t({ state: "unavailable", outcome: "closed", closedReason: "Ferie" })).toBe("🚫 Sporting · Chiuso · Ferie");
    expect(t({ state: "unavailable", unavailableReason: "Torneo" })).toBe("❌ Sporting · Non disponibile · Torneo");
    expect(t({ state: "unavailable", outcome: "noAnswer" })).toBe("📵 Sporting · Nessuna risposta");
    expect(t({ state: "unavailable" })).toBe("❌ Sporting · Non disponibile");
    expect(t({ state: "lost" })).toBe("❌ Sporting · Assegnato ad altri");
    expect(t({ state: "external" })).toBe("❌ Sporting · Già occupato");
    expect(t({ state: "external", unavailableReason: "Torneo" })).toBe("❌ Sporting · Non disponibile · Torneo");
    expect(t({ state: "declined" })).toBe("➖ Sporting · Rifiutato da te");
  });

  it("le righe seguono l'ordine delle opzioni e la ricerca attiva non e' conclusa", () => {
    const r = searchStatusText(view([opt({ structureName: "A" }), opt({ structureName: "B", state: "lost" })], "OPTIONS_AVAILABLE"));
    expect(r.final).toBe(false);
    expect(r.text.split("\n").slice(2).map((l) => l.split(" · ")[0])).toEqual(["⏳ A", "❌ B"]);
  });

  it("le tre chiusure: prenotazione (solo la riga prenotata), interrotta (solo intestazione), nessuna disponibilita' (tutte le righe, il pending diventa non disponibile)", () => {
    const booked = opt({ structureName: "A", state: "booked", fieldName: "Campo 1", startAt: new Date("2037-06-03T20:30:00Z") });
    const done = searchStatusText(view([opt({ structureName: "B", state: "lost" }), booked], "COMPLETED"));
    expect(done.final).toBe(true);
    expect(done.text).toBe(`✅ Prenotazione effettuata · ${when(booked.startAt)}\n\n✅ A · Campo 1 prenotato`);
    const stopped = searchStatusText(view([opt()], "CANCELLED"));
    expect(stopped).toEqual({ text: `⏹ Ricerca interrotta · ${when(START)}`, final: true });
    const none = searchStatusText(view([opt({ structureName: "A" }), opt({ structureName: "B", state: "unavailable", outcome: "noAnswer" })], "NO_AVAILABILITY"));
    expect(none.final).toBe(true);
    expect(none.text.split("\n")).toEqual([`📭 Nessuna disponibilità · ${when(START)}`, "", "❌ A · Non disponibile", "📵 B · Nessuna risposta"]);
  });

  it("oltre 4000 caratteri taglia su righe intere e chiude con «…»", () => {
    const many = Array.from({ length: 200 }, (_, i) => opt({ structureName: `Struttura numero ${i} ${"x".repeat(30)}` }));
    const { text } = searchStatusText(view(many));
    expect(text.length).toBeLessThanOrEqual(4000);
    const rows = text.split("\n");
    expect(rows.at(-1)).toBe("…");
    expect(rows.slice(2, -1).every((l) => l.startsWith("⏳ Struttura numero"))).toBe(true);
  });
});

describe.skipIf(!hasDb)("messaggio di stato della ricerca su Telegram", () => {
  const worlds: World[] = [];
  const seenSearches: string[] = [];
  beforeAll(async () => {
    await migrateOnce();
    installScheduler({ async scheduleCheckFallback() {} });
    resetConfig();
    setupSearchStatus({ force: true, groupMs: 40, retryMs: [10, 10, 10] });
    await searchStatusRealigned();
  });
  beforeEach(() => {
    delete failNext.telegram_edit;
  });
  afterAll(async () => {
    teardownSearchStatus();
    // i riferimenti rimasti non devono toccare altri file di test
    for (const id of seenSearches) await db.update(schema.searches).set({ telegramStatusRef: null, telegramStatusText: null }).where(eq(schema.searches.id, id));
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  /** Ricerca con `n` strutture; l'origine decide il canale registrato nell'operazione `search`. */
  async function setup(opts: { origin?: "telegram" | "pwa" | "whatsapp"; n?: number; auto?: boolean } = {}) {
    const w = new World();
    worlds.push(w);
    const structs = [];
    const fields = [];
    for (let i = 0; i < (opts.n ?? 1); i++) {
      const s = await w.structure();
      structs.push(s);
      fields.push(await w.field(s.id));
    }
    const p = await w.player({ order: fields.map((f) => f.id), auto: opts.auto });
    const chatId = `tg-${randomUUID()}`;
    await db.insert(schema.channelLinks).values([
      { userId: p.id, provider: "telegram", chatId },
      { userId: p.id, provider: "whatsapp", chatId: `+39333${Math.floor(1e6 + Math.random() * 9e6)}`, isPrimary: true },
    ]);
    const start = slot(1, 20);
    const sr = await search(p.id, start, opts.auto ? { mode: "auto" } : undefined);
    seenSearches.push(sr.id);
    // createSearch apre gia' l'operazione `search` (fuori da una chat: senza canale): il canale d'origine lo scrive la chat
    const channel = opts.origin ?? "telegram";
    const upd = await db.update(schema.operations).set({ channel }).where(and(eq(schema.operations.searchId, sr.id), eq(schema.operations.type, "search"))).returning({ id: schema.operations.id });
    if (!upd.length) await startOperation({ type: "search", userId: p.id, searchId: sr.id, channel });
    return { w, structs, fields, p, chatId, sr, start };
  }
  const row = async (id: string) => (await db.select().from(schema.searches).where(eq(schema.searches.id, id)))[0]!;
  const edits = (chatId: string) => sent.telegramEdits.filter((e) => e.chatId === chatId);
  const sends = (chatId: string) => sent.telegram.filter((m) => m.chatId === chatId);
  const poke = (userId: string, searchId: string) => bus.publish({ type: "search.updated", userId, searchId });

  /** Chiede il messaggio e aspetta che la coda l'abbia inviato (o che non ce ne sia uno da inviare). */
  const started = async (searchId: string, chatId: string) => {
    await startSearchStatus(searchId, chatId);
    await vi.waitFor(async () => expect((await row(searchId)).telegramStatusRef ?? "").not.toMatch(/:0$/));
  };

  it("crea un solo messaggio con una riga per struttura e salva riferimento e testo", async () => {
    const { sr, chatId, structs } = await setup({ n: 2 });
    await started(sr.id, chatId);
    const msgs = sends(chatId);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.text).toContain("🔎 Ricerca in corso");
    for (const s of structs) expect(msgs[0]!.text).toContain(`⏳ ${s.name} · Invio della richiesta…`);
    const r = await row(sr.id);
    expect(r.telegramStatusRef).toMatch(new RegExp(`^${chatId}:\\d+$`));
    expect(r.telegramStatusText).toBe(msgs[0]!.text);
    // una seconda chiamata non crea un altro messaggio
    await started(sr.id, chatId);
    expect(sends(chatId)).toHaveLength(1);
  });

  it("a ogni cambio modifica il messaggio sul posto; piu cambi ravvicinati fanno una sola modifica", async () => {
    const { sr, chatId, structs, fields, start, p } = await setup({ n: 2 });
    await started(sr.id, chatId);
    await answer(structs[0]!, fields[0]!.id, start, "no");
    poke(p.id, sr.id);
    poke(p.id, sr.id);
    await vi.waitFor(() => expect(edits(chatId)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 150));
    expect(edits(chatId)).toHaveLength(1);
    const ref = (await row(sr.id)).telegramStatusRef!;
    expect(edits(chatId)[0]).toMatchObject({ messageId: Number(ref.split(":")[1]) });
    expect(edits(chatId)[0]!.text).toContain(`❌ ${structs[0]!.name} · Non disponibile`);
    expect(edits(chatId)[0]!.text).toContain(`⏳ ${structs[1]!.name}`);
    expect((await row(sr.id)).telegramStatusText).toBe(edits(chatId)[0]!.text);
  });

  it("a testo invariato non chiama Telegram", async () => {
    const { sr, chatId, p } = await setup();
    await started(sr.id, chatId);
    poke(p.id, sr.id);
    await new Promise((r) => setTimeout(r, 200));
    expect(edits(chatId)).toHaveLength(0);
  });

  it("una ricerca nata da PWA o WhatsApp non ha messaggio di stato", async () => {
    for (const origin of ["pwa", "whatsapp"] as const) {
      const { sr, chatId, p } = await setup({ origin });
      await started(sr.id, chatId);
      poke(p.id, sr.id);
      await new Promise((r) => setTimeout(r, 120));
      expect(sends(chatId)).toHaveLength(0);
      expect(edits(chatId)).toHaveLength(0);
      expect((await row(sr.id)).telegramStatusRef).toBeNull();
    }
  });

  it("non crea il messaggio da un'altra chat", async () => {
    const { sr } = await setup();
    await startSearchStatus(sr.id, "altra-chat");
    expect(sends("altra-chat")).toHaveLength(0);
    expect((await row(sr.id)).telegramStatusRef).toBeNull();
  });

  it("primo invio fallito con errore ritentabile: viene ritentato, un solo messaggio", async () => {
    const { sr, chatId } = await setup();
    failNext.telegram = new ProviderError("Telegram sendMessage network error", "telegram", true);
    await started(sr.id, chatId);
    expect(failNext.telegram).toBeUndefined();
    expect(sends(chatId)).toHaveLength(1);
    const r = await row(sr.id);
    expect(r.telegramStatusRef).toMatch(new RegExp(`^${chatId}:\\d+$`));
    expect(r.telegramStatusText).toBe(sends(chatId)[0]!.text);
  });

  it("primo invio fallito con errore definitivo o non del provider: non si ritenta", async () => {
    for (const err of [new ProviderError("Telegram sendMessage 403: bot was blocked by the user", "telegram", false, "403"), new Error("consumo non registrato")]) {
      const { sr, chatId, p } = await setup();
      failNext.telegram = err;
      await started(sr.id, chatId);
      poke(p.id, sr.id);
      await new Promise((r) => setTimeout(r, 150));
      expect(sends(chatId)).toHaveLength(0);
      expect((await row(sr.id)).telegramStatusRef).toBeNull();
    }
  });

  it("messaggio mai inviato: il riallineamento lo invia a ricerca in corso, non a ricerca chiusa", async () => {
    const open = await setup();
    const closed = await setup({ auto: true });
    teardownSearchStatus();
    for (const s of [open, closed]) await db.update(schema.searches).set({ telegramStatusRef: `${s.chatId}:0` }).where(eq(schema.searches.id, s.sr.id));
    await answer(closed.structs[0]!, closed.fields[0]!.id, closed.start, "yes");
    setupSearchStatus({ force: true, groupMs: 40, retryMs: [10, 10, 10] });
    await searchStatusRealigned();
    expect(sends(open.chatId).filter((m) => m.text.startsWith("🔎"))).toHaveLength(1);
    expect((await row(open.sr.id)).telegramStatusRef).not.toMatch(/:0$/);
    expect((await row(closed.sr.id)).telegramStatusRef).toBeNull();
    expect(sends(closed.chatId).filter((m) => /Ricerca in corso|Prenotazione effettuata/.test(m.text))).toHaveLength(0);
  });

  it("errore ritentabile: la modifica viene ritentata", async () => {
    const { sr, chatId, structs, fields, start } = await setup({ n: 2 });
    await started(sr.id, chatId);
    failNext.telegram_edit = new ProviderError("Telegram editMessageText 429", "telegram", true, "429");
    await answer(structs[0]!, fields[0]!.id, start, "no");
    await vi.waitFor(() => expect(edits(chatId)).toHaveLength(1));
    await vi.waitFor(async () => expect((await row(sr.id)).telegramStatusText).toBe(edits(chatId)[0]!.text));
    expect((await row(sr.id)).telegramStatusRef).not.toBeNull();
  });

  it("errore definitivo: azzera il riferimento e non tocca la ricerca", async () => {
    const { sr, chatId, structs, fields, start } = await setup({ n: 2 });
    await started(sr.id, chatId);
    const before = await row(sr.id);
    failNext.telegram_edit = new ProviderError("Telegram editMessageText 400: message to edit not found", "telegram", false, "400");
    await answer(structs[0]!, fields[0]!.id, start, "no");
    await vi.waitFor(async () => expect((await row(sr.id)).telegramStatusRef).toBeNull());
    const after = await row(sr.id);
    expect(after.status).toBe(before.status);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(edits(chatId)).toHaveLength(0);
  });

  it("Telegram scollegato: smette senza modificare e azzera il riferimento", async () => {
    const { sr, chatId, structs, fields, start, p } = await setup({ n: 2 });
    await started(sr.id, chatId);
    await db.update(schema.channelLinks).set({ status: "revoked" }).where(eq(schema.channelLinks.userId, p.id));
    await answer(structs[0]!, fields[0]!.id, start, "no");
    await vi.waitFor(async () => expect((await row(sr.id)).telegramStatusRef).toBeNull());
    expect(edits(chatId)).toHaveLength(0);
  });

  it("a chiusura scrive il testo finale e azzera il riferimento; gli eventi dopo non lo toccano", async () => {
    const { sr, chatId, structs, fields, start, p } = await setup({ auto: true });
    await started(sr.id, chatId);
    await answer(structs[0]!, fields[0]!.id, start, "yes");
    await vi.waitFor(async () => expect((await row(sr.id)).telegramStatusRef).toBeNull());
    const done = edits(chatId);
    expect(done.at(-1)!.text).toContain("✅ Prenotazione effettuata");
    poke(p.id, sr.id);
    await new Promise((r) => setTimeout(r, 150));
    expect(edits(chatId)).toHaveLength(done.length);
  });

  it("al setup riallinea i messaggi vivi rimasti indietro", async () => {
    const { sr, chatId, p } = await setup();
    teardownSearchStatus();
    await db.update(schema.searches).set({ telegramStatusRef: `${chatId}:77`, telegramStatusText: "vecchio" }).where(eq(schema.searches.id, sr.id));
    poke(p.id, sr.id); // senza ascolto non succede nulla
    await new Promise((r) => setTimeout(r, 100));
    expect(edits(chatId)).toHaveLength(0);
    setupSearchStatus({ force: true, groupMs: 40, retryMs: [10, 10, 10] });
    await searchStatusRealigned();
    expect(edits(chatId)).toHaveLength(1);
    expect(edits(chatId)[0]).toMatchObject({ messageId: 77 });
    expect(edits(chatId)[0]!.text).toContain("🔎 Ricerca in corso");
    expect((await row(sr.id)).telegramStatusText).toBe(edits(chatId)[0]!.text);
  });

  it("ricerca chiusa con i tentativi esauriti: il riallineamento periodico scrive il testo finale", async () => {
    const { sr, chatId, structs, fields, start } = await setup({ auto: true });
    teardownSearchStatus();
    setupSearchStatus({ force: true, groupMs: 40, retryMs: [], sweepMs: 400 });
    await searchStatusRealigned();
    await started(sr.id, chatId);
    failNext.telegram_edit = new ProviderError("Telegram editMessageText 503", "telegram", true, "503");
    await answer(structs[0]!, fields[0]!.id, start, "yes");
    await vi.waitFor(() => expect(failNext.telegram_edit).toBeUndefined());
    await vi.waitFor(async () => expect((await row(sr.id)).telegramStatusRef).toBeNull(), { timeout: 5000 });
    expect(edits(chatId).at(-1)!.text).toContain("✅ Prenotazione effettuata");
  });
});
