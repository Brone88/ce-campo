/**
 * Trello #103 fase 4: «Segna aperto» nell'agente (app, WhatsApp, Telegram). `preview_open_slots` propone, `open_slots` scrive solo dopo il
 * «sì»; sopra un giorno sovrascrive chiusure e occupazioni e elenca le prenotazioni (annullate solo con il codice dell'elenco); la
 * ricorrenza non sovrascrive mai. Le proposte di «delega» vecchie non aprono nulla da sole.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatAction, ChatWidget } from "@cecampo/shared";
import { World, bookedSlot, closeDb, db, gestoreActor, hasDb, migrateOnce, resetConfig, schema, slot } from "./helpers";
import { brand } from "../../src/config/env";
import { closeStructure, getCalendar, recordExternalEvent } from "../../src/domain";
import request from "supertest";
import { app, sent } from "../api/helpers";
import { chatHistory, handleTurn, type TurnResult } from "../../src/agent";
import { setOpenAIClient } from "../../src/metering/providers/openai";
import { toolsForRole } from "../../src/agent/tools";
import { buildOpenSpec } from "../../src/agent/tools/delegation-spec";
import { systemPrompt, openCopy } from "../../src/agent/copy";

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
const labelsOf = (r: TurnResult) => r.messages.flatMap((m) => m.widgets.flatMap(actionsOf)).map((a) => a.label);
const find = (r: TurnResult, label: string) => {
  const a = r.messages.flatMap((m) => m.widgets.flatMap(actionsOf)).find((x) => x.label === label);
  if (!a) throw new Error(`action "${label}" not found`);
  return a;
};
const textsOf = (r: TurnResult) =>
  r.messages.flatMap((m) => m.widgets.flatMap((x) => [(x as { title?: string }).title, (x as { subtitle?: string }).subtitle, (x as { text?: string }).text, ...((x as { details?: string[] }).details ?? [])])).filter((t): t is string => !!t);

const NO_CHANGE = "Va bene, non cambio nulla.";
const CHANGED = "Le prenotazioni sono cambiate. Controlla l'elenco e conferma di nuovo.";
const T3_ONE = "C'era già una prenotazione in questo orario: l'ho annullata e ho avvisato il giocatore.";
const T5_ONE = "La prenotazione resta valida: il suo orario non è cambiato.";
const T6_ONE = "Tolto l'orario della prenotazione non resta nulla da registrare.";
const oc = openCopy(brand);

type Channel = "pwa" | "whatsapp" | "telegram";
const dateOf = (d: number) => new Date(Date.UTC(2037, 5, 1 + d)).toISOString().slice(0, 10);

describe("buildOpenSpec", () => {
  const st = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
  const f = "11111111-1111-4111-8111-111111111111";
  it("multiple with only the date is the whole day of the structure; single and recurring as before; errors", () => {
    const whole = buildOpenSpec({ kind: "multiple", fieldId: f, date: "2037-06-02" }, st);
    expect(whole).toMatchObject({ spec: { kind: "multiple", fieldId: f } });
    const spec = (whole as { spec: { from: Date; to: Date } }).spec;
    expect(spec.from).toEqual(slot(1, 14));
    expect(spec.to).toEqual(slot(1, 23));
    expect(buildOpenSpec({ kind: "multiple", fieldId: f, date: "2037-06-02", from_time: "18:30", to_time: "21:30" }, st)).toMatchObject({ spec: { kind: "multiple" } });
    expect(buildOpenSpec({ kind: "single", fieldId: f, date: "2037-06-02", time: "20:00" }, st)).toMatchObject({ spec: { kind: "single" } });
    expect(buildOpenSpec({ kind: "recurring", fieldId: f, weekdays: [2], from_time: "20:00", to_time: "21:30", period_from: "2037-06-01", period_to: "2037-07-01" }, st)).toMatchObject({ spec: { kind: "recurring" } });
    expect(buildOpenSpec({ kind: "multiple", fieldId: f }, st)).toHaveProperty("error");
    expect(buildOpenSpec({ kind: "single", fieldId: f }, st)).toHaveProperty("error");
    expect(buildOpenSpec({ kind: "multiple", date: "2037-06-02" }, st)).toHaveProperty("error");
  });
});

describe("registry and prompt", () => {
  it("the gestore has preview_open_slots and open_slots, and not the delegation tools; the prompt speaks of «Segna disponibile»", () => {
    const g = toolsForRole("gestore").map((t) => t.name);
    expect(g).toEqual(expect.arrayContaining(["preview_open_slots", "open_slots"]));
    for (const n of ["preview_delegation", "create_delegation", "revoke_delegation"]) expect(g).not.toContain(n);
    const p = toolsForRole("player").map((t) => t.name);
    expect(p).not.toContain("open_slots");
    const prompt = systemPrompt(brand, "gestore", { nowLabel: "domenica", calendarHint: "", userBlock: "", confirmationBlock: "", moveRequests: true });
    expect(prompt).toContain("preview_open_slots");
    expect(prompt).toContain("Segna disponibile");
    // le tre regole delle verifiche (fase 1) restano intere
    expect(prompt).toContain("la frase è la risposta NO: answer_check no con l’intervallo");
    expect(prompt).toContain("Per rispondere a una verifica (answer_check) usa solo quello che il gestore ha detto");
    expect(prompt).toContain("Se un'occupazione, un «no» con un intervallo, una chiusura o un «Segna disponibile» copre prenotazioni, lo strumento NON scrive");
    expect(prompt).toContain("L'esito dell'orario attuale è facoltativo e non lo chiedi mai");
    // la regola «Non esistono più deleghe…» nomina le parole vecchie per dire che non ci sono più: sparisce solo il vecchio vocabolario operativo
    // «deleg»/«affid» compaiono solo nella regola «Non esistono più deleghe…»
    const without = prompt.replace(/Non esistono più deleghe[^\n]*/, "");
    expect(without).not.toMatch(/deleg|affid/i);
    for (const stale of ["preview_delegation", "create_delegation", "revoke_delegation", "Deleghe e revoche", "Affidato", "Verificato", "Conferma delega"]) expect(prompt).not.toContain(stale);
  });
});

