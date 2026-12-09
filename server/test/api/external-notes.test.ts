/** Trello #82: il codice del motivo non è una nota (check_no), una nota svuotata si salva vuota, il calendario non mostra i codici. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCheck, recordExternalEvent } from "../../src/domain";
import { cleanEventNote, isGestoreNoteSource } from "../../src/domain/external";
import { bookedSlot, checkFor, gestoreActor, migrateOnce, search, slot } from "../domain/helpers";
import { World, as, closeDb, db } from "./helpers";
import { schema } from "../../src/db/client";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));

describe("note degli eventi esterni", () => {
  it("cleanEventNote: i codici di una risposta «no» spariscono, «maintenance» diventa «Manutenzione»", () => {
    expect(cleanEventNote("check_no", "external")).toBeNull();
    expect(cleanEventNote("check_no", "closure")).toBeNull();
    expect(cleanEventNote("check_no", "maintenance")).toBe("Manutenzione");
    expect(cleanEventNote("check_no", "Torneo")).toBe("Torneo");
    expect(cleanEventNote("gestore", "closure")).toBe("closure");
    expect(cleanEventNote("gestore", null)).toBeNull();
  });

  it("una risposta «no» non scrive più il codice: nota vuota, «Manutenzione» solo per la manutenzione", async () => {
    const s = await w.structure();
    const reasons = ["closure", "external", "maintenance"] as const;
    const notes: Array<string | null> = [];
    for (const [i, reason] of reasons.entries()) {
      const f = await w.field(s.id);
      const p = await w.player({ order: [f.id], radiusKm: 48 });
      const start = slot(i + 1);
      await search(p.id, start);
      const c = (await checkFor(f.id, start))!;
      expect((await answerCheck({ checkId: c.id, answer: "no", reason, actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
      const evs = await eventsOf(f.id);
      expect(evs).toHaveLength(1);
      expect(evs[0]).toMatchObject({ source: "check_no", kind: reason === "closure" ? "closed" : "busy" });
      notes.push(evs[0]!.note);
    }
    expect(notes).toEqual([null, null, "Manutenzione"]);
  });

  it("righe vecchie col codice: PATCH non lo riporta, il calendario non lo mostra; la nota svuotata si salva vuota", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const g = s.gestoreId;
    const from = slot(8, 15);
    const [legacy] = await db
      .insert(schema.externalEvents)
      .values({ structureId: s.id, fieldId: f.id, startAt: from, endAt: slot(8, 17), kind: "closed", source: "check_no", note: "closure" })
      .returning();
    const cal = await as(g).get(`/api/gestore/calendar?structureId=${s.id}&fieldId=${f.id}&from=2037-06-09&to=2037-06-09`);
    expect(cal.body.externalEvents.map((e: { note: string | null }) => e.note)).toEqual([null]);
    const patched = await as(g).patch(`/api/gestore/external-events/${legacy!.id}`).send({ kind: "closed" });
    expect(patched.status).toBe(200);
    expect((await eventsOf(f.id)).find((e) => e.id === patched.body.eventId)!.note).toBeNull();

    // nota svuotata: «» è accettata e si salva vuota
    const made = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(9, 15), to: slot(9, 17), kind: "closed", note: "Ferie", actor: gestoreActor(g) });
    const cleared = await as(g).patch(`/api/gestore/external-events/${made.eventId}`).send({ note: "" });
    expect(cleared.status).toBe(200);
    expect((await eventsOf(f.id)).find((e) => e.id === cleared.body.eventId)!.note).toBeNull();
    // spazi soli: come vuota
    const spaces = await as(g).patch(`/api/gestore/external-events/${cleared.body.eventId}`).send({ note: "   " });
    expect(spaces.status).toBe(200);
    expect((await eventsOf(f.id)).find((e) => e.id === spaces.body.eventId)!.note).toBeNull();
  });

  it("Trello #106: il motivo scritto nel «no» è la nota (chiusura) o il motivo di manutenzione; ignorato per «esterna»", async () => {
    expect(isGestoreNoteSource("check_no")).toBe(true);
    expect(isGestoreNoteSource("gestore")).toBe(true);
    expect(isGestoreNoteSource("conflict_report")).toBe(false);
    const s = await w.structure();
    const cases = [
      { reason: "closure", note: "  Ferie ", want: "Ferie" },
      { reason: "closure", note: "   ", want: null },
      { reason: "maintenance", note: "Lavori al manto", want: "Lavori al manto" },
      { reason: "maintenance", note: undefined, want: "Manutenzione" },
      { reason: "external", note: "Torneo", want: null },
    ] as const;
    for (const [i, c] of cases.entries()) {
      const f = await w.field(s.id);
      const p = await w.player({ order: [f.id], radiusKm: 48 });
      const start = slot(i + 20);
      await search(p.id, start);
      const chk = (await checkFor(f.id, start))!;
      expect((await answerCheck({ checkId: chk.id, answer: "no", reason: c.reason, note: c.note, actor: gestoreActor(s.gestoreId) })).status).toBe("applied");
      expect((await eventsOf(f.id))[0]!.note).toBe(c.want);
    }
  });

  it("Trello #106: il portale passa il motivo (POST /checks/:id/answer con note)", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(35);
    await search(p.id, start);
    const chk = (await checkFor(f.id, start))!;
    const r = await as(s.gestoreId).post(`/api/gestore/checks/${chk.id}/answer`).send({ answer: "no", reason: "closure", note: " Ferie ", ifUnanswered: true, ifUnbooked: true });
    expect(r.status).toBe(200);
    expect((await eventsOf(f.id))[0]).toMatchObject({ kind: "closed", note: "Ferie" });
  });

  it("Trello #106: chi cerca vede «Chiuso · motivo» dal «no» con chiusura; la manutenzione e le righe vecchie col codice no", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const other = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(30);
    await search(p.id, start);
    const chk = (await checkFor(f.id, start))!;
    await answerCheck({ checkId: chk.id, answer: "no", reason: "closure", note: "Ferie", actor: gestoreActor(s.gestoreId) });
    const prev = (await as(other.id).post("/api/searches/preview").send({ startAt: start.toISOString() })).body;
    expect(prev.candidates.find((c: { structureId: string }) => c.structureId === s.id)).toMatchObject({ availability: "closed", closedReason: "Ferie" });

    // riga vecchia di check_no col codice: «Chiuso» senza motivo
    const f2 = await w.field(s.id);
    const s2 = await w.structure();
    const f3 = await w.field(s2.id);
    const start2 = slot(31);
    await db.insert(schema.externalEvents).values({ structureId: s2.id, fieldId: f3.id, startAt: slot(31, 0), endAt: slot(31, 23, 59), kind: "closed", source: "check_no", note: "closure" });
    void f2;
    const p3 = await w.player({ order: [f3.id], radiusKm: 48 });
    const prev2 = (await as(p3.id).post("/api/searches/preview").send({ startAt: start2.toISOString() })).body;
    const one = prev2.candidates.find((c: { structureId: string }) => c.structureId === s2.id);
    expect(one).toMatchObject({ availability: "closed" });
    expect(one.closedReason ?? null).toBeNull();
  });

  it("Trello #106: il «no» che annulla una prenotazione porta il motivo come dettaglio del conflitto", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const booked = await bookedSlot(w, s, f, slot(40, 21, 30));
    const p = await w.player({ order: [f.id], radiusKm: 48 });
    const start = slot(40, 19);
    await search(p.id, start);
    const chk = (await checkFor(f.id, start))!;
    const r = await answerCheck({ checkId: chk.id, answer: "no", reason: "closure", note: "Ferie", busyFrom: start, busyTo: slot(40, 23), actor: gestoreActor(s.gestoreId) });
    expect(r.status).toBe("applied");
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, booked.b.id));
    expect(cf).toMatchObject({ reasonCode: "closure", details: "Ferie" });
  });
});
