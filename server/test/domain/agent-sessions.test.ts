import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./helpers";
import { handleTurn } from "../../src/agent";
import { TurnMeter } from "../../src/agent/turn";
import { loadAgentUser } from "../../src/agent/queries";
import { addMessage, loadConversation } from "../../src/agent/state";
import { closeConversationSession, closeSession, ensureVoiceSession, onBeforeSessionClose, runInSession, sweepIdleSessions, touchSession } from "../../src/agent/sessions";
import { QUIET_MS, sweepSessionCleanups } from "../../src/agent/cleanup";
import { setVoiceContext } from "../../src/channels/voice-context";
import { requestAccountDeletion } from "../../src/domain/account";
import { setDomainConfig } from "../../src/domain/config";
import { searchOperationId } from "../../src/domain/metering";
import { currentSession, recordUsage } from "../../src/metering";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { onHangup } from "../../src/routes/webhooks/telnyx-voice";
import { openOutboundSession } from "../../src/agent/sessions";
import { voiceTranscripts } from "../fakes/providers";
import { env } from "../../src/config/env";

const { agentSessions, usageEvents } = schema;

/** Client OpenAI finto al confine del provider: conta le chiamate al modello; `fail` fa lanciare il prossimo giro. */
function fakeOpenAI() {
  const state = { calls: 0, fail: false };
  setOpenAIClient({
    conversations: { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }) },
    responses: {
      create: async () => {
        state.calls++;
        if (state.fail) throw new Error("boom");
        return {
          id: `resp_fake_${Math.random().toString(36).slice(2, 8)}`,
          output: [],
          output_text: "ok",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
  return state;
}

describe.skipIf(!hasDb)("agent sessions (Trello #72, fase C)", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterEach(() => {
    resetConfig();
    setOpenAIClient(null);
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
  const say = (userId: string, text: string, channel: "pwa" | "telegram" | "whatsapp" = "pwa") =>
    handleTurn({ userId, role: "player", channel, externalKey: userId, input: { text } });
  const sessionsOf = async (userId: string) => db.select().from(agentSessions).where(eq(agentSessions.userId, userId)).orderBy(agentSessions.startedAt);

  it("counts messages at write time and links the turn's usage to the session", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { tap: { label: "Sì, prenota" } } });
    const [s, ...rest] = await sessionsOf(p.id);
    expect(rest).toHaveLength(0);
    expect(s).toMatchObject({ kind: "chat", channel: "pwa", actorRole: "player", messagesIn: 2, messagesOut: 2, endedAt: null, pertinence: "pending", blockedAt: null });
    expect(s!.conversationId).toBeTruthy();
    const usage = await db.select().from(usageEvents).where(eq(usageEvents.sessionId, s!.id));
    expect(usage.filter((u) => u.provider === "openai").length).toBeGreaterThan(0);
  });

  it("opens a new session after a gap longer than the idle window and closes the old one at its last activity", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "uno");
    const [first] = await sessionsOf(p.id);
    const idleMs = env.REPORT_CONVERSATION_IDLE_MIN * 60_000;
    // un minuto prima della soglia: stessa sessione
    await db.update(agentSessions).set({ lastActivityAt: new Date(Date.now() - idleMs + 60_000) }).where(eq(agentSessions.id, first!.id));
    await say(p.id, "due");
    expect(await sessionsOf(p.id)).toHaveLength(1);
    // oltre la soglia: nuova sessione, la vecchia finisce all'ultima attivita
    const last = new Date(Date.now() - idleMs - 60_000);
    await db.update(agentSessions).set({ lastActivityAt: last }).where(eq(agentSessions.id, first!.id));
    await say(p.id, "tre");
    const all = await sessionsOf(p.id);
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ id: first!.id, endReason: "idle", messagesIn: 2 });
    expect(all[0]!.endedAt!.getTime()).toBe(last.getTime());
    expect(all[1]).toMatchObject({ endedAt: null, messagesIn: 1 });
  });

  it("keeps session_id on usage events after the turn moves to a search (moveTurnUsage)", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    const user = (await loadAgentUser(p.id, "player"))!;
    const conv = await loadConversation("pwa", p.id, user);
    const sid = await touchSession({ conversationId: conv.id, userId: p.id, role: "player", channel: "pwa" });
    const meter = new TurnMeter(user, "pwa");
    await runInSession(sid, () => meter.model({ model: "gpt-test", input: [{ role: "user", content: "x" }] } as never));
    const created = await search(p.id, slot(3));
    await runInSession(sid, () => meter.attachToSearch(created.id));
    const opId = (await searchOperationId(created.id))!;
    const events = await db.select().from(usageEvents).where(eq(usageEvents.sessionId, sid));
    const openai = events.filter((e) => e.provider === "openai");
    expect(openai.length).toBeGreaterThan(0);
    expect(openai.every((e) => e.operationId === opId)).toBe(true);
  });

  it("sets blocked on every rejected turn and clears it on the next admitted one", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    const reset = () => db.delete(schema.agentModelTurns).where(eq(schema.agentModelTurns.userId, p.id));
    setDomainConfig({ agentTurnsPerHour: 1 });
    await say(p.id, "uno");
    expect((await sessionsOf(p.id))[0]!.blockedAt).toBeNull();
    await say(p.id, "due"); // respinto, avviso dato
    let [s] = await sessionsOf(p.id);
    expect(s).toMatchObject({ blockReason: "rate_limit_hour" });
    expect(s!.blockedAt).toBeTruthy();
    // respinto con l'agente zitto (l'audit e' gia scritto): il blocco resta segnato
    await db.update(agentSessions).set({ blockReason: "rate_limit_day" }).where(eq(agentSessions.id, s!.id));
    await say(p.id, "tre");
    [s] = await sessionsOf(p.id);
    expect(s).toMatchObject({ blockReason: "rate_limit_hour" });
    // la quota si libera: turno ammesso
    await reset();
    await say(p.id, "quattro");
    [s] = await sessionsOf(p.id);
    expect(s).toMatchObject({ blockedAt: null, blockReason: null });
    // errore del modello: agent_error
    fake.fail = true;
    await reset();
    await say(p.id, "cinque");
    [s] = await sessionsOf(p.id);
    expect(s).toMatchObject({ blockReason: "agent_error" });
    fake.fail = false;
    await reset();
    await say(p.id, "sei");
    expect((await sessionsOf(p.id))[0]).toMatchObject({ blockedAt: null, blockReason: null });
  });

  it("closes the session on /nuova (before the text goes away) and the next message opens a new one", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    const seen: string[] = [];
    onBeforeSessionClose(async (s, reason) => {
      if (s.userId !== p.id) return;
      const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, s.conversationId!));
      seen.push(`${reason}:${msgs.length}`);
    });
    await say(p.id, "ciao");
    await say(p.id, "/nuova");
    const [first] = await sessionsOf(p.id);
    expect(first).toMatchObject({ endReason: "reset", messagesIn: 1, messagesOut: 1 });
    expect(first!.endedAt).toBeTruthy();
    expect(seen).toEqual(["reset:2"]);
    await say(p.id, "di nuovo");
    const all = await sessionsOf(p.id);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ endedAt: null, messagesIn: 1 });
  });

  it("closes the session as cleanup when the D28 cleanup wipes a quiet chat", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    const old = new Date(Date.now() - QUIET_MS - 60_000);
    await db.update(schema.conversations).set({ lastActivityAt: old, scope: { agent: { cleanupDue: true, pending: {}, proposals: {}, notes: [] } } }).where(eq(schema.conversations.id, s!.conversationId!));
    await db.update(schema.chatMessages).set({ createdAt: old }).where(eq(schema.chatMessages.conversationId, s!.conversationId!));
    await sweepSessionCleanups(new Date(), { userIds: [p.id] });
    const [after] = await sessionsOf(p.id);
    expect(after).toMatchObject({ endReason: "cleanup" });
    expect(await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, s!.conversationId!))).toHaveLength(0);
  });

  it("idle sweep closes abandoned chat sessions at their last activity", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    const last = new Date(Date.now() - (env.REPORT_CONVERSATION_IDLE_MIN + 5) * 60_000);
    await db.update(agentSessions).set({ lastActivityAt: last }).where(eq(agentSessions.id, s!.id));
    await sweepIdleSessions();
    const [after] = await sessionsOf(p.id);
    expect(after).toMatchObject({ endReason: "idle" });
    expect(after!.endedAt!.getTime()).toBe(last.getTime());
    await closeConversationSession(s!.conversationId!, "reset"); // gia chiusa: nessun effetto
    expect((await sessionsOf(p.id))[0]!.endReason).toBe("idle");
  });

  it("an assistant notice on a quiet chat is counted but does not extend the session", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    const old = new Date(Date.now() - 10 * 60_000);
    await db.update(agentSessions).set({ lastActivityAt: old }).where(eq(agentSessions.id, s!.id));
    await addMessage(s!.conversationId!, "assistant", "avviso");
    const [after] = await sessionsOf(p.id);
    expect(after!.messagesOut).toBe(2);
    expect(after!.lastActivityAt.getTime()).toBe(old.getTime());
  });

  it("account deletion detaches the user and clears the explanation", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    await db.update(agentSessions).set({ explanation: "spiegazione", explanationSource: "llm", explanationAt: new Date() }).where(eq(agentSessions.id, s!.id));
    setDomainConfig({ accountDeletionGraceDays: 0 });
    expect((await requestAccountDeletion(p.id)).deleted).toBe(true);
    const [after] = await db.select().from(agentSessions).where(eq(agentSessions.id, s!.id));
    expect(after).toMatchObject({ userId: null, conversationId: null, explanation: null, explanationSource: "fallback", explanationAt: null, pertinence: "relevant", messagesIn: 1 });
  });

  it("account deletion closes open sessions, marks them final and does not run the close hook", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    const ran: string[] = [];
    onBeforeSessionClose(async (x) => {
      ran.push(x.id);
    });
    setDomainConfig({ accountDeletionGraceDays: 0 });
    await requestAccountDeletion(p.id);
    const [after] = await db.select().from(agentSessions).where(eq(agentSessions.id, s!.id));
    expect(after).toMatchObject({ endReason: "cleanup", pertinence: "relevant", explanationSource: "fallback" });
    expect(after!.endedAt).toBeTruthy();
    expect(after!.classifiedThrough).toBeTruthy();
    expect(ran).not.toContain(s!.id);
  });

  it("close hooks run outside the session: their usage is never attributed to it", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    let seen: string | undefined = "unset";
    onBeforeSessionClose(async (x) => {
      if (x.id !== s!.id) return;
      await recordUsage({ provider: "openai", metric: "input_tokens", quantity: 7, unit: "token", model: "classifier-test", providerRef: `hook-${s!.id}`, zeroCostIfNoPrice: true });
      seen = currentSession()?.sessionId;
    });
    // chiusura dentro un contesto di sessione (come il turno `/nuova`)
    await runInSession(s!.id, () => closeConversationSession(s!.conversationId!, "reset"));
    expect(seen).toBeUndefined();
    const [ev] = await db.select().from(usageEvents).where(eq(usageEvents.providerRef, `hook-${s!.id}`));
    expect(ev!.sessionId).toBeNull();
  });

  it("an idle close loses the race against fresh activity (the session stays open)", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    expect(await closeSession(s!.id, "idle", new Date(), { idleBefore: new Date(Date.now() - 30 * 60_000) })).toBe(false);
    expect((await sessionsOf(p.id))[0]!.endedAt).toBeNull();
    expect(await closeSession(s!.id, "idle", new Date())).toBe(true);
    expect(await closeSession(s!.id, "idle", new Date())).toBe(false);
  });

  it("a conversation that changes user or role starts a new session", async () => {
    const p = await newPlayer();
    const q = await newPlayer();
    fakeOpenAI();
    await say(p.id, "ciao");
    const [s] = await sessionsOf(p.id);
    const id2 = await touchSession({ conversationId: s!.conversationId!, userId: q.id, role: "player", channel: "pwa" });
    expect(id2).not.toBe(s!.id);
    const [old] = await db.select().from(agentSessions).where(eq(agentSessions.id, s!.id));
    expect(old!.endedAt).toBeTruthy();
    const [fresh] = await db.select().from(agentSessions).where(eq(agentSessions.id, id2));
    expect(fresh).toMatchObject({ userId: q.id, endedAt: null });
  });

  describe("voice", () => {
    it("a hangup that arrives before call.initiated still closes the session; a late hangup beats a cleanup close", async () => {
      const callControlId = `v3:early-${Math.random().toString(36).slice(2, 10)}`;
      await onHangup({ call_control_id: callControlId, end_time: new Date().toISOString() });
      const id = await ensureVoiceSession({ callControlId, direction: "inbound" });
      let [r] = await db.select().from(agentSessions).where(eq(agentSessions.id, id));
      expect(r).toMatchObject({ endReason: "hangup", talkSeconds: 0, messagesIn: 0 });
      const id2 = await ensureVoiceSession({ callControlId: `${callControlId}-b`, direction: "inbound" });
      await closeSession(id2, "cleanup");
      await onHangup({ call_control_id: `${callControlId}-b`, end_time: new Date().toISOString() });
      [r] = await db.select().from(agentSessions).where(eq(agentSessions.id, id2));
      expect(r).toMatchObject({ endReason: "hangup", talkSeconds: 0 });
    });

    const waitFor = async <T>(fn: () => Promise<T | undefined | false>, ms = 8000): Promise<T> => {
      const end = Date.now() + ms;
      for (;;) {
        const v = await fn();
        if (v) return v as T;
        if (Date.now() > end) throw new Error("waitFor timeout");
        await new Promise((r) => setTimeout(r, 100));
      }
    };

    it("inbound call: session from initiated to hangup, usage linked, message counts from the Telnyx transcript", async () => {
      const callControlId = `v3:call-${Math.random().toString(36).slice(2, 10)}`;
      const telnyxSession = `sess-${Math.random().toString(36).slice(2, 10)}`;
      const g = (await w.structure()).gestoreId;
      // call_attempt registrato prima che la riga esista
      await recordUsage({ provider: "telnyx_voice", metric: "call_attempt", quantity: 1, unit: "call", providerRef: callControlId, zeroCostIfNoPrice: true });
      const id = await ensureVoiceSession({ callControlId, telnyxSessionId: telnyxSession, direction: "inbound", userId: g, role: "gestore" });
      expect(await ensureVoiceSession({ callControlId, direction: "inbound" })).toBe(id); // idempotente
      const [open] = await db.select().from(agentSessions).where(eq(agentSessions.id, id));
      expect(open).toMatchObject({ kind: "voice", channel: "voice", direction: "inbound", telnyxSessionId: telnyxSession, endedAt: null, messagesIn: null, pertinence: "pending", userId: g });

      voiceTranscripts.set(callControlId, [
        { role: "tool", text: "hangup" },
        { role: "assistant", text: "Ciao!" },
        { role: "assistant", text: null },
        { role: "user", text: "Il campo B è occupato" },
        { role: "assistant", text: "Fatto" },
      ]);
      await setVoiceContext(callControlId, { answeredAt: new Date(Date.now() - 95_000).toISOString() });
      await onHangup({ call_control_id: callControlId, call_session_id: telnyxSession, end_time: new Date().toISOString() });

      const closed = await waitFor(async () => {
        const [r] = await db.select().from(agentSessions).where(eq(agentSessions.id, id));
        return r!.messagesIn !== null ? r : undefined;
      });
      expect(closed).toMatchObject({ endReason: "hangup", talkSeconds: 95, messagesIn: 1, messagesOut: 2 });
      expect(closed.endedAt).toBeTruthy();
      const events = await db.select().from(usageEvents).where(and(eq(usageEvents.provider, "telnyx_voice"), eq(usageEvents.providerRef, callControlId)));
      expect(events.map((e) => e.metric).sort()).toEqual(["ai_assistant_cost", "call_attempt", "call_seconds"]);
      expect(events.every((e) => e.sessionId === id)).toBe(true);
    });

    it("outbound call we place: relevant at once, linked to the callee and to the call_attempt already recorded", async () => {
      const s = await w.structure();
      const callControlId = `v3:out-${Math.random().toString(36).slice(2, 10)}`;
      const [outbox] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: {} }).returning();
      await recordUsage({ provider: "telnyx_voice", metric: "call_attempt", quantity: 1, unit: "call", providerRef: callControlId, zeroCostIfNoPrice: true });
      await openOutboundSession(callControlId, outbox!.id);
      await openOutboundSession(callControlId, outbox!.id, "tsid-1"); // call.initiated dopo: completa
      const [row] = await db.select().from(agentSessions).where(eq(agentSessions.callControlId, callControlId));
      expect(row).toMatchObject({ direction: "outbound", pertinence: "relevant", userId: s.gestoreId, structureId: s.id, actorRole: "gestore", telnyxSessionId: "tsid-1" });
      const [ev] = await db.select().from(usageEvents).where(eq(usageEvents.providerRef, callControlId));
      expect(ev!.sessionId).toBe(row!.id);
    });

    it("a voice session without a transcript keeps null counters (best effort)", async () => {
      const callControlId = `v3:nt-${Math.random().toString(36).slice(2, 10)}`;
      const id = await ensureVoiceSession({ callControlId, direction: "inbound" });
      await onHangup({ call_control_id: callControlId, end_time: new Date().toISOString() });
      const [r] = await db.select().from(agentSessions).where(eq(agentSessions.id, id));
      expect(r).toMatchObject({ endReason: "hangup", talkSeconds: 0, messagesIn: 0, messagesOut: 0 });
    });
  });
});
