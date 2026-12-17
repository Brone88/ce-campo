/** Trello #126 (D52): the chat tool answer_check with free_* (another interval the gestore says is free), also through the «no» proposal. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { World, bookedSlot, checkFor, closeDb, db, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./helpers";
import { handleTurn } from "../../src/agent";
import { setOpenAIClient } from "../../src/metering/providers/openai";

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


describe.skipIf(!hasDb)("answer_check with another free interval (Trello #126)", () => {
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

  let day = 1100;
  /** Open hours 00:00-00:00: the structure's own hours would leave the night out of every free interval. */
  const openAllDay = (structureId: string) => db.update(schema.structures).set({ openingTime: "00:00", closingTime: "00:00" }).where(eq(schema.structures.id, structureId));
  const legsOf = (searchId: string) => db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, searchId));

  /** `fieldCount` fields of the format; a player waiting for 20:00 on the first; optionally a booking at 21:30 on it (a «no» 18:00-23:00 covers it). */
  async function scene(fieldCount: 1 | 2, withBooking = false, at: [number, number] = [20, 0], allDay = false) {
    const d = day++;
    const s = await w.structure();
    // (D65) a search starting at 23:00 needs the start inside the opening window
    if (allDay) await openAllDay(s.id);
    const f = await w.field(s.id);
    const g = fieldCount === 2 ? await w.field(s.id) : undefined;
    const booked = withBooking ? await bookedSlot(w, s, f, slot(d, 21, 30)) : undefined;
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const sr = await search(p.id, slot(d, ...at), { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
    const check = (await checkFor(f.id, slot(d, ...at)))!;
    const key = `k-${check.id}`;
    const say = (text: string) => handleTurn({ userId: s.gestoreId, role: "gestore", channel: "pwa", externalKey: key, input: { text } });
    const call = async (args: Record<string, unknown>, text = "no, occupato") => {
      const out: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "answer_check", args: { check_id: check.id, answer: "no", busy_from_time: `${String(at[0]).padStart(2, "0")}:00`, busy_to_time: "21:30", reason: "external", ...args } }] }),
        (params) => {
          out.push(toolOutput(params.input));
          return { text: "ok" };
        },
      ]);
      const r = await say(text);
      return { r, out: out[0] as Record<string, unknown> };
    };
    const row = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
    const alt = async () => (await legsOf(sr.id)).filter((l) => l.alternativeTo != null);
    return { d, s, f, g, booked, check, key, call, say, row, alt };
  }

  it("one field of the format: no field needed, the result says what was marked free, the waiting search gets the option", async () => {
    const x = await scene(1);
    const { out } = await x.call({ free_from_time: "17:00", free_to_time: "18:30" });
    expect(out).toMatchObject({ status: "applied", ok: true, free: { fields: [x.f.name], from: "17:00", to: "18:30", opened: true, full: true, offered_searches: 1 } });
    expect((await x.row()).status).toBe("ANSWERED");
    const alt = await x.alt();
    expect(alt).toHaveLength(1);
    expect(+alt[0]!.startAt).toBe(+slot(x.d, 17));
  });

  it("free interval without a reason: the requested time is recorded as «other»; without a free interval the default stays «external»", async () => {
    const x = await scene(1);
    const { out } = await x.call({ reason: undefined, free_from_time: "17:00", free_to_time: "18:30" });
    expect(out).toMatchObject({ status: "applied", ok: true });
    expect((await x.row()).reason).toBe("other");
    const y = await scene(1);
    const plain = await y.call({ reason: undefined });
    expect(plain.out).toMatchObject({ status: "applied", ok: true });
    expect((await y.row()).reason).toBe("external");
    const z = await scene(1);
    await z.call({ reason: "closure", free_from_time: "17:00", free_to_time: "18:30" });
    expect((await z.row()).reason).toBe("closure");
  });

  it("several fields without a choice: asks which, writes nothing; with free_field_id or free_all_fields it writes", async () => {
    const x = await scene(2);
    const { out } = await x.call({ free_from_time: "17:00", free_to_time: "18:30" });
    expect(out).toMatchObject({ status: "free_field_needed", all: "tutti" });
    expect((out.fields as Array<{ field_id: string; name: string }>).map((f) => f.name).sort()).toEqual([x.f.name, x.g!.name].sort());
    expect((await x.row()).status).toBe("CHECKING");
    expect(await x.alt()).toHaveLength(0);
    const one = await x.call({ free_from_time: "17:00", free_to_time: "18:30", free_field_id: x.g!.id });
    expect(one.out).toMatchObject({ status: "applied", free: { fields: [x.g!.name], opened: true } });
    const y = await scene(2);
    const all = await y.call({ free_from_time: "17:00", free_to_time: "18:30", free_all_fields: true });
    expect(all.out).toMatchObject({ status: "applied", free: { opened: true } });
    expect((all.out.free as { fields: string[] }).fields.sort()).toEqual([y.f.name, y.g!.name].sort());
  });

  it("a field of another format or another structure is refused, nothing written", async () => {
    const x = await scene(1);
    const seven = await w.field(x.s.id, { type: 7 });
    const other = await w.field((await w.structure()).id);
    for (const id of [seven.id, other.id]) {
      const { out } = await x.call({ free_from_time: "17:00", free_to_time: "18:30", free_field_id: id });
      expect(out).toMatchObject({ status: "free_field_invalid" });
    }
    expect((await x.row()).status).toBe("CHECKING");
  });

  it.each([
    ["free_half_hour", { free_from_time: "17:10", free_to_time: "18:30" }],
    ["free_overlaps_busy", { busy_to_time: "22:00", free_from_time: "21:00", free_to_time: "22:30" }],
    ["free_unclear", { free_from_time: "17:00" }],
    ["free_unclear", { free_from_time: "17:00", free_to_time: "17:00" }],
  ])("%s: the model gets the code and a hint, nothing is written", async (status, extra) => {
    const x = await scene(1);
    const { out } = await x.call(extra);
    expect(out.status).toBe(status);
    expect(String(out.hint).length).toBeGreaterThan(0);
    expect((await x.row()).status).toBe("CHECKING");
    expect(await x.alt()).toHaveLength(0);
  });

  it("free_* with a «yes» is ignored", async () => {
    const x = await scene(1);
    const out: unknown[] = [];
    fakeOpenAI([() => ({ calls: [{ name: "answer_check", args: { check_id: x.check.id, answer: "yes", free_from_time: "17:00", free_to_time: "18:30" } }] }), (p) => (out.push(toolOutput(p.input)), { text: "ok" })]);
    await x.say("sì");
    expect((out[0] as { free?: unknown }).free).toBeUndefined();
    expect(await x.alt()).toHaveLength(0);
  });

  it("a «no» over a booking: the proposal keeps the free interval and the confirmation writes it (full and partial)", async () => {
    for (const partial of [false, true]) {
      const x = await scene(1, true);
      const { out } = await x.call({ busy_from_time: "18:00", busy_to_time: "23:00", free_from_time: "16:00", free_to_time: "17:30" });
      expect(out).toMatchObject({ status: "confirmation_requested" });
      const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, x.key));
      const [p] = Object.values((c!.scope as { agent: { proposals: Record<string, { kind: string; freeSlot?: { fieldIds: string[]; from: string; to: string } }> } }).agent.proposals).filter((q) => q.kind === "check_no");
      expect(p!.freeSlot).toEqual({ fieldIds: [x.f.id], from: slot(x.d, 16).toISOString(), to: slot(x.d, 17, 30).toISOString() });
      expect(await x.alt()).toHaveLength(0);
      // the model confirms on a later typed turn (partial: «leave the booking»; full: the typed «sì» is the answer)
      const done: unknown[] = [];
      fakeOpenAI([
        () => ({ calls: [{ name: "answer_check", args: { check_id: x.check.id, answer: "no", proposal_id: out.proposal_id, ...(partial ? { skip_booked: true } : {}) } }] }),
        (params) => (done.push(toolOutput(params.input)), { text: "ok" }),
      ]);
      await x.say(partial ? "sì, ma salta la prenotazione" : "sì");
      expect(done[0]).toMatchObject({ status: "done", free: { fields: [x.f.name], from: "16:00", to: "17:30", opened: true } });
      expect((await x.row()).status).toBe("ANSWERED");
      const alt = await x.alt();
      expect(alt).toHaveLength(1);
      expect(+alt[0]!.startAt).toBe(+slot(x.d, 16));
    }
  });

  it("free times without the busy interval: no picker, the busy interval is the checked slot, the free interval is kept", async () => {
    const x = await scene(1);
    const { out, r } = await x.call({ busy_from_time: undefined, busy_to_time: undefined, free_from_time: "17:00", free_to_time: "18:30" });
    expect(out).toMatchObject({ status: "applied", ok: true, free: { opened: true, from: "17:00", to: "18:30" } });
    expect(r.messages.some((m) => m.widgets.some((wd) => wd.type === "interval_picker"))).toBe(false);
    expect(await x.row()).toMatchObject({ status: "ANSWERED", answer: "no", occupiedFrom: slot(x.d, 20), occupiedTo: slot(x.d, 21, 30) });
    expect(await x.alt()).toHaveLength(1);
  });

  it("free times overlapping the requested slot, no busy_* given: accepted (only covering it is refused); an explicit overlapping busy_* stays free_overlaps_busy", async () => {
    const x = await scene(1);
    const { out } = await x.call({ busy_from_time: undefined, busy_to_time: undefined, free_from_time: "20:30", free_to_time: "22:00" });
    expect(out).toMatchObject({ status: "applied", ok: true, free: { opened: true, from: "20:30", to: "22:00" } });
    expect(await x.row()).toMatchObject({ status: "ANSWERED", answer: "no", occupiedFrom: slot(x.d, 20), occupiedTo: slot(x.d, 20, 30) });
    expect(await x.alt()).toHaveLength(1);
    const y = await scene(1);
    const covered = await y.call({ busy_from_time: undefined, busy_to_time: undefined, free_from_time: "19:30", free_to_time: "22:00" });
    expect(covered.out.status).toBe("free_covers_slot");
    // explicit busy_* equal to the requested slot: same as giving none (parity with the portal)
    const same = await y.call({ busy_from_time: "20:00", busy_to_time: "21:30", free_from_time: "19:30", free_to_time: "22:00" });
    expect(same.out.status).toBe("free_covers_slot");
    // explicit busy_* different from the requested slot and touching the free interval: still refused
    const explicit = await y.call({ busy_to_time: "22:00", free_from_time: "20:30", free_to_time: "22:00" });
    expect(explicit.out.status).toBe("free_overlaps_busy");
    expect((await y.row()).status).toBe("CHECKING");
  });

  it("free_field_id or free_all_fields without times: free_unclear, nothing written", async () => {
    const x = await scene(2);
    for (const extra of [{ free_field_id: x.g!.id }, { free_all_fields: true }]) {
      expect((await x.call(extra)).out).toMatchObject({ status: "free_unclear" });
    }
    expect((await x.row()).status).toBe("CHECKING");
  });

  it("a check crossing midnight: busy 23:00-00:30 and free 00:30-02:00 on the day after", async () => {
    const x = await scene(1, false, [23, 0], true);
    const { out } = await x.call({ busy_from_time: "23:00", busy_to_time: "00:30", free_from_time: "00:30", free_to_time: "02:00" });
    expect(out).toMatchObject({ status: "applied", free: { from: "00:30", to: "02:00", opened: true } });
    // (D65) the «no» busies only up to the day's closing (00:00), not the 00:30 tail the day after
    expect(await x.row()).toMatchObject({ occupiedFrom: slot(x.d, 23), occupiedTo: slot(x.d + 1, 0) });
    const alt = await x.alt();
    expect(alt).toHaveLength(1);
    expect(+alt[0]!.startAt).toBe(+slot(x.d + 1, 0, 30));
  });

  it("an interval already over is free_past, nothing written", async () => {
    const x = await scene(1, false, [23, 0], true);
    vi.useFakeTimers({ toFake: ["Date"], now: slot(x.d, 21) });
    try {
      const { out } = await x.call({ busy_from_time: "23:00", busy_to_time: "00:30", free_from_time: "19:00", free_to_time: "20:30" });
      expect(out.status).toBe("free_past");
    } finally {
      vi.useRealTimers();
    }
    expect((await x.row()).status).toBe("CHECKING");
  });

  it("the bookings change after the proposal: the re-proposal keeps the free interval; with none left the retry writes it", async () => {
    const free = { free_from_time: "16:00", free_to_time: "17:30" };
    const freeOf = async (key: string) => {
      const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.externalKey, key));
      return Object.values((c!.scope as { agent: { proposals: Record<string, { kind: string; freeSlot?: unknown }> } }).agent.proposals).filter((q) => q.kind === "check_no").map((q) => q.freeSlot);
    };
    const confirm = async (x: Awaited<ReturnType<typeof scene>>, proposalId: unknown) => {
      const o: unknown[] = [];
      fakeOpenAI([() => ({ calls: [{ name: "answer_check", args: { check_id: x.check.id, answer: "no", proposal_id: proposalId } }] }), (pr) => (o.push(toolOutput(pr.input)), { text: "ok" })]);
      await x.say("sì");
      return o[0] as Record<string, unknown>;
    };
    // another booking appears: the confirmation is re-proposed with the same free interval
    const x = await scene(1, true);
    const first = (await x.call({ busy_from_time: "18:00", busy_to_time: "23:00", ...free })).out;
    const [expected] = await freeOf(x.key);
    await bookedSlot(w, x.s, x.f, slot(x.d, 18));
    const re = await confirm(x, first.proposal_id);
    expect(re.status).toBe("preview_changed");
    expect(await freeOf(x.key)).toEqual([expected]);
    expect(await x.alt()).toHaveLength(0);
    // the bookings are gone: the retry goes through with the free interval
    const y = await scene(1, true);
    const p = (await y.call({ busy_from_time: "18:00", busy_to_time: "23:00", ...free })).out;
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, y.booked!.b.id));
    const done = await confirm(y, p.proposal_id);
    expect(done).toMatchObject({ status: "done", free: { opened: true, from: "16:00", to: "17:30" } });
    expect(await y.alt()).toHaveLength(1);
  });
});
