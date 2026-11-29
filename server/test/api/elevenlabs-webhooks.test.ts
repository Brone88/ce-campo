import { createHmac, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installScheduler } from "../../src/domain";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { ensureVoiceSession } from "../../src/agent/sessions";
import { encodeClientState } from "../../src/metering/providers/telnyx";
import { onAnswered, onBridgeLegEvent, onInitiated } from "../../src/routes/webhooks/telnyx-voice";
import { getCallToken, getVoiceContext, markActiveCall, saveCallToken, setVoiceContext } from "../../src/channels/voice-context";
import { transferFailures } from "../fakes/providers";
import { ProviderError } from "../../src/metering/providers/errors";
import { app, closeDb, db, sent, waitFor } from "./helpers";

const INIT_SECRET = `init-${randomUUID()}`;
const HOOK_SECRET = `hook-${randomUUID()}`;
const AGENT_ID = `agent-${randomUUID()}`;
const newPhone = () => "+39333" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0");

// Telnyx firma i webhook con Ed25519: una coppia di chiavi di test per /webhooks/telnyx/voice/inbound
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const originalEnv = { ...env };

beforeAll(() => {
  env.ELEVENLABS_INIT_SECRET = INIT_SECRET;
  env.ELEVENLABS_WEBHOOK_SECRET = HOOK_SECRET;
  env.ELEVENLABS_AGENT_ID = AGENT_ID;
  env.TELNYX_PUBLIC_KEY = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
});
afterAll(async () => {
  Object.assign(env, originalEnv);
  await closeDb();
});

const hangups: { id: string; reason: string }[] = [];
beforeEach(() => {
  hangups.length = 0;
  installScheduler({
    async scheduleVoiceHangup(id, _peer, _at, reason) {
      hangups.push({ id, reason });
    },
  });
});
afterEach(() => {
  installScheduler({ async scheduleVoiceHangup() {} });
  env.VOICE_ENGINE = "telnyx";
});

/** Una chiamata registrata come dopo `onInitiated`/`dialCall`: contesto con le variabili, token, linea occupata. */
async function callOf(opts: { phone?: string; outboxId?: string } = {}) {
  const callControlId = `v3:${randomUUID()}`;
  const token = randomUUID().replace(/-/g, "");
  const phone = opts.phone ?? newPhone();
  await saveCallToken(token, { callControlId, outboxId: opts.outboxId, result: null });
  await setVoiceContext(callControlId, { outboxId: opts.outboxId, peerPhone: phone, assistantVariables: { call_token: token, call_mode: "inbound", opening_line: "Buongiorno", today: "oggi" } });
  await markActiveCall(phone, callControlId);
  return { callControlId, token, phone };
}

describe("POST /webhooks/elevenlabs/init", () => {
  const post = (body: unknown, bearer: string | null = INIT_SECRET) => {
    let r = request(app).post("/webhooks/elevenlabs/init").set("Content-Type", "application/json");
    if (bearer) r = r.set("Authorization", `Bearer ${bearer}`);
    return r.send(JSON.stringify(body));
  };
  const initBody = (over: Record<string, unknown> = {}) => ({ caller_id: "+390000000099", called_number: "+390000000001", agent_id: AGENT_ID, call_sid: "sid", conversation_id: `conv-${randomUUID()}`, ...over });

  it("resolves the call from the X-Call-Token SIP header (map or array) and answers with its variables", async () => {
    const call = await callOf();
    const conversation_id = `conv-${randomUUID()}`;
    const r1 = await post(initBody({ conversation_id, sip_headers: { "x-call-token": call.token } }));
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({ type: "conversation_initiation_client_data", dynamic_variables: expect.objectContaining({ call_token: call.token, call_mode: "inbound" }) });
    expect((await getVoiceContext(call.callControlId))?.elevenConversationId).toBe(conversation_id);
    const r2 = await post(initBody({ conversation_id, sip_headers: [{ name: "X-Call-Token", value: call.token }] }));
    expect(r2.status).toBe(200);
    expect(r2.body.dynamic_variables.call_token).toBe(call.token);
  });

  it("there is no fallback on the caller's number: without the header the call is a 404 even if the line is busy", async () => {
    const call = await callOf();
    const r = await post(initBody({ caller_id: call.phone }));
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.body)).not.toContain(call.token);
  });

  it("refuses a second conversation on the same call (409) but accepts a repeat of the same one", async () => {
    const call = await callOf();
    const sip_headers = { "x-call-token": call.token };
    const first = `conv-${randomUUID()}`;
    expect((await post(initBody({ sip_headers, conversation_id: first }))).status).toBe(200);
    expect((await post(initBody({ sip_headers, conversation_id: first }))).status).toBe(200);
    expect((await post(initBody({ sip_headers, conversation_id: `conv-${randomUUID()}` }))).status).toBe(409);
    expect((await getVoiceContext(call.callControlId))?.elevenConversationId).toBe(first);
  });

  it("an unknown call is a 404, never the default variables", async () => {
    expect((await post(initBody({ sip_headers: { "x-call-token": "nope" } }))).status).toBe(404);
    // token valido ma senza variabili nel contesto
    const callControlId = `v3:${randomUUID()}`;
    const token = randomUUID().replace(/-/g, "");
    await saveCallToken(token, { callControlId, result: null });
    expect((await post(initBody({ sip_headers: { "x-call-token": token } }))).status).toBe(404);
  });

  it("wrong or missing bearer is a 401, another agent a 403, unconfigured a 503", async () => {
    const call = await callOf();
    const body = initBody({ sip_headers: { "x-call-token": call.token } });
    expect((await post(body, "wrong")).status).toBe(401);
    expect((await post(body, null)).status).toBe(401);
    expect((await post({ ...body, agent_id: "someone-else" })).status).toBe(403);
    env.ELEVENLABS_INIT_SECRET = undefined;
    expect((await post(body)).status).toBe(503);
    env.ELEVENLABS_INIT_SECRET = INIT_SECRET;
  });
});

