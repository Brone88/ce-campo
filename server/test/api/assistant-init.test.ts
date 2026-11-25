import { randomInt, randomUUID } from "node:crypto";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { getCallToken, getVoiceContext } from "../../src/channels/voice-context";
import { app, closeDb, db, World } from "./helpers";

vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

const SPIKE = "assistant-spike-test";
const SECRET = `test-secret-${randomUUID()}`;
const world = new World();
const phone = () => `+39333${randomInt(1000000, 9999999)}`;
let prevSecret: string;
let prevSpike: string;

beforeAll(() => {
  prevSecret = env.TELNYX_TOOLS_SECRET as string;
  prevSpike = env.TELNYX_SPIKE_ASSISTANT_ID as string;
  env.TELNYX_TOOLS_SECRET = SECRET;
  env.TELNYX_SPIKE_ASSISTANT_ID = SPIKE;
});
afterAll(async () => {
  env.TELNYX_TOOLS_SECRET = prevSecret;
  env.TELNYX_SPIKE_ASSISTANT_ID = prevSpike;
  await world.cleanup();
  await closeDb();
});
afterEach(() => vi.restoreAllMocks());

const init = (payload: Record<string, unknown>) =>
  request(app)
    .post("/webhooks/telnyx/assistant/init")
    .set("Content-Type", "application/json")
    .send(JSON.stringify({ data: { event_type: "assistant.initialization", payload } }));

const chatPayload = (to: string, assistant = SPIKE) => ({ assistant_id: assistant, telnyx_conversation_channel: "whatsapp_chat", telnyx_end_user_target: to, telnyx_agent_target: "+390000000000" });

async function linkedGestore() {
  const s = await world.structure();
  const f = await world.field(s.id, { name: "Campo A" });
  const to = phone();
  await db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "whatsapp", externalUserId: to, chatId: to, isPrimary: true });
  return { s, f, to };
}

