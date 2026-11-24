/**
 * Nome e cognome (il saluto usa il nome, il nome completo identifica) e scheda «Completa il tuo accesso» in chat:
 * esce con la prima risposta di un giocatore non verificato, una volta sola per chat, marcata (anche quella salvata prima del marcatore).
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatWidget } from "@cecampo/shared";
import { firstNameOf } from "@cecampo/shared";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema } from "./helpers";
import { chatHistory, handleTurn } from "../../src/agent";
import { buildInstructions } from "../../src/agent/prompt";
import { addMessage, loadConversation } from "../../src/agent/state";
import { makeTurn } from "../../src/agent/turn";
import { copy } from "../../src/agent/copy";
import { setDomainConfig } from "../../src/domain/config";
import { setOpenAIClient } from "../../src/metering/providers/openai";

function fakeOpenAI(reply = "Ciao!") {
  let n = 0;
  setOpenAIClient({
    conversations: {
      create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }),
      items: { create: async () => ({ data: [], first_id: `item_${++n}` }) },
    },
    responses: {
      create: async () => ({
        id: `resp_fake_${Math.random().toString(36).slice(2, 10)}`,
        output: [],
        output_text: reply,
        usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
      }),
    },
  } as never);
}

/** Come fakeOpenAI, ma il modello chiama gli strumenti indicati alla prima richiesta (poi risponde col testo). */
function fakeOpenAIWithCalls(calls: Array<{ name: string; args?: unknown }>, reply = "Prima completa le verifiche.") {
  let n = 0;
  let round = 0;
  setOpenAIClient({
    conversations: { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }), items: { create: async () => ({ data: [], first_id: `item_${++n}` }) } },
    responses: {
      create: async () => {
        const first = round++ === 0;
        return {
          id: `resp_fake_${Math.random().toString(36).slice(2, 10)}`,
          output: first ? calls.map((c, i) => ({ type: "function_call", call_id: `call_${i}`, name: c.name, arguments: JSON.stringify(c.args ?? {}) })) : [],
          output_text: first && calls.length ? "" : reply,
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
}

describe("firstNameOf", () => {
  it("usa firstName, altrimenti la prima parola del nome completo", () => {
    expect(firstNameOf({ firstName: "Luca", name: "Luca Rossi" })).toBe("Luca");
    expect(firstNameOf({ firstName: " Anna Maria ", name: "Anna Maria Bianchi" })).toBe("Anna Maria");
    expect(firstNameOf({ firstName: null, name: "  Marco Verdi " })).toBe("Marco");
    expect(firstNameOf({ name: "Giulia" })).toBe("Giulia");
    expect(firstNameOf({ firstName: "", name: "" })).toBe("");
  });
});

describe.skipIf(!hasDb)("agente: nome del giocatore e scheda di accesso", () => {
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

  const named = async (verified: boolean) => {
    const p = await w.player({ verified });
    await db.update(schema.users).set({ firstName: "Luca", lastName: "Rossi", name: "Luca Rossi" }).where(eq(schema.users.id, p.id));
    return p;
  };
  const isAccess = (x: ChatWidget) => (x.type === "result_card" && x.refs?.access === true) || (x.type === "actions" && x.access === true);

  it("il contesto dice «Utente» col nome e «Nome completo» col nome intero", async () => {
    const p = await named(true);
    const au = { id: p.id, role: "player" as const, name: "Luca Rossi", structureIds: [] };
    const conv = await loadConversation("pwa", p.id, au);
    const text = await buildInstructions(makeTurn({ user: au, channel: "pwa", conv }));
    expect(text).toContain("Utente: Luca. Nome completo: Luca Rossi.");
    expect(text).toContain("Rivolgiti al giocatore col nome di battesimo");
    expect(text).not.toContain("ambiente qualsiasi");
  });

  it("il nome di battesimo può essere diverso dalla prima parola del nome completo", async () => {
    const p = await w.player({ verified: true });
    await db.update(schema.users).set({ firstName: "Maria Luisa", lastName: "Bianchi", name: "Maria Luisa Bianchi" }).where(eq(schema.users.id, p.id));
    const au = { id: p.id, role: "player" as const, name: "Maria Luisa Bianchi", structureIds: [] };
    const conv = await loadConversation("pwa", p.id, au);
    const text = await buildInstructions(makeTurn({ user: au, channel: "pwa", conv }));
    expect(text).toContain("Utente: Maria Luisa. Nome completo: Maria Luisa Bianchi.");
  });

  it("non verificato: la prima risposta porta la scheda marcata, la seconda no", async () => {
    const p = await named(false);
    fakeOpenAI("Prima completa le verifiche.");
    const first = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "vorrei prenotare un campo" } });
    expect(first.messages.flatMap((m) => m.widgets).filter(isAccess)).toHaveLength(2);
    const second = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "ancora" } });
    expect(second.messages.flatMap((m) => m.widgets).some(isAccess)).toBe(false);
  });

  it("canale di testo: la scheda diventa testo con il collegamento alle verifiche", async () => {
    const p = await named(false);
    const chat = String(Math.floor(1e9 + Math.random() * 8e9));
    await db.insert(schema.channelLinks).values({ userId: p.id, provider: "telegram", externalUserId: chat, chatId: chat, isPrimary: true });
    fakeOpenAI("Prima completa le verifiche.");
    const r = await handleTurn({ userId: p.id, role: "player", channel: "telegram", externalKey: chat, input: { text: "prenota" } });
    expect(r.plainText).toContain("Completa il tuo accesso");
    expect(r.plainText).toMatch(/Completa le verifiche: https?:\/\/\S+\/account\/verifiche/);
  });

  it("un comando che ha già emesso la scheda nello stesso turno non la duplica", async () => {
    const p = await named(false);
    fakeOpenAIWithCalls([{ name: "show_access_card" }]);
    const r = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "prenota" } });
    expect(r.messages.flatMap((m) => m.widgets).filter(isAccess)).toHaveLength(2);
  });

  it("show_access_card: la scheda torna in un turno successivo, e sui canali di testo col collegamento", async () => {
    const p = await named(false);
    fakeOpenAI("Prima completa le verifiche.");
    await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "ciao" } });
    fakeOpenAIWithCalls([{ name: "show_access_card" }]);
    const again = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "vorrei prenotare" } });
    expect(again.messages.flatMap((m) => m.widgets).filter(isAccess)).toHaveLength(2);

    const chat = String(Math.floor(1e9 + Math.random() * 8e9));
    await db.insert(schema.channelLinks).values({ userId: p.id, provider: "telegram", externalUserId: chat, chatId: chat, isPrimary: true });
    fakeOpenAI("Ok.");
    await handleTurn({ userId: p.id, role: "player", channel: "telegram", externalKey: chat, input: { text: "ciao" } });
    fakeOpenAIWithCalls([{ name: "show_access_card" }]);
    const tg = await handleTurn({ userId: p.id, role: "player", channel: "telegram", externalKey: chat, input: { text: "prenota" } });
    expect(tg.plainText).toMatch(/Completa le verifiche: https?:\/\/\S+\/account\/verifiche/);
  });

  it("show_access_card su un giocatore verificato non mostra nulla", async () => {
    const p = await named(true);
    fakeOpenAIWithCalls([{ name: "show_access_card" }], "Ciao!");
    const r = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "prenota" } });
    expect(r.messages.flatMap((m) => m.widgets).some(isAccess)).toBe(false);
  });

  it("turno del gestore: nessuna scheda", async () => {
    const s = await w.structure();
    fakeOpenAI("Ok.");
    const r = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: s.gestoreId, input: { text: "ciao" } });
    expect(r.messages.flatMap((m) => m.widgets).some(isAccess)).toBe(false);
  });

  it("turno silenziato dal tetto: nessun messaggio e la scheda non si considera mostrata", async () => {
    const p = await named(false);
    fakeOpenAI("Prima completa le verifiche.");
    setDomainConfig({ agentTurnsPerHour: 1 });
    await db.insert(schema.agentModelTurns).values({ userId: p.id, createdAt: new Date(Date.now() - 60_000) });
    await db.insert(schema.eventsAudit).values({ type: "agent.turn.rate_limited", actorUserId: p.id, payload: {} } as never);
    const silent = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "prenota" } });
    expect(silent.messages.map((m) => m.role)).toEqual(["user"]);
    expect((await loadConversation("pwa", p.id, { id: p.id, role: "player" })).scope.accessShown).toBeUndefined();
    resetConfig();
    const next = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "ancora" } });
    expect(next.messages.flatMap((m) => m.widgets).filter(isAccess)).toHaveLength(2);
  });

  it("verificato: nessuna scheda", async () => {
    const p = await named(true);
    fakeOpenAI("Ciao Luca!");
    const r = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { text: "ciao" } });
    expect(r.messages.flatMap((m) => m.widgets).some(isAccess)).toBe(false);
  });

  it("chatHistory marca la scheda salvata prima del marcatore", async () => {
    const p = await named(false);
    const conv = await loadConversation("pwa", p.id, { id: p.id, role: "player" });
    const c = copy();
    const legacy: ChatWidget[] = [
      { type: "result_card", state: "pending", title: c.title.completeAccess, subtitle: "Da verificare: email" },
      { type: "actions", actions: [{ id: "00000000-0000-4000-8000-0000000000c1", label: c.label.completeAccess, variant: "primary", action: { type: "navigate", target: "/account/verifiche" } }] },
    ];
    await addMessage(conv.id, "assistant", "vecchio", legacy);
    await addMessage(conv.id, "assistant", "altro", [{ type: "result_card", state: "pending", title: "Altro", subtitle: "x" }]);
    const h = await chatHistory({ id: p.id, role: "player" }, {});
    const [m1, m2] = h.messages;
    expect(m1!.widgets.filter(isAccess)).toHaveLength(2);
    expect(m2!.widgets.some(isAccess)).toBe(false);
  });
});
