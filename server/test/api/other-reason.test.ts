/** Trello #125 (D56): il motivo «Altro» di un'occupazione. Lo scrive solo la risposta «no», lo legge chiunque cerchi quell'orario. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCheck, getSearch, openSlots, recordExternalEvent, removeExternalEvent } from "../../src/domain";
import { schema } from "../../src/db/client";
import { bookedSlot, checkFor, gestoreActor, migrateOnce, plus, search, slot } from "../domain/helpers";
import { World, as, closeDb, db } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
const activeOf = async (fieldId: string) => (await eventsOf(fieldId)).filter((e) => !e.releasedAt);

type Cand = { structureId: string; availability: string | null; closedReason: string | null; unavailableReason?: string | null };
/** L'anteprima di una ricerca nuova sullo stesso orario, come la legge un altro giocatore. */
async function previewOf(s: { id: string }, fieldIds: string[], start: Date): Promise<Cand> {
  const p = await w.player({ order: fieldIds, radiusKm: 48 });
  const body = (await as(p.id).post("/api/searches/preview").send({ startAt: start.toISOString() })).body;
  return body.candidates.find((c: Cand) => c.structureId === s.id);
}

/** Un'occupazione attiva scritta a mano (solo per provare la lettura): con o senza `publicNote`. */
const insertBusy = (s: { id: string }, fieldId: string, start: Date, publicNote: string | null, extra: Partial<typeof schema.externalEvents.$inferInsert> = {}) =>
  db.insert(schema.externalEvents).values({ structureId: s.id, fieldId, startAt: start, endAt: plus(start, 90), kind: "busy", source: "check_no", note: publicNote, publicNote, ...extra });

describe("«Altro»: scrittura (answerCheck)", () => {
  it("other con nota: note e public_note; senza nota: entrambe null; maintenance vecchio: «Manutenzione»; external e closure: public_note null", async () => {
    const s = await w.structure();
    const cases = [
      { reason: "other", note: "  Lavori al campo ", want: { note: "Lavori al campo", publicNote: "Lavori al campo" } },
      { reason: "other", note: "   ", want: { note: null, publicNote: null } },
      { reason: "other", note: undefined, want: { note: null, publicNote: null } },
      { reason: "maintenance", note: undefined, want: { note: "Manutenzione", publicNote: "Manutenzione" } },
      { reason: "maintenance", note: "Lavori al manto", want: { note: "Lavori al manto", publicNote: "Lavori al manto" } },
      { reason: "external", note: "Torneo", want: { note: null, publicNote: null } },
      { reason: "closure", note: "Ferie", want: { note: "Ferie", publicNote: null } },
    ] as const;
    for (const [i, c] of cases.entries()) {
      const f = await w.field(s.id);
      const p = await w.player({ order: [f.id], radiusKm: 48 });
      const start = slot(600 + i);
      await search(p.id, start);
      const chk = (await checkFor(f.id, start))!;
      expect((await answerCheck({ checkId: chk.id, answer: "no", reason: c.reason, note: c.note, actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
      expect((await eventsOf(f.id))[0], `${c.reason} ${c.note}`).toMatchObject(c.want);
      // la verifica salva solo il motivo, mai la nota; il vecchio codice vale other
      const [row] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, chk.id));
      expect(row!.reason).toBe(c.reason === "maintenance" ? "other" : c.reason);
    }
  });

  it("il portale passa «Altro» con la nota (POST /checks/:id/answer)", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(610);
    await search(p.id, start);
    const chk = (await checkFor(f.id, start))!;
    const r = await as(s.gestoreId).post(`/api/gestore/checks/${chk.id}/answer`).send({ answer: "no", reason: "other", note: " Lavori al campo ", ifUnanswered: true, ifUnbooked: true });
    expect(r.status).toBe(200);
    expect((await eventsOf(f.id))[0]).toMatchObject({ kind: "busy", note: "Lavori al campo", publicNote: "Lavori al campo" });
  });

  it("D43: «Altro» sopra una prenotazione la annulla con la nota come motivo; senza nota l'etichetta standard, mai «Altro»", async () => {
    for (const note of ["Lavori al campo", undefined]) {
      const s = await w.structure();
      const f = await w.field(s.id);
      const booked = await bookedSlot(w, s, f, slot(620, 21, 30));
      const p = await w.player({ order: [f.id], radiusKm: 48 });
      const start = slot(620, 19);
      await search(p.id, start);
      const chk = (await checkFor(f.id, start))!;
      const r = await answerCheck({ checkId: chk.id, answer: "no", reason: "other", note, busyFrom: start, busyTo: slot(620, 23), actor: gestoreActor(s.gestoreId) });
      expect(r.status).toBe("applied");
      const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, booked.b.id));
      expect(cf).toMatchObject({ reasonCode: "already_busy" });
      expect(cf!.details ?? null).toBe(note ?? null);
    }
  });
});

