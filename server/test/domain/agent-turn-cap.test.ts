import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema } from "./helpers";
import { handleTurn } from "../../src/agent";
import { reserveModelTurn } from "../../src/agent/orchestrator";
import { agentInboundText } from "../../src/agent/channels";
import { planCopy } from "../../src/agent/copy";
import { env } from "../../src/config/env";
import { setDomainConfig } from "../../src/domain/config";
import { createSearch, getActiveSearch } from "../../src/domain";
import { setOpenAIClient } from "../../src/metering/providers/openai";

const BLOCKED = "Hai mandato tanti messaggi in poco tempo. Riprova tra un po'!";

/** Client OpenAI finto al confine del provider: conta le chiamate al modello. */
type Step = { text?: string; calls?: Array<{ name: string; args: unknown }> };
function fakeOpenAI(script: Step[] = []) {
  const state = { calls: 0 };
  setOpenAIClient({
    conversations: { create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }) },
    responses: {
      create: async () => {
        state.calls++;
        const step = script.shift() ?? { text: "ok" };
        return {
          id: `resp_fake_${Math.random().toString(36).slice(2, 8)}`,
          output: (step.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${state.calls}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
          output_text: step.text ?? "",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
  return state;
}

describe.skipIf(!hasDb)("per-account model turn cap", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterEach(() => {
    resetConfig();
  });
  afterAll(async () => {
    setOpenAIClient(null);
    await w.cleanup();
    await closeDb();
  });

  const newPlayer = async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    return w.player({ order: [f.id] });
  };
  const say = (userId: string, text: string, channel: "pwa" | "telegram" | "whatsapp" = "pwa", key = userId, role: "player" | "gestore" = "player") =>
    handleTurn({ userId, role, channel, externalKey: key, input: { text } });
  const reply = (r: Awaited<ReturnType<typeof say>>) => r.messages.find((m) => m.role === "assistant")!.text;
  const seed = (userId: string, ageMs: number, n = 1) =>
    db.insert(schema.agentModelTurns).values(Array.from({ length: n }, () => ({ userId, createdAt: new Date(Date.now() - ageMs) })));
  const rows = async (userId: string) => (await db.select().from(schema.agentModelTurns).where(eq(schema.agentModelTurns.userId, userId))).length;

  it("blocks over the hourly cap: no model call, fixed reply, user message stored, audit written", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 2 });
    expect(reply(await say(p.id, "uno"))).toBe("ok");
    expect(reply(await say(p.id, "due"))).toBe("ok");
    const r = await say(p.id, "tre");
    expect(fake.calls).toBe(2);
    expect(reply(r)).toBe(BLOCKED);
    expect(r.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(r.messages[0]!.text).toBe("tre");
    expect(r.messages[1]!.widgets).toEqual([]);
    expect(await rows(p.id)).toBe(2);
    const audit = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.actorUserId, p.id));
    expect(audit.map((a) => a.type)).toEqual(["agent.turn.rate_limited"]);
    expect(audit[0]!.payload).toMatchObject({ window: "hour" });
  });

  it("blocks over the daily cap while the hourly one is free", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerDay: 3 });
    await seed(p.id, 5 * 3600_000, 3); // 5 ore fa: fuori dalla finestra oraria, dentro quella giornaliera
    const r = await say(p.id, "ciao");
    expect(fake.calls).toBe(0);
    expect(reply(r)).toBe(BLOCKED);
    const audit = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.actorUserId, p.id));
    expect(audit[0]!.payload).toMatchObject({ window: "day" });
  });

  it("sums turns of different channels and conversations of the same user, not of other users", async () => {
    const p = await newPlayer();
    const other = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 2 });
    await say(p.id, "uno", "pwa");
    await say(p.id, "due", "telegram", `tg-${p.id}`);
    expect(reply(await say(p.id, "tre", "whatsapp", `wa-${p.id}`))).toBe(BLOCKED);
    expect(reply(await say(other.id, "ciao"))).toBe("ok");
    expect(fake.calls).toBe(3);
  });

  it("does not count or block widget actions and /nuova", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1 });
    await seed(p.id, 60_000);
    const stale = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { actionId: "nope" } });
    expect(reply(stale)).not.toBe(BLOCKED);
    await say(p.id, "/nuova");
    expect(fake.calls).toBe(0);
    expect(await rows(p.id)).toBe(1);
  });

  it("ignores rows outside the windows and prunes the old ones", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1, agentTurnsPerDay: 1 });
    await seed(p.id, 3 * 24 * 3600_000, 5); // oltre 2 giorni: non contano e vengono potate
    expect(reply(await say(p.id, "ciao"))).toBe("ok");
    expect(fake.calls).toBe(1);
    expect(await rows(p.id)).toBe(1);
  });

  const DAY = "2037-06-03";
  const draftAndPreview = (): Step[] => [
    { calls: [{ name: "draft_search", args: { date: DAY, time: "21:00", football_type: 5, near_me: true } }] },
    { calls: [{ name: "preview_search", args: {} }] },
    { text: "Ecco il riepilogo, controlla e autorizza." },
  ];
  const actionLabels = (r: Awaited<ReturnType<typeof say>>) =>
    r.messages.flatMap((m) => m.widgets.flatMap((w) => ("action" in w ? [w.action] : "actions" in w && w.actions ? w.actions : []) as Array<{ id: string; label: string }>));

  it("at cap, a real pending widget action still runs and adds no row", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI(draftAndPreview());
    setDomainConfig({ agentTurnsPerHour: 1 });
    const r1 = await say(p.id, "Mercoledì alle 21, calcetto, vicino a me");
    expect(await rows(p.id)).toBe(1);
    const go = actionLabels(r1).find((a) => a.label === "Avvia ricerca disponibilità")!;
    const calls = fake.calls;
    const r2 = await handleTurn({ userId: p.id, role: "player", channel: "pwa", externalKey: p.id, input: { actionId: go.id } });
    expect(reply(r2)).not.toBe(BLOCKED);
    expect(await getActiveSearch(p.id)).toBeTruthy();
    expect(fake.calls).toBe(calls);
    expect(await rows(p.id)).toBe(1);
  });

  it("at cap, a «sì» to a pending option works in code; after a NOTIFIED block the options are carried and a «sì» goes to the model instead", async () => {
    const p = await newPlayer();
    // a search is already running: a new request offers «Interrompi e prepara nuova richiesta»
    const created = await createSearch(p.id, { startAt: new Date("2037-06-03T19:00:00.000Z"), footballType: 5 });
    expect(created.ok).toBe(true);
    const fake = fakeOpenAI([
      { calls: [{ name: "draft_search", args: { date: DAY, time: "20:00", football_type: 5, near_me: true } }] },
      { calls: [{ name: "preview_search", args: {} }] },
      { text: "Hai già una ricerca attiva." },
    ]);
    setDomainConfig({ agentTurnsPerHour: 1 });
    const key = `tg-${p.id}`;
    const r1 = await say(p.id, "meglio alle 20", "telegram", key);
    expect(r1.plainText).toContain("Fermo la ricerca e ne preparo una nuova? Dimmi sì, oppure no e tengo quella di adesso.");
    expect(r1.plainText).not.toMatch(/^\d+\) /m);
    const calls = fake.calls;
    // al tetto, senza altri messaggi in mezzo, il «sì» esegue in codice e non conta come turno del modello
    const r3 = await say(p.id, "sì", "telegram", key);
    expect(reply(r3)).not.toBe(BLOCKED);
    expect(await getActiveSearch(p.id)).toBeUndefined();
    expect(fake.calls).toBe(calls);
    expect(await rows(p.id)).toBe(1);
  });

  it("a cancel confirmation, then a NOTIFIED block, then «ok»: the options are carried, nothing is cancelled (not even when the window frees)", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI([]);
    setDomainConfig({ agentTurnsPerHour: 1 });
    const key = `tg-${p.id}`;
    await say(p.id, "ciao", "telegram", key); // 1° turno: apre la chat
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    const now = new Date().toISOString();
    await db
      .update(schema.conversations)
      .set({
        scope: {
          agent: {
            proposals: {},
            pending: { cancel: { command: "p_booking_cancel", args: { bookingId: "00000000-0000-4000-8000-000000000001" }, createdAt: now, yes: true, label: "Annulla la prenotazione", group: "g" } },
            notes: [],
            last: { options: [{ n: 1, actionId: "cancel", label: "Annulla la prenotazione", yes: true, command: "p_booking_cancel" }], at: now },
          },
        },
      })
      .where(eq(schema.conversations.id, c!.id));
    const blocked = await say(p.id, "e un'altra cosa", "telegram", key);
    expect(reply(blocked)).toBe(BLOCKED); // blocco notificato
    const sc = async () => (await db.select().from(schema.conversations).where(eq(schema.conversations.id, c!.id)))[0]!.scope as { agent: { pending: Record<string, unknown>; last: { carried?: boolean } } };
    expect((await sc()).agent.last.carried).toBe(true);
    const calls = fake.calls;
    await say(p.id, "ok", "telegram", key); // ancora al tetto: silenzioso, mai eseguito
    expect(fake.calls).toBe(calls);
    expect((await sc()).agent.pending.cancel).toBeTruthy();
    // la finestra si libera: l'«ok» va al modello, non in codice
    setDomainConfig({ agentTurnsPerHour: 100 });
    fake.calls = 0;
    await say(p.id, "ok", "telegram", key);
    expect(fake.calls).toBeGreaterThan(0);
    expect((await sc()).agent.pending.cancel).toBeTruthy();
  });

  it("a numbered text suggestion calls the model: counted, and blocked at cap", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 2 });
    const key = `tg-${p.id}`;
    await say(p.id, "ciao", "telegram", key); // crea la conversazione (1 turno)
    const setSuggestion = async () => {
      const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
      await db
        .update(schema.conversations)
        .set({ scope: { agent: { proposals: {}, pending: {}, notes: [], last: { options: [{ n: 1, actionId: "x", label: "Via Roma", text: "Via Roma" }] } } } })
        .where(eq(schema.conversations.id, c!.id));
    };
    await setSuggestion();
    expect(reply(await say(p.id, "1", "telegram", key))).toBe("ok"); // 2° turno, conta
    expect(await rows(p.id)).toBe(2);
    await setSuggestion();
    expect(reply(await say(p.id, "1", "telegram", key))).toBe(BLOCKED);
    expect(fake.calls).toBe(2);
  });

  it("the cap applies to the gestore too", async () => {
    const s = await w.structure();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1 });
    expect(reply(await say(s.gestoreId, "ciao", "pwa", s.gestoreId, "gestore"))).toBe("ok");
    expect(reply(await say(s.gestoreId, "ancora", "pwa", s.gestoreId, "gestore"))).toBe(BLOCKED);
    expect(fake.calls).toBe(1);
  });

  it("parallel turns on different channels of the same user: exactly one model call at cap 1", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1 });
    const out = await Promise.all([say(p.id, "uno", "telegram", `a-${p.id}`), say(p.id, "due", "whatsapp", `b-${p.id}`)]);
    expect(fake.calls).toBe(1);
    expect(out.map(reply).sort()).toEqual([BLOCKED, "ok"].sort());
    expect(await rows(p.id)).toBe(1);
  });

  describe("daily token cap of the Free plan (Trello #115)", () => {
    const CAP = 1000;
    const useTokens = async (userId: string, quantity: number) => {
      const [op] = await db.insert(schema.operations).values({ type: "conversation_free", userId, channel: "pwa" }).returning();
      await db.insert(schema.usageEvents).values({ operationId: op!.id, provider: "openai", metric: "input_tokens", quantity, unit: "token" });
    };
    const freePlayer = async (plan: "free" | "trial" | "paid" = "free") => {
      const p = await newPlayer();
      await db.update(schema.users).set({ playerPlan: plan }).where(eq(schema.users.id, p.id));
      setDomainConfig({ playerFreeDailyTokens: CAP });
      await useTokens(p.id, CAP);
      return p;
    };

    it("over the cap on every channel: fixed text every time, the model is not called", async () => {
      const p = await freePlayer();
      const fake = fakeOpenAI();
      const text = planCopy().dailyCap;
      for (const [channel, key] of [["pwa", p.id], ["pwa", p.id], ["telegram", `tg-${p.id}`], ["whatsapp", `wa-${p.id}`]] as const) {
        expect(reply(await say(p.id, "ciao", channel, key))).toBe(text);
      }
      expect(fake.calls).toBe(0);
      expect(await rows(p.id)).toBe(0);
    });

    it("the fixed text has no URL: relative in-app link on pwa, URL button on telegram, address line elsewhere", async () => {
      const p = await freePlayer();
      fakeOpenAI();
      const text = planCopy().dailyCap;
      expect(text).not.toMatch(/https?:|\/account\/piano/);
      const pwa = await say(p.id, "ciao", "pwa");
      const msg = pwa.messages.find((m) => m.role === "assistant")!;
      expect(msg.widgets).toEqual([{ type: "actions", actions: [expect.objectContaining({ label: "Vedi i piani", action: { type: "navigate", target: "/account/piano" } })] }]);
      expect(pwa.plainText).toContain("/account/piano");

      const tg = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: `tg-${p.id}`, text: "ciao" });
      expect(tg).toEqual({ text, links: [{ label: "Vedi i piani", url: `${env.WEB_BASE_URL.replace(/\/$/, "")}/account/piano` }] });

      const wa = await agentInboundText({ channel: "whatsapp", user: { id: p.id, role: "player" }, externalKey: `wa-${p.id}`, text: "ciao" });
      expect(wa && "text" in wa ? wa.text : "").toContain(`Vedi i piani: ${env.WEB_BASE_URL.replace(/\/$/, "")}/account/piano`);
    });

    it("under the cap the model runs; paid and trial are never capped", async () => {
      const fake = fakeOpenAI();
      const p = await newPlayer();
      await db.update(schema.users).set({ playerPlan: "free" }).where(eq(schema.users.id, p.id));
      setDomainConfig({ playerFreeDailyTokens: CAP });
      await useTokens(p.id, CAP - 1);
      expect(reply(await say(p.id, "ciao"))).toBe("ok");
      for (const plan of ["paid", "trial"] as const) {
        const q = await freePlayer(plan);
        expect(reply(await say(q.id, "ciao"))).toBe("ok");
      }
      expect(fake.calls).toBe(3);
    });

    it("over the cap with a search in progress: the model still answers", async () => {
      const p = await freePlayer();
      const fake = fakeOpenAI();
      expect((await createSearch(p.id, { startAt: new Date("2037-06-03T19:00:00.000Z"), footballType: 5 })).ok).toBe(true);
      expect(reply(await say(p.id, "ciao"))).toBe("ok");
      expect(fake.calls).toBe(1);
    });
  });

  const limitedAudits = async (userId: string) =>
    (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.actorUserId, userId))).filter((a) => a.type === "agent.turn.rate_limited");
  const assistantCount = async (userId: string) => {
    const convs = await db.select().from(schema.conversations).where(eq(schema.conversations.userId, userId));
    let n = 0;
    for (const c of convs) n += (await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, c.id))).filter((m) => m.role === "assistant").length;
    return n;
  };

  it("a blocked turn creates no operations or usage_events", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1 });
    await say(p.id, "uno");
    const ops = async () => db.select().from(schema.operations).where(eq(schema.operations.userId, p.id));
    const before = await ops();
    const usageCount = async () => (before.length ? (await db.select().from(schema.usageEvents).where(inArray(schema.usageEvents.operationId, before.map((o) => o.id)))).length : 0);
    const usageBefore = await usageCount();
    await say(p.id, "due");
    await say(p.id, "tre");
    expect((await ops()).length).toBe(before.length);
    expect(await usageCount()).toBe(usageBefore);
  });

  it("notice only on the first blocked message of a block period; then silence on every channel", async () => {
    const p = await newPlayer();
    const fake = fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1 });
    await say(p.id, "uno");
    expect(reply(await say(p.id, "due"))).toBe(BLOCKED);
    const assistantBefore = await assistantCount(p.id);
    for (const [channel, key] of [["pwa", p.id], ["pwa", p.id], ["telegram", `tg-${p.id}`], ["whatsapp", `wa-${p.id}`]] as const) {
      const r = await say(p.id, "ancora", channel, key);
      expect(r.messages.map((m) => m.role)).toEqual(["user"]);
      expect(r.plainText).toBe("");
    }
    const tg = await agentInboundText({ channel: "telegram", user: { id: p.id, role: "player" }, externalKey: `tg-${p.id}`, text: "ciao?" });
    expect(tg && "text" in tg ? tg.text : "x").toBeNull(); // il canale non invia nulla
    expect(await assistantCount(p.id)).toBe(assistantBefore);
    expect(fake.calls).toBe(1);
    expect(await limitedAudits(p.id)).toHaveLength(1);
  });

  it("a new block period (after a model turn is allowed again) gets a notice again", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1 });
    await say(p.id, "uno");
    expect(reply(await say(p.id, "due"))).toBe(BLOCKED);
    expect((await say(p.id, "tre")).messages).toHaveLength(1);
    setDomainConfig({ agentTurnsPerHour: 2 });
    await new Promise((r) => setTimeout(r, 10));
    expect(reply(await say(p.id, "quattro"))).toBe("ok"); // nuova riga: il periodo di blocco finisce
    expect(reply(await say(p.id, "cinque"))).toBe(BLOCKED);
    expect((await say(p.id, "sei")).messages).toHaveLength(1);
    expect(await limitedAudits(p.id)).toHaveLength(2);
  });

  it("parallel blocked messages on two channels produce exactly one notice", async () => {
    const p = await newPlayer();
    fakeOpenAI();
    setDomainConfig({ agentTurnsPerHour: 1 });
    await say(p.id, "uno");
    const out = await Promise.all([say(p.id, "a", "telegram", `a-${p.id}`), say(p.id, "b", "whatsapp", `b-${p.id}`)]);
    expect(out.filter((r) => r.messages.some((m) => m.role === "assistant"))).toHaveLength(1);
    expect(await limitedAudits(p.id)).toHaveLength(1);
  });

  it("notice decision follows the (injected) clock under the lock, also within the same millisecond", async () => {
    const p = await newPlayer();
    setDomainConfig({ agentTurnsPerHour: 1 });
    const T = new Date(Date.now() + 3600_000 * 5);
    const at = (ms: number) => () => new Date(T.getTime() + ms);
    const audit = { role: "player" as const, conversationId: "00000000-0000-0000-0000-000000000000", channel: "pwa" };
    expect(await reserveModelTurn(p.id, audit, at(0))).toBeNull();
    expect(await reserveModelTurn(p.id, audit, at(5))).toEqual({ hit: "hour", notify: true });
    expect(await reserveModelTurn(p.id, audit, at(10))).toEqual({ hit: "hour", notify: false });

    // stesso millisecondo: ammesso a T, bloccato a T -> avviso; il successivo a T -> silenzio
    const q = await newPlayer();
    expect(await reserveModelTurn(q.id, audit, at(0))).toBeNull();
    expect(await reserveModelTurn(q.id, audit, at(0))).toEqual({ hit: "hour", notify: true });
    expect(await reserveModelTurn(q.id, audit, at(0))).toEqual({ hit: "hour", notify: false });
  });
});
