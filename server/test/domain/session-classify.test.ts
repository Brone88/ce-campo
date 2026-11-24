import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema } from "./helpers";
import { handleTurn } from "../../src/agent";
import { SUMMARY_MAX, classifySessionById, flushClassifications, installClassifyScheduler, sanitizeSummary, settlePendingSessions } from "../../src/agent/classify";
import { QUIET_MS, sweepSessionCleanups } from "../../src/agent/cleanup";
import { loadAgentUser } from "../../src/agent/queries";
import { addMessage, loadConversation } from "../../src/agent/state";
import { closeSession, ensureVoiceSession, openOutboundSession, touchSession } from "../../src/agent/sessions";
import { setVoiceContext } from "../../src/channels/voice-context";
import { requestAccountDeletion } from "../../src/domain/account";
import { setDomainConfig } from "../../src/domain/config";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { onHangup } from "../../src/routes/webhooks/telnyx-voice";
import { voiceTranscripts } from "../fakes/providers";

const { agentSessions, usageEvents, operations } = schema;

interface Review {
  pertinent: boolean;
  summary: string;
}
/** Client OpenAI finto: i giri dell'agente rispondono «ok», la valutazione di sessione risponde col JSON in `next`. */
function fakeOpenAI() {
  const state = {
    reviews: [] as { model: string; instructions: string; input: string; format: { name?: string; strict?: boolean } | undefined }[],
    next: { pertinent: true, summary: "L'utente cercava un campo per una partita." } as Review | Error | string,
    /** Se impostata, la valutazione aspetta che si risolva (per osservare lo stato provvisorio). */
    gate: undefined as Promise<void> | undefined,
  };
  setOpenAIClient({
    conversations: { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }) },
    responses: {
      create: async (params: { model: string; instructions?: string; input: unknown; text?: { format?: { name?: string; strict?: boolean } } }) => {
        const isReview = params.text?.format?.name === "session_review";
        if (isReview) {
          state.reviews.push({ model: params.model, instructions: String(params.instructions), input: String(params.input), format: params.text?.format });
          if (state.gate) await state.gate;
          if (state.next instanceof Error) throw state.next;
        }
        return {
          id: `resp_fake_${Math.random().toString(36).slice(2, 8)}`,
          output: [],
          output_text: isReview ? (typeof state.next === "string" ? state.next : JSON.stringify(state.next)) : "ok",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
  return state;
}

describe("sanitizeSummary", () => {
  it("masks phone numbers and emails and caps at 400 characters", () => {
    const out = sanitizeSummary("Ha scritto a mario.rossi@example.com e chiamato +39 333 1234567 o 0612345678 il 12/05 alle 18.");
    expect(out).not.toMatch(/example\.com|333|0612345678/);
    expect(out).toContain("[email]");
    expect(out).toContain("[telefono]");
    expect(out).toContain("12/05 alle 18");
    for (const keep of ["12.05.2026", "il 24-11-2026", "2026-11-24", "sabato 18.00-19.30", "campo 5 18.00 - 19.00", "il 24.11 18.30"]) expect(sanitizeSummary(keep)).toBe(keep);
    for (const mask of ["+39 333 1234567", "3331234567", "0322 260015"]) expect(sanitizeSummary(`chiama ${mask} ora`)).toBe("chiama [telefono] ora");
    const long = sanitizeSummary("a".repeat(900));
    expect(long.length).toBeLessThanOrEqual(SUMMARY_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe.skipIf(!hasDb)("session pertinence and explanation (Trello #72, fase D)", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterEach(() => {
    resetConfig();
    setOpenAIClient(null);
    installClassifyScheduler(undefined);
  });
  afterAll(async () => {
    await w.cleanup();
    await closeDb();
  });

  const newPlayer = async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    return w.player({ order: [f.id] });
  };
  const say = (userId: string, text: string) => handleTurn({ userId, role: "player", channel: "pwa", externalKey: userId, input: { text } });
  const sessionsOf = async (userId: string) => db.select().from(agentSessions).where(eq(agentSessions.userId, userId)).orderBy(agentSessions.startedAt);
  const reviewOps = async (userId: string) => db.select().from(operations).where(and(eq(operations.userId, userId), eq(operations.type, "session_review")));
  const bareSession = async (userId: string) => {
    const conv = await loadConversation("pwa", userId, (await loadAgentUser(userId, "player"))!);
    const sid = await touchSession({ conversationId: conv.id, userId, role: "player", channel: "pwa" });
    return { conv, sid };
  };

  it("classifies incrementally, stores the summary and does not call again without a new message", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    await say(p.id, "Vorrei prenotare un campo, scrivetemi a mario.rossi@example.com o al 333 1234567");
    const [s] = await sessionsOf(p.id);
    expect(s).toMatchObject({ pertinence: "pending", classifiedThrough: null });
    await classifySessionById(s!.id);
    const [after] = await sessionsOf(p.id);
    expect(after).toMatchObject({ pertinence: "relevant", explanation: "L'utente cercava un campo per una partita.", explanationSource: "llm" });
    expect(after!.classifiedThrough).toBeTruthy();
    expect(after!.explanationAt).toBeTruthy();
    expect(fake.reviews).toHaveLength(1);
    const r = fake.reviews[0]!;
    expect(r.format).toMatchObject({ name: "session_review", strict: true });
    expect(r.input).toContain("Vorrei prenotare un campo");
    expect(r.input).not.toMatch(/example\.com|1234567/); // contatti mascherati anche in ingresso
    expect(r.instructions).toMatch(/SOLO i messaggi dell'utente/);
    await classifySessionById(s!.id); // nulla di nuovo
    expect(fake.reviews).toHaveLength(1);
    // un messaggio nuovo: si rivaluta tutta la finestra
    fake.next = { pertinent: false, summary: "Chiacchiere." };
    await say(p.id, "Che tempo fa domani a Berlino?");
    await classifySessionById(s!.id);
    expect(fake.reviews).toHaveLength(2);
    expect(fake.reviews[1]!.input).toContain("Berlino");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "not_relevant", explanation: "Chiacchiere." });
  });

  it("meters the review as a session_review operation, never attributed to the session", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "Cerco una partita di calcetto");
    const [s] = await sessionsOf(p.id);
    await classifySessionById(s!.id);
    const ops = await reviewOps(p.id);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ outcome: "completed", channel: "pwa" });
    const events = await db.select().from(usageEvents).where(eq(usageEvents.operationId, ops[0]!.id));
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.sessionId === null)).toBe(true);
    const own = await db.select().from(usageEvents).where(eq(usageEvents.sessionId, s!.id));
    expect(own.some((e) => e.operationId === ops[0]!.id)).toBe(false);
  });

  it("applies the 400-character cap and PII mask to the stored summary", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    fake.next = { pertinent: true, summary: `Ha chiamato il 06 1234 5678 e scritto a a@b.it. ${"x".repeat(600)}` };
    await say(p.id, "Prenotazione campo");
    const [s] = await sessionsOf(p.id);
    await classifySessionById(s!.id);
    const [after] = await sessionsOf(p.id);
    expect(after!.explanation!.length).toBeLessThanOrEqual(SUMMARY_MAX);
    expect(after!.explanation).not.toMatch(/a@b\.it|1234 5678/);
  });

  it("buttons-only and terse replies are relevant without calling the model", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    const { conv, sid } = await bareSession(p.id);
    await addMessage(conv.id, "user", "Sì, prenota", [], "tap");
    await addMessage(conv.id, "user", "2");
    await classifySessionById(sid);
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "relevant", explanation: null, explanationSource: "fallback" });
    expect(fake.reviews).toHaveLength(0);
  });

  it("finalizes before /nuova: the text read before deletion is classified", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    await say(p.id, "Controllo la disponibilità del campo A per sabato");
    await say(p.id, "/nuova");
    await flushClassifications();
    const [s] = await sessionsOf(p.id);
    expect(s).toMatchObject({ endReason: "reset", pertinence: "relevant", explanationSource: "llm" });
    expect(fake.reviews).toHaveLength(1);
    expect(fake.reviews[0]!.input).toContain("disponibilità del campo A");
    expect(await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, s!.conversationId!))).toHaveLength(0);
    expect(JSON.stringify(s)).not.toContain("campo A per sabato"); // nessun testo conservato nella riga
  });

  it("finalizes before the D28 cleanup wipes the chat (awaited)", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    fake.next = { pertinent: false, summary: "Domande generali." };
    await say(p.id, "Raccontami una barzelletta");
    const [s] = await sessionsOf(p.id);
    const old = new Date(Date.now() - QUIET_MS - 60_000);
    await db.update(schema.conversations).set({ lastActivityAt: old, scope: { agent: { cleanupDue: true, pending: {}, proposals: {}, notes: [] } } }).where(eq(schema.conversations.id, s!.conversationId!));
    await db.update(schema.chatMessages).set({ createdAt: old }).where(eq(schema.chatMessages.conversationId, s!.conversationId!));
    await db.update(agentSessions).set({ startedAt: old, lastActivityAt: old }).where(eq(agentSessions.id, s!.id));
    await sweepSessionCleanups(new Date(), { userIds: [p.id] });
    expect((await sessionsOf(p.id))[0]).toMatchObject({ endReason: "cleanup", pertinence: "not_relevant", explanation: "Domande generali.", explanationSource: "llm" });
    expect(fake.reviews[0]!.input).toContain("barzelletta");
    expect(await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, s!.conversationId!))).toHaveLength(0);
  });

  it("an idle close classifies what the incremental job has not seen yet, and is idempotent", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    const queued: string[] = [];
    installClassifyScheduler(async (id) => {
      queued.push(id);
    });
    await say(p.id, "Prenota il campo B");
    const [s] = await sessionsOf(p.id);
    queued.length = 0;
    await closeSession(s!.id, "idle");
    // la chiusura per inattivita' non aspetta il modello: accoda il job (il testo esiste ancora)
    expect(fake.reviews).toHaveLength(0);
    expect(queued).toEqual([s!.id]);
    await classifySessionById(s!.id);
    expect(fake.reviews).toHaveLength(1);
    await closeSession(s!.id, "idle"); // già chiusa
    await classifySessionById(s!.id); // nulla di nuovo
    expect(fake.reviews).toHaveLength(1);
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "relevant", explanationSource: "llm" });
  });

  it("falls back when the model fails at close (relevant by rule, no stored text) and keeps an earlier model result", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    fake.next = new Error("boom");
    await say(p.id, "Vorrei un campo");
    const [s] = await sessionsOf(p.id);
    // incrementale: l'errore si rilancia (il job riprova), la riga resta pending
    await expect(classifySessionById(s!.id)).rejects.toThrow("boom");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "pending", explanation: null });
    expect((await reviewOps(p.id))[0]).toMatchObject({ outcome: "not_completed" });
    // pulizia D28 (awaited): pertinente per regola, ripiego
    await closeSession(s!.id, "cleanup");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "relevant", explanation: null, explanationSource: "fallback" });

    const q = await newPlayer();
    fake.next = { pertinent: false, summary: "Fuori tema." };
    await say(q.id, "Parlami di cucina");
    const [t] = await sessionsOf(q.id);
    await classifySessionById(t!.id);
    fake.next = new Error("boom");
    await say(q.id, "e di vini");
    await closeSession(t!.id, "cleanup");
    expect((await sessionsOf(q.id))[0]).toMatchObject({ pertinence: "not_relevant", explanation: "Fuori tema.", explanationSource: "llm" });
  });

  it("falls back on malformed model output", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    fake.next = "non è json";
    await say(p.id, "Vorrei un campo");
    const [s] = await sessionsOf(p.id);
    await closeSession(s!.id, "cleanup");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "relevant", explanationSource: "fallback", explanation: null });
  });

  it("a closed session with no user message at all is relevant by rule", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    const { sid } = await bareSession(p.id);
    await closeSession(sid, "idle");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "relevant", explanation: null, explanationSource: "fallback" });
    expect(fake.reviews).toHaveLength(0);
  });

  it("skips sessions of a deleted account", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    await say(p.id, "Vorrei un campo");
    const [s] = await sessionsOf(p.id);
    setDomainConfig({ accountDeletionGraceDays: 0 });
    await requestAccountDeletion(p.id);
    await classifySessionById(s!.id);
    const [after] = await db.select().from(agentSessions).where(eq(agentSessions.id, s!.id));
    expect(after).toMatchObject({ userId: null, pertinence: "relevant", explanation: null, explanationSource: "fallback" });
    expect(fake.reviews).toHaveLength(0);
  });

  it("/nuova writes a provisional relevant fallback at once; the background model result overwrites it", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    fake.next = { pertinent: false, summary: "Domande di cucina." };
    await say(p.id, "Come si fa la carbonara?");
    let release!: () => void;
    fake.gate = new Promise<void>((r) => (release = r));
    await say(p.id, "/nuova");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ endReason: "reset", pertinence: "relevant", explanation: null, explanationSource: "fallback" });
    release();
    await flushClassifications();
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "not_relevant", explanation: "Domande di cucina.", explanationSource: "llm" });
  });

  it("a mixed session (typed chit-chat plus a tap or a terse reply) is relevant; the summary still comes from the model", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    fake.next = { pertinent: false, summary: "Saluti e una conferma." };
    const { conv, sid } = await bareSession(p.id);
    await addMessage(conv.id, "user", "ciao");
    await addMessage(conv.id, "user", "Sì, prenota", [], "tap");
    await classifySessionById(sid);
    expect(fake.reviews).toHaveLength(1);
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "relevant", explanation: "Saluti e una conferma.", explanationSource: "llm" });
    expect(fake.reviews[0]!.instructions).toMatch(/nel dubbio, true/);
    expect(fake.reviews[0]!.input).not.toMatch(/Sì, prenota/);
  });

  it("an idle close with the model down leaves the session pending; the sweep settles it after 35 minutes", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    fake.next = new Error("down");
    await say(p.id, "Vorrei un campo");
    const [s] = await sessionsOf(p.id);
    await closeSession(s!.id, "idle");
    await expect(classifySessionById(s!.id)).rejects.toThrow("down");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "pending", explanationSource: null });
    expect(await settlePendingSessions(new Date(Date.now() + 10 * 60_000))).toBeGreaterThanOrEqual(0);
    expect((await sessionsOf(p.id))[0]!.pertinence).toBe("pending"); // chiusa da meno di 35 minuti
    await db.update(agentSessions).set({ endedAt: new Date(Date.now() - 40 * 60_000) }).where(eq(agentSessions.id, s!.id));
    await settlePendingSessions();
    expect((await sessionsOf(p.id))[0]).toMatchObject({ pertinence: "relevant", explanation: null, explanationSource: "fallback" });
  });

  it("enqueues the incremental job only for typed user messages", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    const queued: string[] = [];
    installClassifyScheduler(async (id) => {
      queued.push(id);
    });
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    await addMessage(s!.conversationId!, "user", "Sì", [], "tap");
    await addMessage(s!.conversationId!, "assistant", "ok");
    expect(queued).toEqual([s!.id]);
  });

  describe("voice", () => {
    const waitFor = async <T>(fn: () => Promise<T | undefined | false>, ms = 8000): Promise<T> => {
      const end = Date.now() + ms;
      for (;;) {
        const v = await fn();
        if (v) return v as T;
        if (Date.now() > end) throw new Error("waitFor timeout");
        await new Promise((r) => setTimeout(r, 100));
      }
    };

    it("classifies an inbound call from the Telnyx transcript read at hangup", async () => {
      const fake = fakeOpenAI();
      fake.next = { pertinent: false, summary: "Il chiamante faceva domande fuori tema." };
      const callControlId = `v3:cls-${Math.random().toString(36).slice(2, 10)}`;
      const id = await ensureVoiceSession({ callControlId, direction: "inbound" });
      voiceTranscripts.set(callControlId, [
        { role: "assistant", text: "Buongiorno" },
        { role: "user", text: "Mi dai la ricetta della carbonara?" },
      ]);
      await setVoiceContext(callControlId, { answeredAt: new Date(Date.now() - 30_000).toISOString() });
      await onHangup({ call_control_id: callControlId, end_time: new Date().toISOString() });
      const done = await waitFor(async () => {
        const [r] = await db.select().from(agentSessions).where(eq(agentSessions.id, id));
        return r!.pertinence !== "pending" ? r : undefined;
      });
      expect(done).toMatchObject({ pertinence: "not_relevant", explanationSource: "llm", explanation: "Il chiamante faceva domande fuori tema." });
      expect(fake.reviews[0]!.input).toContain("carbonara");
      expect(fake.reviews[0]!.input).toMatch(/chiamata in ingresso/);
    });

    it("a call we placed stays relevant whatever the model says, and a call with no talk time is relevant by rule", async () => {
      const fake = fakeOpenAI();
      fake.next = { pertinent: false, summary: "Il gestore ha risposto brevemente." };
      const s = await w.structure();
      const callControlId = `v3:out-cls-${Math.random().toString(36).slice(2, 10)}`;
      const [outbox] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: {} }).returning();
      await openOutboundSession(callControlId, outbox!.id);
      voiceTranscripts.set(callControlId, [{ role: "user", text: "Sì, il campo è libero" }]);
      await setVoiceContext(callControlId, { answeredAt: new Date(Date.now() - 20_000).toISOString() });
      await onHangup({ call_control_id: callControlId, end_time: new Date().toISOString() });
      const done = await waitFor(async () => {
        const [r] = await db.select().from(agentSessions).where(eq(agentSessions.callControlId, callControlId));
        return r!.explanationSource ? r : undefined;
      });
      expect(done).toMatchObject({ pertinence: "relevant", explanationSource: "llm", explanation: "Il gestore ha risposto brevemente." });

      const quiet = `v3:none-${Math.random().toString(36).slice(2, 10)}`;
      const qid = await ensureVoiceSession({ callControlId: quiet, direction: "inbound" });
      await onHangup({ call_control_id: quiet, end_time: new Date().toISOString() });
      expect((await db.select().from(agentSessions).where(eq(agentSessions.id, qid)))[0]).toMatchObject({ pertinence: "relevant", explanation: null, explanationSource: "fallback" });
    });
  });
});
