/**
 * Trello #103 phase 1, channels (D43): the agent never blocks. A «no» with the interval, an occupation or a closure that covers
 * bookings lists them and asks; the write follows the answer: yes (bookings cancelled), «yes, but leave them» (the model reads it:
 * everything but their times), no (nothing). Same code on the app chat, WhatsApp and Telegram.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatAction, ChatWidget } from "@cecampo/shared";
import { World, bookedSlot, checkFor, closeDb, db, hasDb, migrateOnce, plus, resetConfig, schema, search, slot } from "./helpers";
import { env } from "../../src/config/env";
import { app, sent } from "../api/helpers";
import { handleTurn, type TurnResult } from "../../src/agent";
import { setOpenAIClient } from "../../src/metering/providers/openai";

vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

type Step = (params: { input: unknown }) => { text?: string; calls?: Array<{ name: string; args: unknown }> };
function fakeOpenAI(script: Step[]) {
  let n = 0;
  setOpenAIClient({
    conversations: {
      create: async () => ({ id: `conv_fake_${Math.random().toString(36).slice(2, 8)}` }),
      items: { create: async () => ({ data: [], first_id: `item_${++n}` }) },
    },
    responses: {
      create: async (params: { input: unknown }) => {
        const step = script.shift();
        if (!step) throw new Error("fake model: script exhausted");
        const r = step(params);
        return {
          id: `resp_fake_${Math.random().toString(36).slice(2, 10)}`,
          output: (r.calls ?? []).map((c, i) => ({ type: "function_call", call_id: `call_${++n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
          output_text: r.text ?? "",
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        };
      },
    },
  } as never);
}
const toolOutput = (input: unknown): Record<string, unknown> | undefined => {
  const items = (input as Array<{ type?: string; output?: string }>).filter((i) => i.type === "function_call_output");
  const last = items[items.length - 1];
  return last?.output ? JSON.parse(last.output) : undefined;
};

const actionsOf = (w: ChatWidget): ChatAction[] => (w.type === "actions" || w.type === "transcript" || w.type === "interval_picker" ? w.actions : w.type === "result_card" ? (w.actions ?? []) : []);
const find = (r: TurnResult, label: string) => {
  const a = r.messages.flatMap((m) => m.widgets.flatMap(actionsOf)).find((x) => x.label === label);
  if (!a) throw new Error(`action "${label}" not found`);
  return a;
};
const textsOf = (r: TurnResult) =>
  r.messages.flatMap((m) => m.widgets.flatMap((x) => [(x as { title?: string }).title, (x as { subtitle?: string }).subtitle, (x as { text?: string }).text, ...((x as { details?: string[] }).details ?? [])])).filter((t): t is string => !!t);

const T4_ONE = "Oppure dimmi di lasciarla e registro il resto.";
const NO_CHANGE = "Va bene, non cambio nulla.";
const CHANGED = "Le prenotazioni sono cambiate. Controlla l'elenco e conferma di nuovo.";
const T3_ONE = "C'era già una prenotazione in questo orario: l'ho annullata e ho avvisato il giocatore.";
const T5_ONE = "La prenotazione resta valida: il suo orario non è cambiato.";
const T6_ONE = "Tolto l'orario della prenotazione non resta nulla da registrare.";

type Channel = "pwa" | "whatsapp" | "telegram";

describe.skipIf(!hasDb)("the agent lists the bookings and asks before overwriting (Trello #103)", () => {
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

  const scopeOf = async (key: string) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    return c!.scope as { agent: { proposals: Record<string, Record<string, unknown> & { id: string; kind: string; createdAt: string; previewToken?: string; bookings?: number }>; pending: Record<string, { command: string }> } };
  };
  const patchProposals = async (key: string, fn: (p: Record<string, unknown>) => void) => {
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
    const scope = c!.scope as { agent: { proposals: Record<string, Record<string, unknown>> } };
    for (const p of Object.values(scope.agent.proposals)) fn(p);
    await db.update(schema.conversations).set({ scope: scope as never }).where(eq(schema.conversations.id, c!.id));
  };
  const proposalsOf = async (key: string, kind: string) => Object.values((await scopeOf(key)).agent.proposals).filter((p) => p.kind === kind);
  const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
  const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));

  let day = 700;

  /** One field, a booking at 21:30, a check for 20:00 (a question): the «no» with 20:00-23:00 covers the booking. */
  async function checkScene(channel: Channel) {
    const d = day++;
    const s = await w.structure();
    const f = await w.field(s.id);
    const booked = await bookedSlot(w, s, f, slot(d, 21, 30));
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    await search(p.id, slot(d, 20), { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
    const check = (await checkFor(f.id, slot(d, 20)))!;
    const key = `k-${check.id}`;
    const turn = (input: Record<string, unknown>) => handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: input as never });
    const say = (text: string) => turn({ text });
    const tap = (t: Record<string, unknown>) => turn({ tap: t });
    const click = (actionId: string) => turn({ actionId });
    const bookingStatus = () => statusOf(booked.b.id);
    const checkRow = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
    const args = { check_id: check.id, answer: "no", busy_from_time: "18:00", busy_to_time: "23:00", reason: "external" };
    /** The first message: the model calls answer_check with the interval; returns the turn and the tool output. */
    const propose = async () => {
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "answer_check", args }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "Ecco." };
        },
      ]);
      const r = await say("no, occupato dalle 18 alle 23");
      return { r, out: out[0] as Record<string, unknown> };
    };
    /** A later typed turn where the model calls answer_check with `extra` on the stored proposal. */
    const modelConfirm = async (extra: Record<string, unknown>, text = "sì, ma salta la prenotazione") => {
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "answer_check", args: { check_id: check.id, answer: "no", ...extra } }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "Fatto." };
        },
      ]);
      const r = await say(text);
      return { r, out: out[0] as Record<string, unknown> };
    };
    return { s, f, booked, check, key, say, tap, click, turn, bookingStatus, checkRow, args, propose, modelConfirm, d };
  }

  describe.each(["pwa", "whatsapp", "telegram"] as const)("«no» with the interval over a booking on %s", (channel) => {
    it("1. lists the booking (T1), writes nothing, keeps a proposal with the token", async () => {
      const x = await checkScene(channel);
      const { r, out } = await x.propose();
      expect(out).toMatchObject({ status: "confirmation_requested", ok: false, can_skip_booked: true, bookings_to_cancel: [{ code: x.booked.b.code, field: x.f.name }] });
      expect(String(out.hint)).toContain("elenco già mostrato");
      const text = textsOf(r).join("\n");
      expect(text).toContain(`In questo orario c'è una prenotazione:\n#${x.booked.b.code} · ${x.f.name} · `);
      expect(text).toContain("Se confermi la annullo e avviso il giocatore.");
      expect(text).not.toContain(T4_ONE); // la riga che suggerisce di lasciare le prenotazioni non c'è più (la risposta parziale si capisce lo stesso)
      expect(text).not.toContain("Controlla il calendario");
      const [p] = await proposalsOf(x.key, "check_no");
      expect(p).toMatchObject({ bookings: 1 });
      expect(p!.previewToken).toMatch(/^[0-9a-f]{64}$/);
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect((await x.checkRow()).status).toBe("CHECKING");
      expect(await eventsOf(x.f.id)).toHaveLength(0);
    });

    it("2. yes (button or typed «sì») cancels the booking and says T3; no changes nothing", async () => {
      const x = await checkScene(channel);
      const { r } = await x.propose();
      const done = channel === "pwa" ? await x.click(find(r, "Registra indisponibilità").id) : await x.say("sì");
      expect(textsOf(done)).toContain(T3_ONE);
      expect(await x.bookingStatus()).toBe("CANCELLED");
      expect((await x.checkRow()).status).toBe("ANSWERED");
      expect(await proposalsOf(x.key, "check_no")).toHaveLength(0);

      const y = await checkScene(channel);
      const proposed = await y.propose();
      const refused = channel === "pwa" ? await y.click(find(proposed.r, "Annulla").id) : await y.say("no");
      expect(refused.plainText).toContain(NO_CHANGE);
      expect(await y.bookingStatus()).toBe("BOOKED");
      expect((await y.checkRow()).status).toBe("CHECKING");
      expect(await eventsOf(y.f.id)).toHaveLength(0);
    });

    it("3. partial: a later typed turn, the model passes proposal_id + skip_booked: written around the booking, T5, booking stays", async () => {
      const x = await checkScene(channel);
      const { out } = await x.propose();
      const c = await x.modelConfirm({ proposal_id: out.proposal_id, skip_booked: true });
      expect(c.out).toMatchObject({ status: "done" });
      expect(textsOf(c.r)).toContain(T5_ONE);
      expect(await x.bookingStatus()).toBe("BOOKED");
      const row = await x.checkRow();
      expect(row).toMatchObject({ status: "ANSWERED", answer: "no", occupiedFrom: slot(x.d, 18), occupiedTo: slot(x.d, 21, 30) });
      const evs = await eventsOf(x.f.id);
      expect(evs.map((e) => [e.startAt, e.endAt])).toEqual([[slot(x.d, 18), slot(x.d, 21, 30)]]);
      expect(await proposalsOf(x.key, "check_no")).toHaveLength(0);
    });

    it("4. skip_booked in the same turn as the proposal, on a tap, on a proposal with bookings 0 or older than 30 minutes: authorization_required", async () => {
      // same turn: the model proposes and confirms in one go
      const a = await checkScene(channel);
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "answer_check", args: a.args }] }),
        (params) => ({ calls: [{ name: "answer_check", args: { check_id: a.check.id, answer: "no", proposal_id: toolOutput(params.input)!.proposal_id, skip_booked: true } }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      await a.say("no, occupato dalle 18 alle 23");
      expect(out[0]).toMatchObject({ status: "authorization_required" });
      expect(await a.bookingStatus()).toBe("BOOKED");
      expect((await a.checkRow()).status).toBe("CHECKING");

      // a tap (no command): the model's reading of a tap is not enough
      const b = await checkScene(channel);
      const pb = await b.propose();
      const viaTap = await (async () => {
        const o: unknown[] = [];
        fakeOpenAI([
          () => ({ calls: [{ name: "answer_check", args: { check_id: b.check.id, answer: "no", proposal_id: pb.out.proposal_id, skip_booked: true } }] }),
          (params) => {
            o.push(toolOutput(params.input));
            return { text: "ok" };
          },
        ]);
        await b.tap({ label: "Lascia le prenotazioni" });
        return o[0];
      })();
      expect(viaTap).toMatchObject({ status: "authorization_required" });
      expect(await b.bookingStatus()).toBe("BOOKED");

      // no bookings in the proposal
      const c = await checkScene(channel);
      const pc = await c.propose();
      await patchProposals(c.key, (p) => (p.bookings = 0));
      expect((await c.modelConfirm({ proposal_id: pc.out.proposal_id, skip_booked: true })).out).toMatchObject({ status: "authorization_required" });
      expect(await c.bookingStatus()).toBe("BOOKED");

      // older than 30 minutes
      const d = await checkScene(channel);
      const pd = await d.propose();
      await patchProposals(d.key, (p) => (p.createdAt = new Date(Date.now() - 31 * 60_000).toISOString()));
      expect((await d.modelConfirm({ proposal_id: pd.out.proposal_id, skip_booked: true })).out).toMatchObject({ status: "authorization_required" });
      expect(await d.bookingStatus()).toBe("BOOKED");
      expect((await d.checkRow()).status).toBe("CHECKING");
    });

    it("5. a plain proposal_id without a «sì» seen by the code: authorization_required, nothing written", async () => {
      const x = await checkScene(channel);
      const { out } = await x.propose();
      const c = await x.modelConfirm({ proposal_id: out.proposal_id }, "boh, fai tu");
      expect(c.out).toMatchObject({ status: "authorization_required" });
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect((await x.checkRow()).status).toBe("CHECKING");
    });

    it("6. a booking added before the confirmation: the list is shown again, new id, the old one is stale, nothing written", async () => {
      const x = await checkScene(channel);
      const { r } = await x.propose();
      const [first] = await proposalsOf(x.key, "check_no");
      const added = await bookedSlot(w, x.s, x.f, slot(x.d, 18, 30));
      const again = channel === "pwa" ? await x.click(find(r, "Registra indisponibilità").id) : await x.say("sì");
      const text = textsOf(again);
      expect(text.filter((t) => t === CHANGED)).toHaveLength(1);
      expect(text.some((t) => t.includes(`#${x.booked.b.code}`) && t.includes(`#${added.b.code}`) && t.includes("ci sono 2 prenotazioni"))).toBe(true);
      const [next] = await proposalsOf(x.key, "check_no");
      expect(await proposalsOf(x.key, "check_no")).toHaveLength(1);
      expect(next!.id).not.toBe(first!.id);
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect(await statusOf(added.b.id)).toBe("BOOKED");
      expect((await x.checkRow()).status).toBe("CHECKING");
      expect(await eventsOf(x.f.id)).toHaveLength(0);
      // the old button does nothing; the new one cancels both
      if (channel === "pwa") {
        const old = await x.click(find(r, "Registra indisponibilità").id);
        expect(old.plainText).toContain("Questa azione non è più disponibile.");
        await x.click(find(again, "Registra indisponibilità").id);
      } else {
        await x.say("sì");
      }
      expect(await x.bookingStatus()).toBe("CANCELLED");
      expect(await statusOf(added.b.id)).toBe("CANCELLED");
    });
  });

  const dateOf = (d: number) => new Date(Date.UTC(2037, 5, 1 + d)).toISOString().slice(0, 10);

  /** One field with a booking at 21:30-23:00; the occupation 20:00-23:00 (or exactly the booking) covers it. */
  async function externalScene(channel: Channel) {
    const d = day++;
    const s = await w.structure();
    const f = await w.field(s.id);
    const booked = await bookedSlot(w, s, f, slot(d, 21, 30));
    const key = `k-ext-${randomUUID()}`;
    const turn = (input: Record<string, unknown>) => handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: input as never });
    const say = (text: string) => turn({ text });
    const click = (actionId: string) => turn({ actionId });
    const args = (from: string) => ({ field_id: f.id, date: dateOf(d), from_time: from, to_time: "23:00" });
    const propose = async (from = "20:00") => {
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: args(from) }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "Registro?" };
        },
      ]);
      const r = await say("il campo è occupato");
      return { r, out: out[0] as Record<string, unknown> };
    };
    const modelConfirm = async (extra: Record<string, unknown>, text = "sì, ma lascia stare la prenotazione") => {
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: extra }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "Fatto." };
        },
      ]);
      const r = await say(text);
      return { r, out: out[0] as Record<string, unknown> };
    };
    const yes = (r: TurnResult) => (channel === "pwa" ? click(find(r, "Conferma occupazione esterna").id) : say("sì"));
    return { s, f, booked, key, say, click, propose, modelConfirm, yes, d, bookingStatus: () => statusOf(booked.b.id) };
  }

  describe.each(["pwa", "whatsapp", "telegram"] as const)("occupation of one field over a booking on %s", (channel) => {
    it("7. lists the booking (T1), then yes cancels (T3), no changes nothing", async () => {
      const x = await externalScene(channel);
      const { r, out } = await x.propose();
      expect(out).toMatchObject({ status: "confirmation_requested", can_skip_booked: true, bookings_to_cancel: [{ code: x.booked.b.code, field: x.f.name }] });
      const text = textsOf(r).join("\n");
      expect(text).toContain(`In questo orario c'è una prenotazione:\n#${x.booked.b.code} · ${x.f.name} · `);
      expect(text).not.toContain(T4_ONE); // la riga che suggerisce di lasciare le prenotazioni non c'è più (la risposta parziale si capisce lo stesso)
      expect(text).not.toContain("Registra subito la variazione");
      const [p] = await proposalsOf(x.key, "external");
      expect(p).toMatchObject({ bookings: 1 });
      expect(p!.previewToken).toMatch(/^[0-9a-f]{64}$/);
      expect(await eventsOf(x.f.id)).toHaveLength(0);
      const done = await x.yes(r);
      expect(textsOf(done)).toContain(T3_ONE);
      expect(await x.bookingStatus()).toBe("CANCELLED");
      expect(await eventsOf(x.f.id)).toHaveLength(1);

      const y = await externalScene(channel);
      const proposed = await y.propose();
      const refused = channel === "pwa" ? await y.click(find(proposed.r, "Cambia durata").id) : await y.say("no");
      expect(refused.plainText).not.toContain("Questa azione non è più disponibile.");
      expect(await y.bookingStatus()).toBe("BOOKED");
      expect(await eventsOf(y.f.id)).toHaveLength(0);
    });

    it("7. partial: written around the booking, T5; guards: same turn, tap, bookings 0, older than 30 minutes", async () => {
      const x = await externalScene(channel);
      const { out } = await x.propose();
      const c = await x.modelConfirm({ proposal_id: out.proposal_id, skip_booked: true });
      expect(c.out).toMatchObject({ status: "done" });
      expect(textsOf(c.r)).toContain(T5_ONE);
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect((await eventsOf(x.f.id)).map((e) => [e.startAt, e.endAt])).toEqual([[slot(x.d, 20), slot(x.d, 21, 30)]]);

      const a = await externalScene(channel);
      const o: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "record_external_event", args: { field_id: a.f.id, date: dateOf(a.d), from_time: "20:00", to_time: "23:00" } }] }),
        (params) => ({ calls: [{ name: "record_external_event", args: { proposal_id: toolOutput(params.input)!.proposal_id, skip_booked: true } }] }),
        (params) => {
          o.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      await a.say("occupato");
      expect(o[0]).toMatchObject({ status: "authorization_required" });
      expect(await eventsOf(a.f.id)).toHaveLength(0);

      const b = await externalScene(channel);
      const pb = await b.propose();
      await patchProposals(b.key, (p) => (p.bookings = 0));
      expect((await b.modelConfirm({ proposal_id: pb.out.proposal_id, skip_booked: true })).out).toMatchObject({ status: "authorization_required" });
      const c2 = await externalScene(channel);
      const pc = await c2.propose();
      await patchProposals(c2.key, (p) => (p.createdAt = new Date(Date.now() - 31 * 60_000).toISOString()));
      expect((await c2.modelConfirm({ proposal_id: pc.out.proposal_id, skip_booked: true })).out).toMatchObject({ status: "authorization_required" });
      expect(await eventsOf(c2.f.id)).toHaveLength(0);
      expect(await c2.bookingStatus()).toBe("BOOKED");
    });

    it("7. the interval equal to the booking: skip_booked says T6 and keeps the proposal (on the app its button still confirms)", async () => {
      const x = await externalScene(channel);
      const { r, out } = await x.propose("21:30");
      expect(textsOf(r).join("\n")).not.toContain("Oppure dimmi di lasciarla");
      const c = await x.modelConfirm({ proposal_id: out.proposal_id, skip_booked: true });
      expect(c.out).toMatchObject({ status: "nothing_left", message: T6_ONE });
      expect(await eventsOf(x.f.id)).toHaveLength(0);
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect(await proposalsOf(x.key, "external")).toHaveLength(1);
      // the model spoke in between: a bare «sì» on WhatsApp/Telegram goes to the model (carried choices); the app button still works
      if (channel === "pwa") {
        const done = await x.yes(r);
        expect(textsOf(done)).toContain(T3_ONE);
        expect(await x.bookingStatus()).toBe("CANCELLED");
      }
    });

    it("7. a booking added before the confirmation: the list again (new id), the old button is stale", async () => {
      const x = await externalScene(channel);
      const { r } = await x.propose();
      const [first] = await proposalsOf(x.key, "external");
      const added = await bookedSlot(w, x.s, x.f, slot(x.d, 20));
      const again = await x.yes(r);
      expect(textsOf(again).filter((t) => t === CHANGED)).toHaveLength(1);
      const [next] = await proposalsOf(x.key, "external");
      expect(next!.id).not.toBe(first!.id);
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect(await statusOf(added.b.id)).toBe("BOOKED");
      expect(await eventsOf(x.f.id)).toHaveLength(0);
      await x.yes(again);
      expect(await x.bookingStatus()).toBe("CANCELLED");
      expect(await statusOf(added.b.id)).toBe("CANCELLED");
    });

    it("9. no booking: today's reply (Registra subito…), no list, the «no» with the slot is written at once", async () => {
      const s = await w.structure();
      const f = await w.field(s.id);
      const d = day++;
      const key = `k-reg-${randomUUID()}`;
      fakeOpenAI([() => ({ calls: [{ name: "record_external_event", args: { field_id: f.id, date: dateOf(d), from_time: "20:00", to_time: "21:30" } }] }), () => ({ text: "Registro?" })]);
      const r = await handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: { text: "occupato" } });
      const text = textsOf(r).join("\n");
      expect(text).toContain("Registra subito la variazione per mantenere aggiornate le ricerche.");
      expect(text).not.toContain("prenotazion");
      const [p] = await proposalsOf(key, "external");
      expect(p).toMatchObject({ bookings: 0 });

      const x = await checkScene(channel);
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "answer_check", args: { ...x.args, busy_from_time: "20:00", busy_to_time: "21:30" } }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      await x.say("no, occupato");
      expect(out[0]).toMatchObject({ status: "applied", ok: true });
      expect((await x.checkRow()).status).toBe("ANSWERED");
      expect(await x.bookingStatus()).toBe("BOOKED");
    });
  });

  /** A structure with two fields and three bookings each on the same day. */
  async function closureScene(channel: Channel, bookingsPerField = 3) {
    const cw = new World();
    const d = day++;
    const s = await cw.structure();
    const f1 = await cw.field(s.id);
    const f2 = await cw.field(s.id);
    const hours: Array<[number, number]> = [[14, 0], [15, 30], [17, 0], [18, 30], [20, 0]];
    const made: Awaited<ReturnType<typeof bookedSlot>>[] = [];
    for (const f of [f1, f2]) for (const [h, m] of hours.slice(0, bookingsPerField)) made.push(await bookedSlot(cw, s, f, slot(d, h, m)));
    const key = `k-clo-${randomUUID()}`;
    const turn = (input: Record<string, unknown>) => handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: input as never });
    const out: unknown[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "close_structure", args: { days: [{ date: dateOf(d) }], scope: "structure" } }] }),
      (params) => {
        out.push(toolOutput(params.input));
        return { text: "Chiudo?" };
      },
    ]);
    const r = await turn({ text: "chiudiamo" });
    const liveEvents = async () => (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id))).filter((e) => !e.releasedAt);
    return { cw, s, made, key, turn, r, out: out[0] as Record<string, unknown>, liveEvents, d };
  }

  describe.each(["pwa", "whatsapp"] as const)("closure over bookings on %s", (channel) => {
    it("8. T2 lists at most 5 (then «e altre N»); a partial confirmation closes around the bookings (T5)", async () => {
      const x = await closureScene(channel);
      expect(x.made).toHaveLength(6);
      const info = textsOf(x.r).find((t) => t.startsWith("In questi orari ci sono 6 prenotazioni:"))!;
      expect(info).toBeTruthy();
      expect(info.split("\n").filter((l) => l.startsWith("#"))).toHaveLength(5);
      expect(info).toContain("e altre 1");
      expect(info).toContain("Se confermi le annullo e avviso i giocatori.");
      expect(info).not.toContain("Oppure dimmi di lasciarle");
      expect(x.out).toMatchObject({ status: "confirmation_requested", can_skip_booked: true });
      expect((x.out.bookings_to_cancel as unknown[]).length).toBe(6);
      expect(await x.liveEvents()).toHaveLength(0);

      const o: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { proposal_id: x.out.proposal_id, skip_booked: true } }] }),
        (params) => {
          o.push(toolOutput(params.input));
          return { text: "Fatto." };
        },
      ]);
      const r2 = await x.turn({ text: "sì ma non toccare le prenotazioni" });
      expect(o[0]).toMatchObject({ status: "done" });
      expect(textsOf(r2)).toContain("Le prenotazioni restano valide: i loro orari non sono cambiati.");
      for (const b of x.made) expect(await statusOf(b.b.id)).toBe("BOOKED");
      // the bookings are contiguous (14:00-20:00 up to 18:30 for three): one piece per field, from the end of the last booking
      const evs = await x.liveEvents();
      expect(evs).toHaveLength(2);
      for (const e of evs) expect(e.startAt).toEqual(slot(x.d, 18, 30));
      await x.cw.cleanup();
    });

    it("8. a plain «sì» cancels all six", async () => {
      const x = await closureScene(channel, 1);
      const r2 = channel === "pwa" ? await x.turn({ actionId: find(x.r, "Chiudi la struttura").id }) : await x.turn({ text: "sì" });
      expect(textsOf(r2).some((t) => t.startsWith("C'erano 2 prenotazioni"))).toBe(true);
      for (const b of x.made) expect(await statusOf(b.b.id)).toBe("CANCELLED");
      await x.cw.cleanup();
    });

    it("8. nothing left: the partial answer says T6 and the proposal stays", async () => {
      const cw = new World();
      const d = day++;
      const s = await cw.structure();
      const f = await cw.field(s.id);
      const b = await bookedSlot(cw, s, f, slot(d, 20));
      const key = `k-clo-${randomUUID()}`;
      const turn = (input: Record<string, unknown>) => handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: input as never });
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { days: [{ date: dateOf(d), from_time: "20:00", to_time: "21:30" }] } }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "Chiudo?" };
        },
      ]);
      const r = await turn({ text: "chiudiamo dalle 20 alle 21:30" });
      expect(textsOf(r).join("\n")).not.toContain("Oppure dimmi di lasciarla");
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { proposal_id: (out[0] as { proposal_id: string }).proposal_id, skip_booked: true } }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      await turn({ text: "sì ma lascia la prenotazione" });
      expect(out[1]).toMatchObject({ status: "nothing_left", message: T6_ONE });
      expect(await statusOf(b.b.id)).toBe("BOOKED");
      expect(await proposalsOf(key, "closure")).toHaveLength(1);
      await cw.cleanup();
    });

    /** #118: a structure with two fields, a booking on each, the model calls close_structure with `args` (merged with the day). */
    async function scopeScene(args: Record<string, unknown>, fieldsCount = 2) {
      const cw = new World();
      const d = day++;
      const s = await cw.structure();
      const f1 = await cw.field(s.id, { name: "Campo A" });
      const f2 = fieldsCount > 1 ? await cw.field(s.id, { name: "Campo B" }) : undefined;
      const b1 = await bookedSlot(cw, s, f1, slot(d, 17));
      const b2 = f2 ? await bookedSlot(cw, s, f2, slot(d, 17)) : undefined;
      const key = `k-clo-${randomUUID()}`;
      const turn = (input: Record<string, unknown>) => handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: input as never });
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { days: [{ date: dateOf(d) }], ...args } }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      const r = await turn({ text: "chiudi sabato sera" });
      return { cw, s, f1, f2, b1, b2, key, turn, r, out: out[0] as Record<string, unknown> };
    }

    it("#118: senza campo né scope e con due campi: la domanda con l'elenco, scope_required, nulla scritto", async () => {
      const x = await scopeScene({});
      expect(x.out).toMatchObject({ status: "scope_required" });
      expect(textsOf(x.r)).toContain("Chiudo solo un campo o tutta la struttura?\n• Campo A\n• Campo B\n• Tutta la struttura");
      expect(await proposalsOf(x.key, "closure")).toHaveLength(0);
      expect(await eventsOf(x.f1.id)).toHaveLength(0);
      expect(await statusOf(x.b1.b.id)).toBe("BOOKED");
      await x.cw.cleanup();
    });

    it("#118: un solo campo attivo: nessuna domanda, scheda di tutta la struttura", async () => {
      const x = await scopeScene({}, 1);
      expect(x.out).toMatchObject({ status: "confirmation_requested" });
      expect(textsOf(x.r)).toContain("Chiusura della struttura");
      expect(textsOf(x.r)).not.toContain("Chiusura del campo");
      await x.cw.cleanup();
    });

    it("#118: scope structure: scheda della struttura, nessuna domanda", async () => {
      const x = await scopeScene({ scope: "structure" });
      expect(x.out).toMatchObject({ status: "confirmation_requested" });
      expect(textsOf(x.r)).toEqual(expect.arrayContaining(["Chiusura della struttura", "Vale per tutti i campi."]));
      expect((await proposalsOf(x.key, "closure"))[0]).not.toHaveProperty("fieldId");
      await x.cw.cleanup();
    });

    it("#118: field_id: scheda «Chiusura del campo», conferma «Chiudi il campo» chiude solo quel campo", async () => {
      const x = await scopeScene({ field_id: "Campo B" });
      expect(x.out).toMatchObject({ status: "confirmation_requested" });
      const t = textsOf(x.r);
      expect(t).toEqual(expect.arrayContaining(["Chiusura del campo", "Campo B", "Vale solo per questo campo."]));
      expect(t).not.toContain("Vale per tutti i campi.");
      // solo la prenotazione del campo B è elencata
      expect((x.out.bookings_to_cancel as Array<{ id?: string; code?: string }>).length).toBe(1);
      expect((await proposalsOf(x.key, "closure"))[0]).toMatchObject({ fieldId: x.f2!.id });
      // il pulsante conferma da solo; la frase scritta autorizza e il modello richiama lo strumento con proposal_id
      const o: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { proposal_id: x.out.proposal_id } }] }),
        (params) => {
          o.push(toolOutput(params.input));
          return { text: "Fatto." };
        },
      ]);
      const r2 = channel === "pwa" ? await x.turn({ actionId: find(x.r, "Chiudi il campo").id }) : await x.turn({ text: "sì, chiudi il campo" });
      if (channel === "whatsapp") expect(o[0]).toMatchObject({ status: "done", message: "Campo chiuso" });
      else expect(textsOf(r2)).toContain("Campo chiuso");
      expect(await statusOf(x.b2!.b.id)).toBe("CANCELLED");
      expect(await statusOf(x.b1.b.id)).toBe("BOOKED");
      expect(await eventsOf(x.f1.id)).toHaveLength(0);
      expect((await eventsOf(x.f2!.id)).map((e) => e.kind)).toEqual(["closed"]);
      await x.cw.cleanup();
    });

    it("#118: la scheda dice «Chiuso» (non «Occupazione esterna») e chiede il motivo facoltativo; con il motivo la nuova scheda sostituisce la vecchia", async () => {
      const x = await scopeScene({ field_id: "Campo B" });
      const card = (r: TurnResult) => r.messages.flatMap((m) => m.widgets).find((w) => w.type === "result_card") as { statusLabel?: string; question?: string } | undefined;
      expect(card(x.r)).toMatchObject({ statusLabel: "Chiuso", question: "Se vuoi, scrivimi un motivo per i giocatori: è facoltativo, puoi anche confermare così." });
      const first = x.out.proposal_id as string;
      const o: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { days: [{ date: dateOf(day - 1) }], field_id: "Campo B", note: "Ferie" } }] }),
        (params) => {
          o.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      const r2 = await x.turn({ text: "ferie" });
      expect(o[0]).toMatchObject({ status: "confirmation_requested" });
      expect(card(r2)).toMatchObject({ statusLabel: "Chiuso" });
      expect(card(r2)).not.toHaveProperty("question");
      expect(textsOf(r2)).toContain("Motivo per il giocatore: «Ferie»");
      const left = await proposalsOf(x.key, "closure");
      expect(left).toHaveLength(1);
      expect(left[0]).toMatchObject({ note: "Ferie" });
      expect(left[0]!.id).not.toBe(first);
      await x.cw.cleanup();
    });

    /** Scheda di chiusura ridisegnata (#118): le conseguenze, il motivo e i pulsanti stanno nella scheda. */
    describe("#118: scheda di chiusura con il motivo dentro", () => {
      type Card = Extract<ChatWidget, { type: "result_card" }>;
      const widgetsOf = (r: TurnResult) => r.messages.flatMap((m) => m.widgets);
      const cardOf = (r: TurnResult) => widgetsOf(r).find((w): w is Card => w.type === "result_card");
      const closeAgain = (id: unknown) =>
        fakeOpenAI([
          () => ({ calls: [{ name: "close_structure", args: { proposal_id: id } }] }),
          () => ({ text: "Fatto." }),
        ]);

      it("widget della proposta: info nella scheda, scheda con look, righe, impatto, campo del motivo e pulsanti; nessun widget actions", async () => {
        const x = await scopeScene({ field_id: "Campo B" });
        const ws = widgetsOf(x.r);
        expect(ws.map((w) => w.type)).toEqual(["info", "result_card"]);
        expect(ws[0]).toMatchObject({ type: "info", inCard: true });
        const card = cardOf(x.r)!;
        expect(card).toMatchObject({ state: "external", look: "proposal", statusLabel: "Chiuso", title: "Chiusura del campo" });
        expect(card.lines).toHaveLength(2);
        expect(card.lines!.at(-1)).toBe("Vale solo per questo campo.");
        expect(card.impact).toMatchObject({ title: "In questi orari c'è una prenotazione:", foot: "Se confermi la annullo e avviso il giocatore." });
        expect(card.impact!.rows).toHaveLength(1);
        expect(card.noteInput).toEqual({ label: "Motivo (facoltativo)", placeholder: "Ferie", maxLength: 300 });
        expect(card.actions!.map((a) => a.label)).toEqual(["Chiudi il campo", "Annulla"]);
        // le app già installate leggono ancora dettagli e domanda
        expect(card.details).toContain("Motivo per il giocatore: «Chiusura»");
        expect(card.question).toBeDefined();
        await x.cw.cleanup();
      });

      it("senza prenotazioni: solo il titolo «Nessuna prenotazione in questi orari.»", async () => {
        const x = await scopeScene({ field_id: "Campo B" }, 2);
        await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, x.b2!.b.id));
        fakeOpenAI([
          () => ({ calls: [{ name: "close_structure", args: { days: [{ date: dateOf(day - 1) }], field_id: "Campo B" } }] }),
          () => ({ text: "ok" }),
        ]);
        const r = await x.turn({ text: "chiudi" });
        expect(cardOf(r)!.impact).toEqual({ title: "Nessuna prenotazione in questi orari." });
        await x.cw.cleanup();
      });

      it("il motivo dato in chat precompila il campo (noteInput.value)", async () => {
        const x = await scopeScene({ field_id: "Campo B", note: "Ferie" });
        expect(cardOf(x.r)!.noteInput).toMatchObject({ value: "Ferie" });
        expect(cardOf(x.r)!.question).toBeUndefined();
        await x.cw.cleanup();
      });

      const confirmWith = async (args: Record<string, unknown>, input: Record<string, unknown> | undefined) => {
        const x = await scopeScene(args);
        const r2 = await x.turn({ actionId: find(x.r, "Chiudi il campo").id, ...(input ? { input } : {}) });
        const [ev] = await eventsOf(x.f2!.id);
        return { x, r2, ev };
      };

      it("il tocco con input.note chiude con quel motivo (vince su quello della proposta), e la scheda finale lo mostra", async () => {
        if (channel !== "pwa") return;
        const { x, r2, ev } = await confirmWith({ field_id: "Campo B", note: "Ferie" }, { note: "Manutenzione" });
        expect(ev!.kind).toBe("closed");
        expect(ev!.note).toBe("Manutenzione");
        const done = cardOf(r2)!;
        expect(done).toMatchObject({ look: "closed", title: "Campo chiuso" });
        expect(done.details).toContain("Motivo per il giocatore: «Manutenzione»");
        const notice = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b2!.b.id));
        expect(notice[0]!.status).toBe("CANCELLED");
        await x.cw.cleanup();
      });

      it("il tocco con input.note vuoto: nessun motivo (predefinito «Chiusura»), anche se la proposta ne aveva uno; la scheda finale non ha la riga del motivo", async () => {
        if (channel !== "pwa") return;
        const { x, r2, ev } = await confirmWith({ field_id: "Campo B", note: "Ferie" }, { note: "" });
        expect(ev!.kind).toBe("closed");
        expect(ev!.note ?? null).toBeNull();
        expect(cardOf(r2)).toMatchObject({ look: "closed" });
        expect((cardOf(r2)!.details ?? []).some((d) => d.startsWith("Motivo per il giocatore"))).toBe(false);
        await x.cw.cleanup();
      });

      it("il tocco senza input (app vecchia): usa il motivo della proposta", async () => {
        if (channel !== "pwa") return;
        const { x, ev, r2 } = await confirmWith({ field_id: "Campo B", note: "Ferie" }, undefined);
        expect(ev!.note).toBe("Ferie");
        expect(cardOf(r2)!.details).toContain("Motivo per il giocatore: «Ferie»");
        await x.cw.cleanup();
      });

      it("senza motivo né input: esito senza riga del motivo", async () => {
        if (channel !== "pwa") return;
        const { x, ev, r2 } = await confirmWith({ field_id: "Campo B" }, undefined);
        expect(ev!.note ?? null).toBeNull();
        expect((cardOf(r2)!.details ?? []).some((d) => d.startsWith("Motivo per il giocatore"))).toBe(false);
        await x.cw.cleanup();
      });

      it("testo (WhatsApp, Telegram): «sì» chiude con i pulsanti nella scheda", async () => {
        if (channel === "pwa") return;
        const x = await scopeScene({ field_id: "Campo B" });
        closeAgain(x.out.proposal_id);
        await x.turn({ text: "sì, chiudi il campo" });
        expect((await eventsOf(x.f2!.id)).map((e) => e.kind)).toEqual(["closed"]);
        await x.cw.cleanup();
      });
    });

    it("#118: due chiusure diverse nello stesso turno (campo A e campo B) restano confermabili entrambe", async () => {
      const cw = new World();
      const d = day++;
      const s = await cw.structure();
      await cw.field(s.id, { name: "Campo A" });
      await cw.field(s.id, { name: "Campo B" });
      const key = `k-clo-${randomUUID()}`;
      fakeOpenAI([
        () => ({ calls: [{ name: "close_structure", args: { days: [{ date: dateOf(d) }], field_id: "Campo A" } }, { name: "close_structure", args: { days: [{ date: dateOf(d + 1) }], field_id: "Campo B" } }] }),
        () => ({ text: "ok" }),
      ]);
      await handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: { text: "chiudi il campo A sabato e il campo B domenica" } as never });
      expect(await proposalsOf(key, "closure")).toHaveLength(2);
      await cw.cleanup();
    });

    it("#118: campo inesistente: invalid_field con l'elenco, nulla proposto", async () => {
      const x = await scopeScene({ field_id: "Campo Z" });
      expect(x.out).toMatchObject({ status: "invalid_field" });
      expect(await proposalsOf(x.key, "closure")).toHaveLength(0);
      await x.cw.cleanup();
    });
  });

  describe("10. WhatsApp webhook: the whole flow is session replies, never a template", () => {
    const waText = (from: string, body: string) =>
      request(app)
        .post("/webhooks/telnyx-whatsapp")
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }] } } }));

    it("«no» with the interval over a booking, the list, the typed «sì»: only sendWhatsAppText, the booking is cancelled", async () => {
      const x = await checkScene("whatsapp");
      const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
      await db.insert(schema.channelLinks).values({ userId: x.s.gestoreId, provider: "whatsapp", externalUserId: phone });
      sent.whatsapp.length = 0;
      sent.whatsappTemplates.length = 0;
      fakeOpenAI([() => ({ calls: [{ name: "answer_check", args: x.args }] }), () => ({ text: "Ecco." })]);
      await waText(phone, "no, occupato dalle 18 alle 23");
      await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.includes("In questo orario c'è una prenotazione:"))).toBe(true), { timeout: 5000, interval: 25 });
      const listed = sent.whatsapp.find((m) => m.text.includes("In questo orario c'è una prenotazione:"))!;
      expect(listed.text).toContain(`#${x.booked.b.code}`);
      expect(await x.bookingStatus()).toBe("BOOKED");
      fakeOpenAI([]);
      await waText(phone, "sì");
      await vi.waitFor(async () => expect(await x.bookingStatus()).toBe("CANCELLED"), { timeout: 5000, interval: 25 });
      await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.includes("l'ho annullata"))).toBe(true), { timeout: 5000, interval: 25 });
      expect(sent.whatsappTemplates).toHaveLength(0);
      void plus;
    });
  });

  describe("pwa interval picker over a booking", () => {
    const pickerScene = async () => {
      const x = await checkScene("pwa");
      fakeOpenAI([() => ({ calls: [{ name: "list_pending_checks", args: {} }] }), () => ({ text: "Ecco." })]);
      const listed = await x.say("verifiche");
      const picker = await x.click(find(listed, "No, occupato").id);
      const wide = { from: slot(x.d, 18).toISOString(), to: slot(x.d, 23).toISOString(), reason: "external" };
      return { x, picker, wide, submit: (r: TurnResult, input: Record<string, unknown>) => x.turn({ actionId: find(r, "Registra indisponibilità").id, input }) };
    };

    it("7. the interval over a booking: list (T1) and a stored proposal, nothing written; the proposal's button cancels with T3 and answers the check", async () => {
      const { x, picker, wide, submit } = await pickerScene();
      const r = await submit(picker, wide);
      const text = textsOf(r).join("\n");
      expect(text).toContain(`In questo orario c'è una prenotazione:\n#${x.booked.b.code}`);
      expect(text).not.toContain(T4_ONE); // la riga che suggerisce di lasciare le prenotazioni non c'è più (la risposta parziale si capisce lo stesso)
      expect(r.plainText).toContain("Confermi?");
      const [p] = await proposalsOf(x.key, "check_no");
      expect(p).toMatchObject({ bookings: 1 });
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect((await x.checkRow()).status).toBe("CHECKING");
      const done = await x.click(find(r, "Registra indisponibilità").id);
      expect(textsOf(done)).toContain(T3_ONE);
      expect(await x.bookingStatus()).toBe("CANCELLED");
      expect((await x.checkRow()).status).toBe("ANSWERED");
    });

    it("8. «Annulla» on the proposal leaves the picker usable: a shorter interval that misses the booking answers at once", async () => {
      const { x, picker, wide, submit } = await pickerScene();
      const r = await submit(picker, wide);
      const cancelled = await x.click(find(r, "Annulla").id);
      expect(cancelled.plainText).toContain(NO_CHANGE);
      expect(await x.bookingStatus()).toBe("BOOKED");
      // the picker is still there: a shorter interval, free of the booking
      const short = await submit(picker, { from: slot(x.d, 19).toISOString(), to: slot(x.d, 21).toISOString(), reason: "external" });
      expect(textsOf(short).join("\n")).not.toContain("prenotazione");
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect((await x.checkRow()).status).toBe("ANSWERED");
    });
  });

  describe.each(["pwa", "whatsapp"] as const)("the text says what happened, not what the list said, on %s", (channel) => {
    it("9. the booking was cancelled by the player before the «sì»: no «C'era già una prenotazione…» on the result", async () => {
      const x = await checkScene(channel);
      const { r } = await x.propose();
      await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, x.booked.b.id));
      const done = channel === "pwa" ? await x.click(find(r, "Registra indisponibilità").id) : await x.say("sì");
      expect((await x.checkRow()).status).toBe("ANSWERED");
      const text = textsOf(done).join("\n");
      expect(text).not.toContain("C'era già");
      expect(text).not.toContain("resta valida");
    });
  });
});
