import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { schema } from "../../src/db/client";
import { as, closeDb, db, World } from "./helpers";
import { migrateOnce } from "../domain/helpers";

const world = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  setOpenAIClient(null);
  await world.cleanup();
  await closeDb();
});

describe("/api/me/home", () => {
  it("home con radiusKm salva posizione e raggio insieme; 49 -> 400; senza radiusKm il raggio non cambia", async () => {
    const p = await world.player({ radiusKm: 12 });
    const both = await as(p.id).put("/api/me/home").send({ home: { lat: 41.88, lng: 12.45, label: "Roma, Monteverde" }, radiusKm: 30 });
    expect(both.status).toBe(200);
    expect(both.body).toMatchObject({ home: { lat: 41.88, lng: 12.45, label: "Roma, Monteverde" }, radiusKm: 30 });
    expect((await as(p.id).put("/api/me/home").send({ home: null, radiusKm: 49 })).status).toBe(400);
    expect((await as(p.id).put("/api/me/home").send({ home: null, radiusKm: 0 })).body).toMatchObject({ home: null, radiusKm: 0 });
    const kept = await as(p.id).put("/api/me/home").send({ home: { lat: 45, lng: 7, label: "Torino" } });
    expect(kept.body).toMatchObject({ radiusKm: 0 });
  });

  it("PUT /prefs senza home non tocca la posizione; con home null la rimuove", async () => {
    const p = await world.player();
    await as(p.id).put("/api/me/home").send({ home: { lat: 45, lng: 7, label: "Torino" } });
    const cur = (await as(p.id).get("/api/me/prefs")).body;
    const { home: _h, ...noHome } = cur;
    const kept = await as(p.id).put("/api/me/prefs").send({ ...noHome, radiusKm: 20 });
    expect(kept.body).toMatchObject({ radiusKm: 20, home: { lat: 45, lng: 7, label: "Torino" } });
    const cleared = await as(p.id).put("/api/me/prefs").send({ ...noHome, home: null });
    expect(cleared.body.home).toBeNull();
  });

  it("home: imposta e rimuove la posizione senza toccare le altre prefs", async () => {
    const p = await world.player({ radiusKm: 12 });
    const set = await as(p.id).put("/api/me/home").send({ home: { lat: 45.07, lng: 7.68, label: "Via Roma, Torino" } });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ home: { lat: 45.07, lng: 7.68, label: "Via Roma, Torino" }, radiusKm: 12 });
    const cleared = await as(p.id).put("/api/me/home").send({ home: null });
    expect(cleared.body).toMatchObject({ home: null, radiusKm: 12 });
    expect((await as(p.id).put("/api/me/home").send({ home: { lat: 999, lng: 0, label: "x" } })).status).toBe(400);
  });
});

describe("POST /api/chat/reset", () => {
  it("svuota la cronologia", async () => {
    const p = await world.player();
    setOpenAIClient({
      conversations: { create: async () => ({ id: "conv_fake_reset" }) },
      responses: {
        create: async () => ({
          id: `resp_${Date.now()}`,
          output: [],
          output_text: "Ciao!",
          usage: { input_tokens: 1, output_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        }),
      },
    } as never);
    expect((await as(p.id).post("/api/chat/messages").send({ text: "ciao" })).status).toBe(200);
    expect((await as(p.id).get("/api/chat/history")).body.messages).toHaveLength(2);
    expect((await as(p.id).post("/api/chat/reset")).status).toBe(204);
    expect((await as(p.id).get("/api/chat/history")).body.messages).toEqual([]);
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, p.id));
    expect(conv).toMatchObject({ scope: null });
    // la memoria del Joker si azzera per tutti i canali
    const [memory] = await db.select().from(schema.agentMemories).where(eq(schema.agentMemories.userId, p.id));
    expect(memory).toMatchObject({ openaiConversationId: null });
  });
});