describe("«Altro»: lettura (ricerca, anteprima)", () => {
  it("la ricerca che aspettava la risposta, una ricerca nuova e l'anteprima vedono il motivo", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const waiting = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(630);
    const sr = await search(waiting.id, start);
    const chk = (await checkFor(f.id, start))!;
    await answerCheck({ checkId: chk.id, answer: "no", reason: "other", note: "Lavori al campo", actor: gestoreActor(s.gestoreId) });

    const seen = (await getSearch(sr.id))!.options.find((o) => o.structureId === s.id)!;
    expect(seen).toMatchObject({ state: "unavailable", unavailableReason: "Lavori al campo", closedReason: null });
    expect(seen.outcome).not.toBe("closed");
    // la risposta dell'API passa il campo (il contratto lo accetta)
    const viaApi = (await as(waiting.id).get(`/api/searches/${sr.id}`).expect(200)).body;
    expect(viaApi.search.options.find((o: { structureId: string }) => o.structureId === s.id)).toMatchObject({ unavailableReason: "Lavori al campo" });

    // anteprima («Prima di partire»), anche nella lista delle strutture incluse
    const cand = await previewOf(s, [f.id], start);
    expect(cand).toMatchObject({ availability: "unavailable", unavailableReason: "Lavori al campo" });
    const p2 = await w.player({ order: [f.id], radiusKm: 48 });
    const body = (await as(p2.id).post("/api/searches/preview").send({ startAt: start.toISOString() })).body;
    expect(body.list.find((x: Cand) => x.structureId === s.id)).toMatchObject({ availability: "unavailable", unavailableReason: "Lavori al campo" });

    // una ricerca nuova dello stesso orario lo vede come la prima
    const p3 = await w.player({ order: [f.id], radiusKm: 48 });
    const fresh = (await getSearch((await search(p3.id, start)).id))!.options.find((o) => o.structureId === s.id)!;
    expect(fresh).toMatchObject({ state: "external", unavailableReason: "Lavori al campo" });
  });

  it("una struttura con due campi occupati dallo stesso «Altro»: la ricerca legge un solo motivo sull'opzione unica", async () => {
    const s = await w.structure();
    const a = await w.field(s.id);
    const b = await w.field(s.id);
    const p = await w.player({ order: [a.id, b.id], radiusKm: 48 });
    const start = slot(635);
    const sr = await search(p.id, start);
    const chk = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: chk.id, answer: "no", reason: "other", note: "Lavori al campo", actor: gestoreActor(s.gestoreId) });
    expect((await activeOf(a.id)).length + (await activeOf(b.id)).length).toBe(2);
    const opts = (await getSearch(sr.id))!.options.filter((o) => o.structureId === s.id);
    expect(opts).toHaveLength(1);
    expect(opts[0]).toMatchObject({ state: "unavailable", unavailableReason: "Lavori al campo" });
  });

  it("testi diversi sui campi = nessun motivo; un testo solo = il motivo (anche con un campo prenotato)", async () => {
    const s = await w.structure();
    const a = await w.field(s.id);
    const b = await w.field(s.id);
    const start = slot(640);
    await insertBusy(s, a.id, start, "Lavori al campo");
    await insertBusy(s, b.id, start, "Torneo");
    expect(await previewOf(s, [a.id], start)).toMatchObject({ availability: "unavailable", unavailableReason: null });

    const s2 = await w.structure();
    const c = await w.field(s2.id);
    const d = await w.field(s2.id);
    const start2 = slot(641);
    await insertBusy(s2, c.id, start2, "Lavori al campo");
    await bookedSlot(w, s2, d, start2); // l'altro campo è prenotato
    expect(await previewOf(s2, [c.id], start2)).toMatchObject({ availability: "unavailable", unavailableReason: "Lavori al campo" });
  });

  it("«Chiuso» vince sul motivo «Altro»", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(650);
    await insertBusy(s, f.id, start, "Lavori al campo");
    expect(await previewOf(s, [f.id], start)).toMatchObject({ availability: "unavailable", unavailableReason: "Lavori al campo" });
    await insertBusy(s, f.id, start, null, { kind: "closed", source: "gestore", note: "Ferie" });
    const closed = await previewOf(s, [f.id], start);
    expect(closed).toMatchObject({ availability: "closed", closedReason: "Ferie" });
    expect(closed.unavailableReason ?? null).toBeNull();
  });

  it("«Chiuso» vince anche nella ricerca: opzione chiusa senza motivo «Altro»", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(655);
    const sr = await search(p.id, start);
    const chk = (await checkFor(f.id, start))!;
    await answerCheck({ checkId: chk.id, answer: "no", reason: "other", note: "Lavori al campo", actor: gestoreActor(s.gestoreId) });
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: start, to: plus(start, 90), kind: "closed", note: "Ferie", actor: gestoreActor(s.gestoreId) });
    const o = (await getSearch(sr.id))!.options.find((x) => x.structureId === s.id)!;
    expect(o).toMatchObject({ outcome: "closed", closedReason: "Ferie" });
    expect(o.unavailableReason ?? null).toBeNull();
  });

  it("liberato: il motivo sparisce", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(660);
    await search(p.id, start);
    const chk = (await checkFor(f.id, start))!;
    await answerCheck({ checkId: chk.id, answer: "no", reason: "other", note: "Lavori al campo", actor: gestoreActor(s.gestoreId) });
    expect(await previewOf(s, [f.id], start)).toMatchObject({ unavailableReason: "Lavori al campo" });
    const [ev] = await activeOf(f.id);
    expect((await removeExternalEvent(ev!.id, gestoreActor(s.gestoreId))).status).toBe("applied");
    const after = await previewOf(s, [f.id], start);
    expect(after.unavailableReason ?? null).toBeNull();
    expect(after.availability).toBeNull();
  });
});