describe("/init: assistente WhatsApp di prova (spike #93)", () => {
  it("gestore collegato: variabili della struttura, call_mode chat, token e memoria", async () => {
    const { s, to } = await linkedGestore();
    const r = await init(chatPayload(to));
    expect(r.status).toBe(200);
    const v = r.body.dynamic_variables;
    expect(v.call_mode).toBe("chat");
    expect(v.fields_list).toBe("Campo A");
    expect(v.structure_name).toBe(s.name);
    expect(v.today).toBeTruthy();
    expect(v.call_token).toMatch(/^[0-9a-f]{64}$/);
    expect(r.body.memory).toEqual({ conversation_query: `metadata->telnyx_end_user_target=eq.${to}&limit=5&order=last_message_at.desc` });
    const tok = await getCallToken(v.call_token);
    expect(tok?.callControlId.startsWith(`wa:${SPIKE}:${to}:`)).toBe(true);
    expect((await getVoiceContext(tok!.callControlId))?.structureIds).toEqual([s.id]);
  });

  it("gestore riconosciuto dal telefono verificato anche senza link WhatsApp", async () => {
    const s = await world.structure();
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, s.gestoreId));
    const r = await init(chatPayload(u!.phoneE164!));
    expect(r.status).toBe(200);
    expect(r.body.dynamic_variables.call_mode).toBe("chat");
    expect(r.body.dynamic_variables.structure_name).toBe(s.name);
  });

  it("numero sconosciuto: chat_unknown, nessun token", async () => {
    const r = await init(chatPayload(phone()));
    expect(r.status).toBe(200);
    expect(r.body.dynamic_variables.call_mode).toBe("chat_unknown");
    expect(r.body.dynamic_variables.call_token).toBeUndefined();
    expect(r.body.dynamic_variables.fields_list).toBe("");
    expect(r.body.memory.conversation_query).toContain("telnyx_end_user_target=eq.");
  });

  it("un giocatore collegato non e' un gestore: chat_unknown", async () => {
    const p = await world.player({ order: [(await world.field((await world.structure()).id)).id] });
    const to = phone();
    await db.insert(schema.channelLinks).values({ userId: p.id, provider: "whatsapp", externalUserId: to, chatId: to, isPrimary: true });
    const r = await init(chatPayload(to));
    expect(r.body.dynamic_variables.call_mode).toBe("chat_unknown");
    expect(r.body.dynamic_variables.call_token).toBeUndefined();
  });

  it("un giocatore collegato il cui numero e' anche il contatto di una struttura resta chat_unknown (niente ripiego sul telefono)", async () => {
    const s = await world.structure();
    const p = await world.player({ order: [(await world.field(s.id)).id] });
    const to = phone();
    await db.update(schema.structures).set({ contactPhoneE164: to }).where(eq(schema.structures.id, s.id));
    await db.insert(schema.channelLinks).values({ userId: p.id, provider: "whatsapp", externalUserId: to, chatId: to, isPrimary: true });
    const r = await init(chatPayload(to));
    expect(r.body.dynamic_variables.call_mode).toBe("chat_unknown");
    expect(r.body.dynamic_variables.call_token).toBeUndefined();
  });

  it("ogni inizializzazione ha la sua chiave: due conversazioni non condividono contesto", async () => {
    const { to } = await linkedGestore();
    const a = (await init(chatPayload(to))).body.dynamic_variables.call_token;
    const b = (await init(chatPayload(to))).body.dynamic_variables.call_token;
    expect((await getCallToken(a))?.callControlId).not.toBe((await getCallToken(b))?.callControlId);
  });

  it("altro assistente su whatsapp_chat, o spike spento: 403 come prima", async () => {
    const { to } = await linkedGestore();
    expect((await init(chatPayload(to, "assistant-altro"))).status).toBe(403);
    expect((await init(chatPayload(to, env.TELNYX_ASSISTANT_ID!))).status).toBe(403);
    env.TELNYX_SPIKE_ASSISTANT_ID = "";
    try {
      expect((await init(chatPayload(to))).status).toBe(403);
    } finally {
      env.TELNYX_SPIKE_ASSISTANT_ID = SPIKE;
    }
  });

  it("phone_call: invariato (403 senza call_control_id, variabili con call_control_id)", async () => {
    const base = { assistant_id: env.TELNYX_ASSISTANT_ID, telnyx_conversation_channel: "phone_call" };
    expect((await init(base)).status).toBe(403);
    const r = await init({ ...base, call_control_id: `cc-${randomUUID()}` });
    expect(r.status).toBe(200);
    expect(r.body.dynamic_variables.call_mode).toBe("inbound");
    expect(r.body.memory).toBeUndefined();
    // il canale chat con l'assistente di produzione resta rifiutato anche se presente call_control_id
    expect((await init({ ...base, telnyx_conversation_channel: "whatsapp_chat", call_control_id: "x" })).status).toBe(403);
  });

  it("log: una riga per richiesta con le sole chiavi del payload e le ultime 4 cifre", async () => {
    const { to } = await linkedGestore();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await init(chatPayload(to));
    const line = log.mock.calls.find((c) => c[0] === "[assistant] init request")![1];
    expect(line).toMatchObject({ channel: "whatsapp_chat", assistantId: SPIKE, hasCallControlId: false, endUserLast4: to.slice(-4), status: 200 });
    expect(line.keys).toEqual(expect.arrayContaining(["assistant_id", "telnyx_end_user_target"]));
    expect(JSON.stringify(line)).not.toContain(to);
  });

  it("tool con il token della chat: record-external-event registra per la struttura giusta", async () => {
    const { f, to } = await linkedGestore();
    const token = (await init(chatPayload(to))).body.dynamic_variables.call_token as string;
    const call = (path: string, body: unknown) =>
      request(app).post(`/webhooks/telnyx/assistant/tools/${path}`).set("Content-Type", "application/json").set("Authorization", `Bearer ${SECRET}`).set("x-call-token", token).send(JSON.stringify(body));
    const r = await call("record-external-event", { field_name: "campo a", date: "2037-07-15", from: "19:00", to: "20:30" });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id));
    expect(evs).toHaveLength(1);
    expect(await call("record-external-event", { field_name: "campo a", date: "2037-07-15", from: "19:00", to: "20:30" })).toMatchObject({ body: { duplicate: true } });
    // tool di chiamata: rifiutati con un errore chiaro, nulla di scritto
    expect((await call("report-conflict", { reason: "closure" })).status).toBe(409);
    expect((await call("answer-move-request", { answer: "accept" })).status).toBe(409);
    expect((await call("record-structure-response", { availability: "available" })).status).toBe(409);
  });
});