describe("POST /webhooks/elevenlabs/post-call", () => {
  const sendSigned = (event: unknown, opts: { secret?: string; t?: number; tamper?: boolean } = {}) => {
    const raw = JSON.stringify(event);
    const t = opts.t ?? Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", opts.secret ?? HOOK_SECRET).update(`${t}.${raw}`).digest("hex");
    return request(app)
      .post("/webhooks/elevenlabs/post-call")
      .set("Content-Type", "application/json")
      .set("ElevenLabs-Signature", `t=${t},v0=${sig}`)
      .send(opts.tamper ? raw.replace("conv", "xxxx") : raw);
  };

  it("rejects a bad signature (401) and an unconfigured secret (503)", async () => {
    expect((await sendSigned({ type: "post_call_transcription", data: {} }, { secret: "other" })).status).toBe(401);
    expect((await sendSigned({ type: "post_call_transcription", data: { conversation_id: "conv" } }, { tamper: true })).status).toBe(401);
    expect((await sendSigned({ type: "post_call_transcription", data: {} }, { t: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    env.ELEVENLABS_WEBHOOK_SECRET = undefined;
    expect((await sendSigned({ type: "post_call_transcription", data: {} })).status).toBe(503);
    env.ELEVENLABS_WEBHOOK_SECRET = HOOK_SECRET;
  });

  it("records the real cost and the message counts of the call, once", async () => {
    const call = await callOf();
    await ensureVoiceSession({ callControlId: call.callControlId, direction: "inbound" });
    const conversation_id = `conv-${randomUUID()}`;
    const event = {
      type: "post_call_transcription",
      event_timestamp: Math.floor(Date.now() / 1000),
      data: {
        conversation_id,
        agent_id: AGENT_ID,
        status: "done",
        transcript: [
          { role: "agent", message: "Buongiorno" },
          { role: "user", message: "Ciao" },
          { role: "agent", message: "Dimmi pure" },
          { role: "user", message: null },
          { role: "agent", message: null, tool_calls: [{ tool_name: "get_calendar" }] },
        ],
        conversation_initiation_client_data: { dynamic_variables: { call_token: call.token } },
        metadata: { call_duration_secs: 75, cost: 1500, cost_fiat: 0.12, charging: { llm_price: 0.003 } },
      },
    };
    expect((await sendSigned(event)).status).toBe(200);
    const events = await waitFor(async () => {
      const rows = await db.select().from(schema.usageEvents).where(and(eq(schema.usageEvents.provider, "elevenlabs_voice"), eq(schema.usageEvents.providerRef, conversation_id)));
      // l'evento nasce e poi riceve il costo reale: si aspetta anche quello
      return rows.length === 1 && rows.every((r) => r.actualNativeMicros !== null) ? rows : undefined;
    });
    const minutes = events.find((e) => e.metric === "call_seconds")!;
    expect(minutes).toMatchObject({ quantity: 75, unit: "second", actualNativeMicros: 120_000, actualCurrency: "USD", actualSource: "elevenlabs-webhook", missing: false });
    expect(minutes.actualCostMicros).toBeGreaterThan(0);
    // cost_fiat comprende gia' la parte LLM: nessun evento separato
    expect(events.map((e) => e.metric)).toEqual(["call_seconds"]);
    const [session] = await waitFor(async () => {
      const rows = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, call.callControlId));
      return rows[0]?.messagesIn !== null && rows[0]?.messagesIn !== undefined ? rows : undefined;
    });
    expect(session).toMatchObject({ messagesIn: 1, messagesOut: 2 });
    expect(events.every((e) => e.sessionId === session!.id)).toBe(true);
    // lo stesso evento ripetuto non registra due volte
    expect((await sendSigned(event)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    const again = await db.select().from(schema.usageEvents).where(eq(schema.usageEvents.providerRef, conversation_id));
    expect(again).toHaveLength(1);
  });

  it("closes the call still open after the conversation ended (ElevenLabs does not hang up the SIP leg), never one already ended or held by another conversation", async () => {
    const postCall = (token: string, conversation_id: string) => ({
      type: "post_call_transcription",
      data: { conversation_id, transcript: [], conversation_initiation_client_data: { dynamic_variables: { call_token: token } }, metadata: { call_duration_secs: 10, cost_fiat: 0.01 } },
    });
    const open = await callOf();
    const conv = `conv-${randomUUID()}`;
    await setVoiceContext(open.callControlId, { elevenConversationId: conv });
    expect((await sendSigned(postCall(open.token, conv))).status).toBe(200);
    await waitFor(async () => (sent.hangups.includes(open.callControlId) ? true : undefined));

    const ended = await callOf();
    await setVoiceContext(ended.callControlId, { endedAt: new Date().toISOString() });
    const other = await callOf();
    await setVoiceContext(other.callControlId, { elevenConversationId: `conv-${randomUUID()}` });
    const convEnded = `conv-${randomUUID()}`;
    const convOther = `conv-${randomUUID()}`;
    expect((await sendSigned(postCall(ended.token, convEnded))).status).toBe(200);
    expect((await sendSigned(postCall(other.token, convOther))).status).toBe(200);
    await waitFor(async () => {
      const rows = await db.select().from(schema.usageEvents).where(eq(schema.usageEvents.provider, "elevenlabs_voice"));
      const refs = new Set(rows.map((r) => r.providerRef));
      return refs.has(convEnded) && refs.has(convOther) ? true : undefined;
    });
    expect(sent.hangups).not.toContain(ended.callControlId);
    expect(sent.hangups).not.toContain(other.callControlId);
  });

  it("ignores other event types and unknown calls without failing", async () => {
    expect((await sendSigned({ type: "post_call_audio", data: { conversation_id: "conv-a" } })).status).toBe(200);
    expect((await sendSigned({ type: "call_initiation_failure", data: { conversation_id: `conv-${randomUUID()}` } })).status).toBe(200);
    const conv = `conv-${randomUUID()}`;
    expect((await sendSigned({ type: "post_call_transcription", data: { conversation_id: conv, conversation_initiation_client_data: { dynamic_variables: { call_token: "unknown" } } } })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(await db.select().from(schema.usageEvents).where(eq(schema.usageEvents.providerRef, conv))).toHaveLength(0);
  });
});

describe("voice engine elevenlabs on Call Control", () => {
  const withOutbox = async () => {
    const outboxId = randomUUID();
    const call = await callOf({ outboxId });
    await setVoiceContext(call.callControlId, { variables: { call_mode: "availability_check" }, kind: "check.fallback_call" });
    return { ...call, outboxId, client_state: encodeClientState({ outboxId, kind: "check.fallback_call" }) };
  };

  it("onAnswered of an outbound call transfers to the agent and does not start the Telnyx assistant", async () => {
    env.VOICE_ENGINE = "elevenlabs";
    const c = await withOutbox();
    await onAnswered({ call_control_id: c.callControlId, client_state: c.client_state, to: c.phone });
    expect(sent.transfers).toEqual([{ callControlId: c.callControlId, callToken: c.token, from: c.phone, bridgeOf: c.callControlId }]);
    expect(sent.assistantStarts).toHaveLength(0);
    expect(hangups.some((h) => h.id === c.callControlId && h.reason === "max_duration")).toBe(true);
  });

  it("onAnswered retries a transient transfer error once, then hangs up", async () => {
    env.VOICE_ENGINE = "elevenlabs";
    const retried = await withOutbox();
    transferFailures.push(new ProviderError("Telnyx 503", "telnyx", true, "99"));
    await onAnswered({ call_control_id: retried.callControlId, client_state: retried.client_state });
    expect(sent.transfers).toHaveLength(1);
    expect(sent.hangups).not.toContain(retried.callControlId);

    const failed = await withOutbox();
    transferFailures.push(new ProviderError("Telnyx 503", "telnyx", true, "99"), new ProviderError("Telnyx 503", "telnyx", true, "99"));
    await onAnswered({ call_control_id: failed.callControlId, client_state: failed.client_state });
    expect(sent.hangups).toContain(failed.callControlId);
    expect((await getVoiceContext(failed.callControlId))?.startFailed).toBe(true);

    // un rifiuto non e' transitorio: niente secondo tentativo
    const rejected = await withOutbox();
    const before = sent.transfers.length;
    transferFailures.push(new ProviderError("Telnyx 422", "telnyx", false, "90018"));
    await onAnswered({ call_control_id: rejected.callControlId, client_state: rejected.client_state });
    expect(sent.transfers).toHaveLength(before);
    expect(sent.hangups).toContain(rejected.callControlId);
  });

  it("with the default engine onAnswered still starts the Telnyx assistant", async () => {
    const c = await withOutbox();
    await onAnswered({ call_control_id: c.callControlId, client_state: c.client_state });
    expect(sent.assistantStarts.map((s) => s.callControlId)).toContain(c.callControlId);
    expect(sent.transfers).toHaveLength(0);
  });

  it("an authorized incoming call is answered; the transfer goes out on call.answered with the caller as `from`", async () => {
    env.VOICE_ENGINE = "elevenlabs";
    env.ELEVENLABS_SIP_URI = "sip:+390000000001@sip.rtc.elevenlabs.io:5060;transport=tcp";
    const caller = newPhone();
    env.TELNYX_INBOUND_WHITELIST = caller;
    const callControlId = `v3:${randomUUID()}`;
    try {
      await onInitiated({ call_control_id: callControlId, direction: "incoming", connection_id: env.TELNYX_VOICE_APP_ID, from: caller, to: env.TELNYX_INBOUND_NUMBER });
    } finally {
      env.TELNYX_INBOUND_WHITELIST = originalEnv.TELNYX_INBOUND_WHITELIST;
      env.ELEVENLABS_SIP_URI = undefined;
    }
    const token = (await getVoiceContext(callControlId))?.assistantVariables?.call_token;
    expect(token).toBeTruthy();
    expect(sent.answers).toEqual([callControlId]);
    expect(sent.transfers).toHaveLength(0);
    await onAnswered({ call_control_id: callControlId });
    expect(sent.transfers).toEqual([{ callControlId, callToken: token, from: caller, bridgeOf: callControlId }]);
    expect((await getCallToken(token!))?.callControlId).toBe(callControlId);
  });

  it("without ELEVENLABS_SIP_URI an incoming call is not authorized: nothing is answered or transferred", async () => {
    env.VOICE_ENGINE = "elevenlabs";
    env.ELEVENLABS_SIP_URI = undefined;
    const caller = newPhone();
    env.TELNYX_INBOUND_WHITELIST = caller;
    try {
      await onInitiated({ call_control_id: `v3:${randomUUID()}`, direction: "incoming", connection_id: env.TELNYX_VOICE_APP_ID, from: caller, to: env.TELNYX_INBOUND_NUMBER });
    } finally {
      env.TELNYX_INBOUND_WHITELIST = originalEnv.TELNYX_INBOUND_WHITELIST;
    }
    expect(sent.answers).toHaveLength(0);
    expect(sent.transfers).toHaveLength(0);
  });

  describe("leg B of the transfer", () => {
    const telnyxPost = (event_type: string, payload: Record<string, unknown>) => {
      const raw = JSON.stringify({ data: { id: randomUUID(), event_type, payload } });
      const ts = String(Math.floor(Date.now() / 1000));
      const signature = sign(null, Buffer.concat([Buffer.from(`${ts}|`), Buffer.from(raw)]), privateKey).toString("base64");
      return request(app).post("/webhooks/telnyx/voice/inbound").set("Content-Type", "application/json").set("telnyx-timestamp", ts).set("telnyx-signature-ed25519", signature).send(raw);
    };

    it("the router does not run onInitiated / onAnswered / onHangup for events of leg B", async () => {
      const legA = await callOf();
      const legB = `v3:${randomUUID()}`;
      const client_state = encodeClientState({ bridgeOf: legA.callControlId });
      const phone = newPhone();
      env.TELNYX_INBOUND_WHITELIST = phone;
      try {
        // onInitiated avrebbe creato il contesto (e risposto) per questa gamba; onAnswered/onHangup lo avrebbero scritto
        expect((await telnyxPost("call.initiated", { call_control_id: legB, direction: "incoming", connection_id: env.TELNYX_VOICE_APP_ID, from: phone, to: env.TELNYX_INBOUND_NUMBER, client_state })).status).toBe(200);
        await new Promise((r) => setTimeout(r, 300));
        expect(await getVoiceContext(legB)).toBeNull();
        expect(sent.answers).toHaveLength(0);
        // il ponte non e' una chiamata nostra: nessun hangup della gamba A, nessuna linea liberata
        expect(sent.hangups).not.toContain(legA.callControlId);
        expect(await getVoiceContext(legA.callControlId)).toMatchObject({ peerPhone: legA.phone });
      } finally {
        env.TELNYX_INBOUND_WHITELIST = originalEnv.TELNYX_INBOUND_WHITELIST;
      }
    });

    it("records its connected seconds as sip_leg_seconds in the call's operation, apart from call_seconds", async () => {
      const legA = await callOf();
      await ensureVoiceSession({ callControlId: legA.callControlId, direction: "inbound" });
      const legB = `v3:${randomUUID()}`;
      await onBridgeLegEvent("call.answered", { call_control_id: legB }, legA.callControlId);
      await setVoiceContext(legB, { answeredAt: new Date(Date.now() - 42_000).toISOString() });
      await onBridgeLegEvent("call.hangup", { call_control_id: legB, end_time: new Date().toISOString() }, legA.callControlId);
      const [ev] = await db.select().from(schema.usageEvents).where(eq(schema.usageEvents.providerRef, legB));
      expect(ev).toMatchObject({ provider: "telnyx_voice", metric: "sip_leg_seconds", model: "sip_bridge", unit: "second", costMicros: 0, providerSessionRef: null });
      expect(ev!.quantity).toBeGreaterThanOrEqual(41);
      expect(ev!.quantity).toBeLessThanOrEqual(44);
      const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, legA.callControlId));
      expect(ev!.sessionId).toBe(session!.id);
      // a ogni chiusura della B la A si chiude, ma una conversazione normale non e' una partenza fallita
      expect(sent.hangups).toContain(legA.callControlId);
      expect((await getVoiceContext(legA.callControlId))?.startFailed).toBeUndefined();
    });

    it("a leg B closed after a successful /init hangs up leg A without marking a failed start", async () => {
      const legA = await callOf();
      await ensureVoiceSession({ callControlId: legA.callControlId, direction: "inbound" });
      await setVoiceContext(legA.callControlId, { elevenConversationId: "conv-ok" });
      await onBridgeLegEvent("call.hangup", { call_control_id: `v3:${randomUUID()}` }, legA.callControlId);
      expect(sent.hangups).toContain(legA.callControlId);
      expect((await getVoiceContext(legA.callControlId))?.startFailed).toBeUndefined();
      const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, legA.callControlId));
      expect(session!.blockReason).toBeNull();
      expect(session!.messagesIn).toBeNull();
    });

    it("an incoming call whose transfer fails twice is hung up and marked blocked, with no outcome", async () => {
      env.VOICE_ENGINE = "elevenlabs";
      const caller = newPhone();
      const callControlId = `v3:${randomUUID()}`;
      await ensureVoiceSession({ callControlId, direction: "inbound" });
      await setVoiceContext(callControlId, { direction: "incoming", peerPhone: caller, assistantVariables: { call_token: "tok-in" } });
      transferFailures.push(new ProviderError("Telnyx 503", "telnyx", true, "99"), new ProviderError("Telnyx 503", "telnyx", true, "99"));
      await onAnswered({ call_control_id: callControlId });
      expect(sent.hangups).toContain(callControlId);
      const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, callControlId));
      expect(session).toMatchObject({ blockReason: "voice_start_failed" });
    });

    it("a leg B that never answered (and no /init) hangs up leg A and marks the call as failed to start", async () => {
      const legA = await callOf();
      await ensureVoiceSession({ callControlId: legA.callControlId, direction: "inbound" });
      const legB = `v3:${randomUUID()}`;
      await onBridgeLegEvent("call.hangup", { call_control_id: legB, hangup_cause: "call_rejected" }, legA.callControlId);
      expect(sent.hangups).toContain(legA.callControlId);
      expect((await getVoiceContext(legA.callControlId))?.startFailed).toBe(true);
      const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, legA.callControlId));
      expect(session).toMatchObject({ blockReason: "voice_start_failed", messagesIn: 0, messagesOut: 0 });
    });
  });
});