describe("«Altro»: niente fughe delle note del gestore", () => {
  it("un'occupazione del gestore con nota «Stefano» non ha motivo pubblico", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(670);
    const made = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: start, to: plus(start, 90), note: "Stefano", actor: gestoreActor(s.gestoreId) });
    expect(made.status).toBe("applied");
    expect((await eventsOf(f.id))[0]).toMatchObject({ note: "Stefano", publicNote: null });
    const cand = await previewOf(s, [f.id], start);
    expect(cand).toMatchObject({ availability: "unavailable" });
    expect(cand.unavailableReason ?? null).toBeNull();
  });

  it("modifica dal calendario: la nota cambiata azzera il motivo, solo l'orario lo lascia, svuotarla lo azzera", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const g = s.gestoreId;
    const make = async (day: number) => {
      const p = await w.player({ order: [f.id], radiusKm: 48 });
      const start = slot(day);
      await search(p.id, start);
      const chk = (await checkFor(f.id, start))!;
      await answerCheck({ checkId: chk.id, answer: "no", reason: "other", note: "Lavori al campo", actor: gestoreActor(g) });
      return { start, ev: (await activeOf(f.id)).find((e) => +e.startAt === +start)! };
    };

    // nota cambiata: «Stefano» non arriva al giocatore
    const a = await make(680);
    const changed = await as(g).patch(`/api/gestore/external-events/${a.ev.id}`).send({ note: "Stefano" });
    expect(changed.status).toBe(200);
    expect((await eventsOf(f.id)).find((e) => e.id === changed.body.eventId)).toMatchObject({ note: "Stefano", publicNote: null });
    expect((await previewOf(s, [f.id], a.start)).unavailableReason ?? null).toBeNull();

    // cambia solo l'orario: la nota è la stessa e il motivo resta
    const b = await make(681);
    const moved = await as(g).patch(`/api/gestore/external-events/${b.ev.id}`).send({ to: plus(b.ev.endAt, 30).toISOString() });
    expect(moved.status).toBe(200);
    expect((await eventsOf(f.id)).find((e) => e.id === moved.body.eventId)).toMatchObject({ note: "Lavori al campo", publicNote: "Lavori al campo" });
    expect(await previewOf(s, [f.id], b.start)).toMatchObject({ unavailableReason: "Lavori al campo" });

    // la stessa nota con spazi attorno: resta; svuotata: sparisce
    const same = await as(g).patch(`/api/gestore/external-events/${moved.body.eventId}`).send({ note: "  Lavori al campo " });
    expect((await eventsOf(f.id)).find((e) => e.id === same.body.eventId)).toMatchObject({ publicNote: "Lavori al campo" });
    const cleared = await as(g).patch(`/api/gestore/external-events/${same.body.eventId}`).send({ note: "" });
    expect((await eventsOf(f.id)).find((e) => e.id === cleared.body.eventId)).toMatchObject({ note: null, publicNote: null });
  });

  it("un ritaglio (si libera una parte) conserva il motivo del resto", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(690, 18);
    await search(p.id, start);
    const chk = (await checkFor(f.id, start))!;
    await answerCheck({ checkId: chk.id, answer: "no", reason: "other", note: "Lavori al campo", busyFrom: start, busyTo: plus(start, 180), actor: gestoreActor(s.gestoreId) });
    const opened = await openSlots(s.id, { kind: "single", fieldId: f.id, startAt: start }, gestoreActor(s.gestoreId), { overwrite: true });
    expect(opened.status).toBe("applied");
    const left = (await activeOf(f.id)).filter((e) => e.kind === "busy");
    expect(left.length).toBeGreaterThan(0);
    for (const e of left) expect(e).toMatchObject({ note: "Lavori al campo", publicNote: "Lavori al campo" });
  });
});

