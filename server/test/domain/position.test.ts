import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema } from "./helpers";
import { handleTurn, resetChat } from "../../src/agent";
import { agentInboundText } from "../../src/agent/channels";
import { setPlayerHome } from "../../src/domain/prefs";
import { resetConversation } from "../../src/agent/state";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { failNext, sent } from "../fakes/providers";

type Step = (params: { input: unknown }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** Client OpenAI finto al confine del provider: ogni giro consuma un passo dello script. */
function fakeOpenAI(script: Step[]) {
  const outputs: unknown[] = [];
  let n = 0;
  setOpenAIClient({
    conversations: { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }) },
    responses: {
      create: async (params: Record<string, unknown>) => {
        const step = script.shift();
        if (!step) throw new Error("fake model: script exhausted");
        outputs.push(params.input);
        const r = step(params as never);
        return {
          id: `resp_fake_${Date.now()}_${++n}_${Math.random().toString(36).slice(2, 6)}`,
          output: (r.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
          output_text: r.text ?? "",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
  return { outputs, remaining: () => script.length };
}

describe.skipIf(!hasDb)("posizione del giocatore e nuova sessione", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    setOpenAIClient(null);
    await w.cleanup();
    await closeDb();
  });

  const say = (userId: string, text: string, channel: "pwa" | "telegram" | "whatsapp" = "pwa", key = userId) =>
    handleTurn({ userId, role: "player", channel, externalKey: key, input: { text } });
  const homeOf = async (userId: string) => (await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, userId)))[0];

  it("setPlayerHome: crea la riga per chi non ha prefs, poi aggiorna solo home*", async () => {
    const p = await w.player();
    await db.delete(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect(await homeOf(p.id)).toBeUndefined();
    await setPlayerHome(p.id, { lat: 45.07, lng: 7.68, label: "Torino" });
    expect(await homeOf(p.id)).toMatchObject({ homeLat: 45.07, homeLng: 7.68, homeLabel: "Torino", radiusKm: 10, automaticBookingDefault: false });

    await db.update(schema.playerPrefs).set({ radiusKm: 17, automaticBookingDefault: true }).where(eq(schema.playerPrefs.userId, p.id));
    await setPlayerHome(p.id, { lat: 40.84, lng: 14.25, label: "Napoli" });
    expect(await homeOf(p.id)).toMatchObject({ homeLat: 40.84, homeLabel: "Napoli", radiusKm: 17, automaticBookingDefault: true });
    await setPlayerHome(p.id, null);
    expect(await homeOf(p.id)).toMatchObject({ homeLat: null, homeLng: null, homeLabel: null, radiusKm: 17 });
  });

  it("set_home_location: 0 risultati non salva", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "set_home_location", args: { address: "zzz inesistente" } }] }),
      () => ({ text: "Non lo trovo." }),
    ]);
    const before = (await homeOf(p.id))!.homeLabel;
    await say(p.id, "abito in zzz inesistente");
    expect(JSON.stringify(fake.outputs[1])).toContain("found");
    expect(JSON.stringify(fake.outputs[1])).toContain('\\"found\\":0');
    expect((await homeOf(p.id))!.homeLabel).toBe(before);
  });

  it("set_home_location: 1 risultato salva subito", async () => {
    const p = await w.player();
    fakeOpenAI([() => ({ calls: [{ name: "set_home_location", args: { address: "Via del Corso, Roma" } }] }), () => ({ text: "Fatto." })]);
    await say(p.id, "abito in Via del Corso, Roma");
    expect(await homeOf(p.id)).toMatchObject({ homeLabel: "Via del Corso, 00186, Roma, Lazio, Italia", homeLat: 41.9028, homeLng: 12.4796 });
  });

  it("set_home_location: piu risultati -> widget con max 3 candidati; la seconda chiamata con l'etichetta salva senza geocodificare", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "set_home_location", args: { address: "Via Roma" } }] }),
      () => ({ text: "Quale intendi?" }),
      () => ({ calls: [{ name: "set_home_location", args: { address: "Via Roma, 80132, Napoli, Campania, Italia" } }] }),
      () => ({ text: "Salvato." }),
    ]);
    const before = (await homeOf(p.id))!.homeLabel;
    const r1 = await say(p.id, "Via Roma");
    const widget = r1.messages.find((m) => m.role === "assistant")!.widgets[0]!;
    expect(widget.type).toBe("actions");
    const actions = widget.type === "actions" ? widget.actions : [];
    expect(actions.map((a) => a.label)).toEqual([
      "Via Roma, 10121, Torino, Piemonte, Italia",
      "Via Roma, 80132, Napoli, Campania, Italia",
      "Via Roma, 50123, Firenze, Toscana, Italia",
    ]);
    expect(actions[1]!.action).toEqual({ type: "text", text: "Via Roma, 80132, Napoli, Campania, Italia" });
    expect((await homeOf(p.id))!.homeLabel).toBe(before);

    const geocodesBefore = sent.geocodes.length;
    await say(p.id, actions[1]!.label);
    expect(sent.geocodes.length).toBe(geocodesBefore); // nessun nuovo geocoding
    expect(await homeOf(p.id)).toMatchObject({ homeLabel: "Via Roma, 80132, Napoli, Campania, Italia", homeLat: 40.8387 });
    expect(fake.remaining()).toBe(0);
  });

  it("resetConversation: cancella messaggi e scope di UNA chat (la riga resta, la memoria del Joker no)", async () => {
    const p = await w.player();
    fakeOpenAI([() => ({ text: "Ciao!" })]);
    const r = await say(p.id, "ciao");
    const convId = r.conversationId;
    const read = async () => (await db.select().from(schema.conversations).where(eq(schema.conversations.id, convId)))[0]!;
    const memory = async () => (await db.select().from(schema.agentMemories).where(eq(schema.agentMemories.userId, p.id)))[0];
    expect((await memory())!.openaiConversationId).toBeTruthy();
    expect(await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId))).toHaveLength(2);
    await resetConversation(convId);
    expect(await read()).toMatchObject({ scope: null });
    expect((await memory())!.openaiConversationId).toBeTruthy();
    expect(await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId))).toHaveLength(0);
  });

  it("/nuova su un canale testuale: nessun modello, cronologia ridotta al solo messaggio di conferma", async () => {
    const p = await w.player();
    const key = `tg-${p.id}`;
    fakeOpenAI([() => ({ text: "Ciao!" })]);
    const first = await say(p.id, "ciao", "telegram", key);
    const fake = fakeOpenAI([]);
    const reply = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: key, text: "/nuova" });
    expect(reply).toEqual({ text: "Ok, ripartiamo da zero: ho dimenticato quello che ci siamo detti, anche sugli altri canali. Le prenotazioni e le richieste in corso restano. Cosa vuoi prenotare?" });
    expect(fake.remaining()).toBe(0);
    const msgs = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, first.conversationId));
    expect(msgs.map((m) => [m.role, m.text])).toEqual([["assistant", "Ok, ripartiamo da zero: ho dimenticato quello che ci siamo detti, anche sugli altri canali. Le prenotazioni e le richieste in corso restano. Cosa vuoi prenotare?"]]);
  });

  it("resetChat senza conferma lascia la cronologia vuota", async () => {
    const p = await w.player();
    fakeOpenAI([() => ({ text: "Ciao!" })]);
    const r = await say(p.id, "ciao");
    await resetChat({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id });
    expect(await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, r.conversationId))).toHaveLength(0);
  });

  it("set_home_location: errore del geocoder -> nessun salvataggio, esito al modello", async () => {
    const p = await w.player();
    const fake = fakeOpenAI([
      () => ({ calls: [{ name: "set_home_location", args: { address: "Via del Corso, Roma" } }] }),
      () => ({ text: "Riprova piu tardi." }),
    ]);
    const before = (await homeOf(p.id))!.homeLabel;
    failNext.geocode = new Error("down");
    await say(p.id, "abito in Via del Corso, Roma");
    expect(JSON.stringify(fake.outputs[1])).toContain("geocoder_unavailable");
    expect((await homeOf(p.id))!.homeLabel).toBe(before);
  });

  it("/nuova nella PWA: cronologia vuota, nessun messaggio di conferma, conversazione OpenAI cancellata", async () => {
    const p = await w.player();
    fakeOpenAI([() => ({ text: "Ciao!" })]);
    const first = await say(p.id, "ciao");
    const r = await say(p.id, "/nuova");
    expect(r.messages).toEqual([]);
    expect(await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, first.conversationId))).toHaveLength(0);
    expect(sent.deletedConversations).toHaveLength(1);
  });

  it("/nuova: il gestore riceve una conferma neutra", async () => {
    const s = await w.structure();
    const r = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "telegram", externalKey: "g-nuova", input: { text: "/nuova" } });
    expect(r.plainText).toBe("Ok, ripartiamo da zero: ho dimenticato quello che ci siamo detti, anche sugli altri canali. Le prenotazioni e le richieste in corso restano.");
  });
});