describe.skipIf(!hasDb)("«Segna disponibile» dall'agente (Trello #103, fase 4)", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    setOpenAIClient(null);
    await w.cleanup();
  });

  const convOf = async (key: string) => (await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key)))[0]!;
  const scopeOf = async (key: string) =>
    (await convOf(key)).scope as { agent: { proposals: Record<string, Record<string, unknown> & { id: string; kind: string; createdAt: string; previewToken?: string; bookings?: number }>; pending: Record<string, { command: string }> } };
  const proposalsOf = async (key: string, kind: string) => Object.values((await scopeOf(key)).agent.proposals).filter((p) => p.kind === kind);
  const patchScope = async (key: string, fn: (agent: { proposals: Record<string, Record<string, unknown>>; pending: Record<string, Record<string, unknown>> }) => void) => {
    const c = await convOf(key);
    const scope = c.scope as { agent: { proposals: Record<string, Record<string, unknown>>; pending: Record<string, Record<string, unknown>> } };
    fn(scope.agent);
    await db.update(schema.conversations).set({ scope: scope as never }).where(eq(schema.conversations.id, c.id));
  };
  const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
  const slotsOf = async (fieldId: string) => (await db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId))).sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
  const auditOpened = async (structureId: string) =>
    (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "slots.opened"))).filter((a) => (a.payload as { structureId?: string }).structureId === structureId);

  let day = 900;
  async function scene(channel: Channel, opts: { booked?: boolean } = {}) {
    const d = day++;
    const s = await w.structure();
    const f = await w.field(s.id);
    const booked = opts.booked ? await bookedSlot(w, s, f, slot(d, 21, 30)) : null;
    const key = `k-open-${randomUUID()}`;
    const turn = (input: Record<string, unknown>) => handleTurn({ userId: s.gestoreId, role: "gestore", channel, externalKey: key, input: input as never });
    const say = (text: string) => turn({ text });
    const click = (actionId: string) => turn({ actionId });
    const range = (from = "18:30", to = "21:30") => ({ kind: "multiple", field_id: f.id, date: dateOf(d), from_time: from, to_time: to });
    const propose = async (args: Record<string, unknown> = range()) => {
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "preview_open_slots", args }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "Apro?" };
        },
      ]);
      const r = await say("il campo è libero");
      return { r, out: out[0] as Record<string, unknown> };
    };
    const modelConfirm = async (extra: Record<string, unknown>, text = "sì, ma lascia stare la prenotazione") => {
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "open_slots", args: extra }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "Fatto." };
        },
      ]);
      const r = await say(text);
      return { r, out: out[0] as Record<string, unknown> };
    };
    const yes = (r: TurnResult) => (channel === "pwa" ? click(find(r, "Conferma disponibilità").id) : say("sì"));
    return { s, f, d, key, booked, turn, say, click, propose, modelConfirm, yes, range, bookingStatus: () => statusOf(booked!.b.id) };
  }

  it("cronologia PWA: dopo «Conferma disponibilità» i pulsanti della scheda spariscono, restano testo e bolla dell'utente", async () => {
    const x = await scene("pwa");
    const who = { id: x.s.gestoreId, role: "gestore" as const };
    // la cronologia legge la conversazione della PWA dell'utente (chiave = id utente), non quella a chiave casuale della scena
    const key = x.s.gestoreId;
    const turn = (input: Record<string, unknown>) => handleTurn({ userId: x.s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: input as never });
    fakeOpenAI([
      () => ({ calls: [{ name: "preview_open_slots", args: x.range() }] }),
      () => ({ text: "Apro?" }),
    ]);
    const r2 = await turn({ text: "il campo è libero" });
    const labelsIn = async () => (await chatHistory(who, {})).messages.flatMap((m) => m.widgets.flatMap(actionsOf)).map((a) => a.label);
    expect(await labelsIn()).toEqual(expect.arrayContaining(["Conferma disponibilità", "Annulla"]));
    await turn({ actionId: find(r2, "Conferma disponibilità").id });
    const h = await chatHistory(who, {});
    const labels = h.messages.flatMap((m) => m.widgets.flatMap(actionsOf)).map((a) => a.label);
    expect(labels).not.toContain("Conferma disponibilità");
    expect(labels).not.toContain("Annulla");
    expect(h.messages.some((m) => m.role === "user" && m.text === "Conferma disponibilità")).toBe(true);
    expect(h.messages.flatMap((m) => m.widgets).some((wd) => wd.type === "result_card")).toBe(true);
  });

  describe.each(["pwa", "whatsapp", "telegram"] as const)("su %s", (channel) => {
    it("1-2. la proposta non scrive nulla; il «sì» apre gli slot (Slot aperti), «no» non cambia nulla", async () => {
      const x = await scene(channel);
      const { r, out } = await x.propose();
      expect(out).toMatchObject({ status: "confirmation_requested", included: 2, overwrite: true });
      const texts = textsOf(r);
      expect(texts).toContain(x.f.name);
      expect(texts).toContain("2 slot da segnare disponibili");
      expect(texts).toContain(oc.bookable(2));
      expect(labelsOf(r)).toEqual(expect.arrayContaining(["Conferma disponibilità", "Annulla"]));
      const [p] = await proposalsOf(x.key, "open");
      expect(p).toMatchObject({ overwrite: true, bookings: 0 });
      expect(await slotsOf(x.f.id)).toHaveLength(0);

      const done = await x.yes(r);
      expect(textsOf(done)).toContain("Slot disponibili");
      const rows = await slotsOf(x.f.id);
      expect(rows.map((q) => q.state)).toEqual(["VERIFIED_FREE", "VERIFIED_FREE"]);
      const [audit] = await auditOpened(x.s.id);
      expect(audit!.payload).toMatchObject({ channel, overwrite: true, included: 2, perField: [{ fieldId: x.f.id, ranges: [{ from: slot(x.d, 18, 30).toISOString(), to: slot(x.d, 21, 30).toISOString() }] }] });
      expect(await db.select().from(schema.delegations).where(eq(schema.delegations.structureId, x.s.id))).toHaveLength(0);

      const y = await scene(channel);
      const proposed = await y.propose(y.range("20:00", "21:30"));
      expect(textsOf(proposed.r)).toContain(oc.bookable(1));
      const refused = channel === "pwa" ? await y.click(find(proposed.r, "Annulla").id) : await y.say("no");
      expect(refused.plainText).toContain(NO_CHANGE);
      expect(await slotsOf(y.f.id)).toHaveLength(0);
    });

    it("#110: le parole di prima («conferma apertura», «sì, apri») confermano ancora la scheda «Conferma disponibilità»", async () => {
      for (const text of ["conferma apertura", "sì, apri"]) {
        const x = await scene(channel);
        const { out } = await x.propose();
        const c = await x.modelConfirm({ proposal_id: out.proposal_id }, text);
        expect(c.out, text).not.toMatchObject({ status: "authorization_required" });
        expect((await slotsOf(x.f.id)).map((q) => q.state), text).toEqual(["VERIFIED_FREE", "VERIFIED_FREE"]);
      }
      // un pezzo dell'etichetta vecchia senza un sì non conferma, come per quella nuova
      const y = await scene(channel);
      const p = await y.propose();
      expect((await y.modelConfirm({ proposal_id: p.out.proposal_id }, "l'apertura")).out).toMatchObject({ status: "authorization_required" });
    });

    it("3. open_slots senza un «sì» visto dal codice, o nello stesso turno dell'anteprima: authorization_required", async () => {
      const x = await scene(channel);
      const { out } = await x.propose();
      const c = await x.modelConfirm({ proposal_id: out.proposal_id }, "boh, fai tu");
      expect(c.out).toMatchObject({ status: "authorization_required" });
      expect(await slotsOf(x.f.id)).toHaveLength(0);

      const y = await scene(channel);
      const o: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "preview_open_slots", args: y.range() }] }),
        (params) => ({ calls: [{ name: "open_slots", args: { proposal_id: toolOutput(params.input)!.proposal_id } }] }),
        (params) => {
          o.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      await y.say("il campo è libero");
      expect(o[0]).toMatchObject({ status: "authorization_required" });
      expect(await slotsOf(y.f.id)).toHaveLength(0);
    });

    it("4. sopra una chiusura e un'occupazione: gli slot scelti si aprono, il resto dell'evento resta, nessuna lista", async () => {
      const x = await scene(channel);
      await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(x.d, 17), to: slot(x.d, 21, 30), actor: gestoreActor(x.s.gestoreId) });
      // Trello #117: l'occupazione e' uno slot ancora di 4 ore e mezza: una fascia che ne taglia solo una parte non apre niente
      expect((await x.propose()).out).toMatchObject({ status: "nothing_to_open" });
      // la fascia che la contiene per intero la apre come un solo slot, senza lasciare resti dell'evento
      const { r, out } = await x.propose(x.range("17:00", "21:30"));
      expect(out).toMatchObject({ status: "confirmation_requested", included: 1 });
      expect(out.bookings_to_cancel).toBeUndefined();
      expect(textsOf(r).join("\n")).not.toContain("prenotazion");
      await x.yes(r);
      expect((await slotsOf(x.f.id)).filter((q) => q.state === "VERIFIED_FREE")).toHaveLength(1);
      expect((await eventsOf(x.f.id)).filter((e) => !e.releasedAt)).toEqual([]);

      const y = await scene(channel);
      await closeStructure({ structureId: y.s.id, ranges: [{ from: slot(y.d, 14), to: slot(y.d, 23) }], actor: gestoreActor(y.s.gestoreId) });
      const p2 = await y.propose(y.range("20:00", "21:30"));
      await y.yes(p2.r);
      expect((await slotsOf(y.f.id)).filter((q) => q.state === "VERIFIED_FREE").map((q) => q.startAt)).toEqual([slot(y.d, 20)]);
      expect((await eventsOf(y.f.id)).filter((e) => !e.releasedAt).length).toBeGreaterThan(0);
    });

    it("5. sopra una prenotazione: elenco con codice (T1), nulla scritto; «sì» la annulla con T3 e avviso al giocatore", async () => {
      const x = await scene(channel, { booked: true });
      const { r, out } = await x.propose(x.range("21:30", "23:00"));
      expect(out).toMatchObject({ status: "confirmation_requested", can_skip_booked: false, bookings_to_cancel: [{ code: x.booked!.b.code, field: x.f.name }] });
      const text = textsOf(r).join("\n");
      expect(text).toContain(`In questo orario c'è una prenotazione:\n#${x.booked!.b.code} · ${x.f.name} · `);
      expect(text).toContain("Se confermi la annullo e avviso il giocatore.");
      expect(text).not.toContain("Oppure dimmi di lasciar");
      expect(await x.bookingStatus()).toBe("BOOKED");
      const done = await x.yes(r);
      expect(textsOf(done)).toContain(T3_ONE);
      expect(await x.bookingStatus()).toBe("CANCELLED");
      const notice = (await db.select().from(schema.notificationsOutbox)).filter((n) => n.userId === x.booked!.p.id && n.kind === "player.conflict");
      expect(JSON.stringify(notice.map((n) => n.payload))).toContain("Decisione della struttura");
    });

    it("6-8. sì parziale letto dal modello: si apre il resto, la prenotazione resta (T5); solo lo slot prenotato → T6 e la proposta resta", async () => {
      const x = await scene(channel, { booked: true });
      const { out } = await x.propose(x.range("20:00", "23:00"));
      expect(out).toMatchObject({ can_skip_booked: true });
      const c = await x.modelConfirm({ proposal_id: out.proposal_id, skip_booked: true });
      expect(c.out).toMatchObject({ status: "done" });
      expect(textsOf(c.r)).toContain(T5_ONE);
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect((await slotsOf(x.f.id)).filter((q) => q.startAt.getTime() === slot(x.d, 20).getTime())[0]!.state).toBe("VERIFIED_FREE");

      const y = await scene(channel, { booked: true });
      const p2 = await y.propose(y.range("21:30", "23:00"));
      expect(p2.out.can_skip_booked).toBe(false);
      const c2 = await y.modelConfirm({ proposal_id: p2.out.proposal_id, skip_booked: true });
      expect(c2.out).toMatchObject({ status: "nothing_left", message: T6_ONE });
      expect(await y.bookingStatus()).toBe("BOOKED");
      expect(await proposalsOf(y.key, "open")).toHaveLength(1);
    });

    it("7. skip_booked nel turno della proposta, con una proposta senza prenotazioni o vecchia di 31 minuti: authorization_required", async () => {
      const x = await scene(channel, { booked: true });
      const { out } = await x.propose();
      await patchScope(x.key, (a) => Object.values(a.proposals).forEach((p) => (p.bookings = 0)));
      expect((await x.modelConfirm({ proposal_id: out.proposal_id, skip_booked: true })).out).toMatchObject({ status: "authorization_required" });
      await patchScope(x.key, (a) => Object.values(a.proposals).forEach((p) => ((p.bookings = 1), (p.createdAt = new Date(Date.now() - 31 * 60_000).toISOString()))));
      expect((await x.modelConfirm({ proposal_id: out.proposal_id, skip_booked: true })).out).toMatchObject({ status: "authorization_required" });
      expect(await x.bookingStatus()).toBe("BOOKED");
    });

    it("9. una prenotazione in più tra l'anteprima e il «sì»: nulla scritto, nuovo elenco con id nuovo, il vecchio è stale", async () => {
      const x = await scene(channel, { booked: true });
      const { r } = await x.propose(x.range("18:30", "23:00"));
      const [first] = await proposalsOf(x.key, "open");
      const added = await bookedSlot(w, x.s, x.f, slot(x.d, 18, 30));
      const again = await x.yes(r);
      const text = textsOf(again);
      expect(text.filter((t) => t === CHANGED)).toHaveLength(1);
      expect(text.some((t) => t.includes(`#${x.booked!.b.code}`) && t.includes(`#${added.b.code}`) && t.includes("ci sono 2 prenotazioni"))).toBe(true);
      const [next] = await proposalsOf(x.key, "open");
      expect(next!.id).not.toBe(first!.id);
      expect(await x.bookingStatus()).toBe("BOOKED");
      expect(await statusOf(added.b.id)).toBe("BOOKED");
      if (channel === "pwa") {
        const old = await x.click(find(r, "Conferma disponibilità").id);
        expect(old.plainText).toContain("Questa azione non è più disponibile.");
      }
      await x.yes(again);
      expect(await x.bookingStatus()).toBe("CANCELLED");
      expect(await statusOf(added.b.id)).toBe("CANCELLED");
    });

    it("10. tutto già aperto: «Nessuno slot da segnare disponibile.» senza proposta; orario fuori griglia: not_on_grid; solo la data = tutto il giorno", async () => {
      const x = await scene(channel);
      const first = await x.propose();
      await x.yes(first.r);
      const again = await x.propose();
      expect(again.out).toMatchObject({ status: "nothing_to_open" });
      expect(textsOf(again.r)).toContain("Nessuno slot da segnare disponibile.");
      expect(await proposalsOf(x.key, "open")).toHaveLength(0);

      const y = await scene(channel);
      const off = await y.propose({ kind: "single", field_id: y.f.id, date: dateOf(y.d), time: "18:00" });
      expect(off.out).toMatchObject({ status: "not_on_grid" });
      expect(off.r.messages.flatMap((m) => m.widgets).filter((wd) => wd.type === "result_card")).toHaveLength(0);

      const z = await scene(channel);
      const whole = await z.propose({ kind: "multiple", field_id: z.f.id, date: dateOf(z.d) });
      expect(whole.out).toMatchObject({ status: "confirmation_requested", included: 6 });
    });

    it("11. ricorrenza: non sovrascrive (occupato escluso e intatto), scheda con regola e conteggi, 401 giorni → errore; confermata apre", async () => {
      const x = await scene(channel);
      await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(x.d, 20), to: slot(x.d, 21, 30), actor: gestoreActor(x.s.gestoreId) });
      // un solo giorno, un giorno della settimana
      const wd = ((new Date(Date.UTC(2037, 5, 1 + x.d)).getUTCDay() + 6) % 7) + 1;
      const args = { kind: "recurring", field_id: x.f.id, weekdays: [wd], from_time: "18:30", to_time: "21:30", period_from: dateOf(x.d), period_to: dateOf(x.d) };
      const { r, out } = await x.propose(args);
      expect(out).toMatchObject({ status: "confirmation_requested", included: 1, excluded: 1, overwrite: false });
      const texts = textsOf(r);
      expect(texts).toContain(oc.toOpen(1));
      expect(texts).toContain(oc.excluded(1));
      expect(texts).toContain(oc.noRenew);
      expect(texts).toContain(oc.ruleLine(args as never));
      expect(texts).toContain(oc.bookable(1));
      expect(textsOf(r).join("\n")).not.toContain("incluso");
      await x.yes(r);
      expect((await slotsOf(x.f.id)).filter((q) => q.state === "VERIFIED_FREE").map((q) => q.startAt)).toEqual([slot(x.d, 18, 30)]);
      expect((await eventsOf(x.f.id)).filter((e) => !e.releasedAt)).toHaveLength(1);

      const y = await scene(channel);
      const long = await y.propose({ ...args, field_id: y.f.id, period_to: dateOf(y.d + 401) });
      expect(long.out).toMatchObject({ status: "period_too_long" });
      expect(textsOf(long.r)).toContain("Scegli un periodo di 400 giorni al massimo.");
      expect(await proposalsOf(y.key, "open")).toHaveLength(0);
    });

    it("12. proposta «delega» salvata prima del rilascio: il modello con il vecchio id non apre nulla, ne nasce una «Segna aperto» nuova", async () => {
      const x = await scene(channel);
      await x.propose();
      const args = { kind: "multiple", field_id: x.f.id, fieldId: x.f.id, date: dateOf(x.d), from_time: "18:30", to_time: "21:30" };
      await patchScope(x.key, (a) => {
        a.proposals = { old1: { kind: "delegation", id: "old1", structureId: x.s.id, spec: args, createdAt: new Date().toISOString() } };
        a.pending = {};
      });
      const o: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "open_slots", args: { proposal_id: "old1" } }] }),
        (params) => {
          o.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      await x.say("procedi con l'apertura");
      expect(o[0]).toMatchObject({ status: "confirmation_requested" });
      expect(await slotsOf(x.f.id)).toHaveLength(0);
      const scope = await scopeOf(x.key);
      expect(scope.agent.proposals.old1).toBeUndefined();
      expect(Object.values(scope.agent.proposals).filter((p) => p.kind === "open")).toHaveLength(1);
    });
  });

  it("skip_booked su un tocco (app): authorization_required, la prenotazione resta e nulla si apre", async () => {
    const x = await scene("pwa", { booked: true });
    const { out } = await x.propose(x.range("20:00", "23:00"));
    const o: unknown[] = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "open_slots", args: { proposal_id: out.proposal_id, skip_booked: true } }] }),
      (params) => {
        o.push(toolOutput(params.input));
        return { text: "ok" };
      },
    ]);
    await x.turn({ tap: { label: "Lascia le prenotazioni" } });
    expect(o[0]).toMatchObject({ status: "authorization_required" });
    expect(await x.bookingStatus()).toBe("BOOKED");
    expect((await slotsOf(x.f.id)).filter((q) => q.state === "VERIFIED_FREE" && q.startAt.getTime() === slot(x.d, 20).getTime())).toHaveLength(0);
  });

  describe("WhatsApp: tutto il flusso e' fatto di risposte nella sessione, mai un modello", () => {
    const waText = (from: string, body: string) =>
      request(app)
        .post("/webhooks/telnyx-whatsapp")
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ data: { event_type: "whatsapp.messages", id: randomUUID(), payload: { messages: [{ id: randomUUID(), from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }] } } }));

    it("proposta con una prenotazione, «sì» scritto: solo testo, la prenotazione si annulla e gli slot si aprono", async () => {
      const x = await scene("whatsapp", { booked: true });
      const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
      await db.insert(schema.channelLinks).values({ userId: x.s.gestoreId, provider: "whatsapp", externalUserId: phone });
      sent.whatsapp.length = 0;
      sent.whatsappTemplates.length = 0;
      fakeOpenAI([() => ({ calls: [{ name: "preview_open_slots", args: x.range("20:00", "23:00") }] }), () => ({ text: "Ecco." })]);
      await waText(phone, "il campo è libero dalle 20 alle 23");
      await vi.waitFor(() => expect(sent.whatsapp.some((m) => m.text.includes("c'è una prenotazione"))).toBe(true), { timeout: 5000, interval: 25 });
      expect(await x.bookingStatus()).toBe("BOOKED");
      fakeOpenAI([]);
      await waText(phone, "sì");
      await vi.waitFor(async () => expect(await x.bookingStatus()).toBe("CANCELLED"), { timeout: 5000, interval: 25 });
      expect((await slotsOf(x.f.id)).some((q) => q.state === "VERIFIED_FREE")).toBe(true);
      expect(sent.whatsappTemplates).toHaveLength(0);
    });
  });

  describe("pulsanti salvati prima del rilascio (app)", () => {
    const seedButton = async (x: Awaited<ReturnType<typeof scene>>, proposal: Record<string, unknown>, command: string) => {
      await x.propose();
      await patchScope(x.key, (a) => {
        a.proposals = { [String(proposal.id)]: proposal };
        a.pending = { oldbtn: { command, args: { proposalId: proposal.id }, createdAt: new Date().toISOString(), yes: true, label: "Conferma" } };
      });
    };
    it("12. «Conferma delega» non apre nulla: la proposta vecchia sparisce e la scheda nuova chiede di nuovo; un secondo «sì» apre", async () => {
      const x = await scene("pwa");
      const args = { kind: "multiple", field_id: x.f.id, fieldId: x.f.id, date: dateOf(x.d), from_time: "18:30", to_time: "21:30" };
      await seedButton(x, { kind: "delegation", id: "old1", structureId: x.s.id, spec: args, createdAt: new Date().toISOString() }, "delegation_confirm");
      const r = await x.click("oldbtn");
      expect(await slotsOf(x.f.id)).toHaveLength(0);
      expect(labelsOf(r)).toContain("Conferma disponibilità");
      expect(textsOf(r)).toContain("2 slot da segnare disponibili");
      const scope = await scopeOf(x.key);
      expect(scope.agent.proposals.old1).toBeUndefined();
      await x.click(find(r, "Conferma disponibilità").id);
      expect((await slotsOf(x.f.id)).filter((q) => q.state === "VERIFIED_FREE")).toHaveLength(2);
    });

    it("13. «Conferma revoca»: «Questa azione non c'è più…», nulla scritto, proposta tolta", async () => {
      const x = await scene("pwa");
      await seedButton(x, { kind: "revoke", id: "rev1", delegationId: randomUUID(), createdAt: new Date().toISOString() }, "delegation_revoke_confirm");
      const r = await x.click("oldbtn");
      expect(r.plainText).toContain("Questa azione non c'è più. Per fermare le prenotazioni su uno slot, registra un'occupazione esterna o chiudilo.");
      expect((await scopeOf(x.key)).agent.proposals.rev1).toBeUndefined();
      expect(await slotsOf(x.f.id)).toHaveLength(0);
    });
  });
});