describe("migrazione 0035: riempimento di public_note", () => {
  it("l'UPDATE tocca solo le «no» occupate, attive e future con una nota vera; maintenance diventa «Manutenzione»", async () => {
    const sql0035 = readFileSync(join(__dirname, "../../src/db/migrations/0035_event_public_note.sql"), "utf8");
    const update = sql0035.split("--> statement-breakpoint").map((x) => x.trim()).find((x) => /UPDATE\s+"external_events"/i.test(x));
    expect(update).toBeTruthy();

    const s = await w.structure();
    const f = await w.field(s.id);
    const base = { structureId: s.id, fieldId: f.id, kind: "busy" as const, source: "check_no" };
    const at = (day: number) => ({ startAt: slot(day, 20), endAt: slot(day, 21, 30) });
    await db
      .insert(schema.externalEvents)
      .values([
        { ...base, ...at(700), note: "maintenance" },
        { ...base, ...at(701), note: "Lavori al campo" },
        { ...base, ...at(702), note: "external" },
        { ...base, ...at(703), note: "closure" },
        { ...base, ...at(704), note: "other" },
        { ...base, ...at(705), note: null },
        { ...base, ...at(706), note: "   " },
        { ...base, ...at(707), note: "Lavori rilasciati", releasedAt: new Date() },
        { ...base, startAt: new Date(Date.now() - 3 * 86_400_000), endAt: new Date(Date.now() - 3 * 86_400_000 + 5_400_000), note: "Lavori passati" },
        { ...base, ...at(708), note: "Ferie", kind: "closed" as const },
        { ...base, ...at(709), note: "Stefano", source: "gestore" },
      ])
      .returning();
    // solo le righe di questo test: il database e' condiviso con le altre prove
    await db.execute(sql.raw(`${update!.replace(/;\s*$/, "")} AND "field_id" = '${f.id}'`));
    const got = Object.fromEntries((await eventsOf(f.id)).map((e) => [e.note ?? "(null)", e.publicNote]));
    expect(got["maintenance"]).toBe("Manutenzione");
    expect(got["Lavori al campo"]).toBe("Lavori al campo");
    for (const k of ["external", "closure", "other", "(null)", "   ", "Lavori passati", "Lavori rilasciati", "Ferie", "Stefano"]) expect(got[k] ?? null, k).toBeNull();
  });
});
