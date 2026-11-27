/** Trello #82: il codice del motivo non è una nota (check_no), una nota svuotata si salva vuota, il calendario non mostra i codici. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCheck, recordExternalEvent } from "../../src/domain";
import { cleanEventNote } from "../../src/domain/external";
import { checkFor, gestoreActor, migrateOnce, search, slot } from "../domain/helpers";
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
});