describe.skipIf(!hasDb)("liberare e riaprire dall'agente apre gli slot (Trello #103, fase 4)", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
    resetConfig();
  });
  afterAll(async () => {
    setOpenAIClient(null);
    await w.cleanup();
  });
  const WARNING = openCopy(brand).releaseWarning;
  const slotsOf = async (fieldId: string) => (await db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId))).sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const open = async (fieldId: string) => (await slotsOf(fieldId)).filter((q) => q.state === "VERIFIED_FREE").map((q) => q.startAt.getTime());
  let day = 1100;

  async function release(args: Record<string, unknown>, seed: (s: { id: string; gestoreId: string }, f: { id: string }, d: number) => Promise<void>) {
    const d = day++;
    const s = await w.structure();
    const f = await w.field(s.id);
    await seed(s, f, d);
    const key = `k-rel-${randomUUID()}`;
    const turn = (input: Record<string, unknown>) => handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: input as never });
    fakeOpenAI([() => ({ calls: [{ name: "remove_external_event", args: { ...args, date: dateOf(d), field_id: f.id } }] }), () => ({ text: "Quale?" })]);
    const r1 = await turn({ text: "libera il campo" });
    return { s, f, d, key, turn, r1 };
  }

  it("occupazione: la scheda porta l'avviso C12; «Libera questo evento» apre gli slot interi (Campo di nuovo libero); coperti a metà → «Evento liberato»", async () => {
    const x = await release({}, async (s, f, d) => {
      await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(d, 18, 30), to: slot(d, 20), actor: gestoreActor(s.gestoreId) });
    });
    expect(textsOf(x.r1)).toContain(WARNING);
    const r2 = await x.turn({ actionId: find(x.r1, "Libera questo evento").id });
    expect(textsOf(r2)).toContain("Campo di nuovo disponibile");
    expect(await open(x.f.id)).toEqual([slot(x.d, 18, 30).getTime()]);

    const y = await release({}, async (s, f, d) => {
      await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(d, 18, 45), to: slot(d, 19, 15), actor: gestoreActor(s.gestoreId) });
    });
    const r3 = await y.turn({ actionId: find(y.r1, "Libera questo evento").id });
    expect(textsOf(r3)).toContain("Evento liberato");
    // si scrive la riga del pezzo liberato (18:45-19:15), ma nessuno slot della griglia e' interamente coperto: niente slot aperti
    expect(await open(y.f.id)).toEqual([slot(y.d, 18, 45).getTime()]);
    const cal = await getCalendar(y.s.id, y.f.id, slot(y.d, 14), slot(y.d, 23));
    expect(cal.slots.filter((q) => q.state === "VERIFIED_FREE")).toEqual([]);
  });

  it("chiusura di un campo e di tutta la struttura: «Rendi disponibile il campo» e «Rendi disponibile la struttura» aprono gli slot", async () => {
    const x = await release({}, async (s, f, d) => {
      await w.field(s.id); // con un solo campo una chiusura vale per tutta la struttura
      await db.insert(schema.externalEvents).values({ structureId: s.id, fieldId: f.id, startAt: slot(d, 15, 30), endAt: slot(d, 18, 30), kind: "closed", source: "check_no", note: "closure" });
    });
    const r2 = await x.turn({ actionId: find(x.r1, "Rendi disponibile il campo").id });
    expect(textsOf(r2)).toContain("Campo di nuovo disponibile");
    expect((await open(x.f.id)).length).toBeGreaterThan(0);

    const y = await release({}, async (s, _f, d) => {
      await closeStructure({ structureId: s.id, ranges: [{ from: slot(d, 14), to: slot(d, 23) }], actor: gestoreActor(s.gestoreId) });
    });
    const r3 = await y.turn({ actionId: find(y.r1, "Rendi disponibile la struttura").id });
    expect(textsOf(r3)).toContain("Struttura di nuovo disponibile");
    // una riga sola per il pezzo liberato (tutto il giorno, 14:00-23:00): i sei slot della griglia sono aperti per copertura
    expect(await open(y.f.id)).toEqual([slot(y.d, 14).getTime()]);
    const cal = await getCalendar(y.s.id, y.f.id, slot(y.d, 14), slot(y.d, 23));
    expect(cal.slots.filter((q) => q.state === "VERIFIED_FREE")).toHaveLength(6);
  });

  it("un pulsante salvato prima del rilascio (senza `open`) libera senza aprire: gli slot restano da verificare", async () => {
    const x = await release({}, async (s, f, d) => {
      await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(d, 18, 30), to: slot(d, 20), actor: gestoreActor(s.gestoreId) });
    });
    const [ev] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, x.f.id));
    const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, x.key));
    const scope = c!.scope as { agent: { pending: Record<string, unknown> } };
    scope.agent.pending = { oldrel: { command: "external_release", args: { eventId: ev!.id }, createdAt: new Date().toISOString(), yes: true, label: "Libera questo evento" } };
    await db.update(schema.conversations).set({ scope: scope as never }).where(eq(schema.conversations.id, c!.id));
    const r = await x.turn({ actionId: "oldrel" });
    expect(textsOf(r)).toContain("Campo di nuovo disponibile");
    expect(await open(x.f.id)).toEqual([]);
  });

  it("free_slots_query: lo slot aperto si legge «✓ Aperto», anche una riga DELEGATED_FREE inserita a mano; mai «Verificato» né «Affidato»", async () => {
    const d = day++;
    const s = await w.structure();
    const f = await w.field(s.id);
    await db.insert(schema.slotStates).values([
      { fieldId: f.id, startAt: slot(d, 18, 30), endAt: slot(d, 20), state: "VERIFIED_FREE", source: "opened" },
      { fieldId: f.id, startAt: slot(d, 20), endAt: slot(d, 21, 30), state: "DELEGATED_FREE", source: "delegation" },
    ] as never);
    let out: Array<{ slots: Array<{ time: string; label: string }> }> = [];
    fakeOpenAI([
      () => ({ calls: [{ name: "free_slots_query", args: { date: dateOf(d), from_time: "18:30", to_time: "21:30", field_id: f.id } }] }),
      (params) => {
        out = toolOutput(params.input) as never;
        return { text: "Ecco." };
      },
    ]);
    const r = await handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: `k-fs-${randomUUID()}`, input: { text: "com'è il campo?" } as never });
    expect(out[0]!.slots.map((q) => q.label)).toEqual(["Disponibile", "Disponibile"]);
    const rows = r.messages.flatMap((m) => m.widgets).find((x) => x.type === "rows") as Extract<ChatWidget, { type: "rows" }>;
    expect(rows.rows.map((q) => q.title)).toEqual(["✓ Disponibile", "✓ Disponibile"]);
  });
});

afterAll(async () => {
  if (hasDb) await closeDb();
});

describe("OpenCopy", () => {
  it("testi approvati, con il nome dell'agente da brand", () => {
    expect(oc.count(2)).toBe("2 slot da segnare disponibili");
    expect(oc.count(1)).toBe("1 slot da segnare disponibile");
    expect(oc.done(1)).toBe("Slot disponibile");
    expect(oc.done(2)).toBe("Slot disponibili");
    expect(oc.toOpen(3)).toBe("Slot da segnare disponibili: 3");
    expect(oc.excluded(4)).toBe("Esclusi: 4 · Già disponibili, occupati, chiusi o prenotati: nessuna modifica");
    expect(oc.noRenew).toBe("La ricorrenza non si rinnova da sola e non si annulla in blocco.");
    expect(oc.ruleLine({ weekdays: [4, 2], from_time: "18:00", to_time: "21:00", period_from: "2026-12-09", period_to: "2027-02-28" })).toBe("mar, gio · 18:00–21:00 · dal 9 dic al 28 feb 2027");
    expect(oc.releaseWarning).toBe(`Gli slot liberati per intero diventano disponibili: ${brand.agentNameMid} può prenotarli subito. Quelli coperti solo in parte restano da verificare.`);
  });
});
