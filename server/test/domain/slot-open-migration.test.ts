/**
 * Migration 0028 (Trello #103): ogni `DELEGATED_FREE` futura, sulla griglia e con una delega ATTIVA diventa «Aperto» (VERIFIED_FREE),
 * le altre tornano `UNKNOWN`, le deleghe attive si revocano. Le istruzioni di conversione (dopo i due ALTER) girano in UNA transazione:
 * le tabelle temporanee della migrazione vivono fino al commit. Toccano tutta la tabella: la fixture si legge solo per i propri id.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, insertBooking, migrateOnce, plus, schema } from "./helpers";
import { localToUtc } from "../../src/domain/time";

describe.skipIf(!hasDb)("migration 0028: slot_open", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
  });
  afterAll(async () => {
    await w.cleanup();
    await closeDb();
  });

  const stmts = readFileSync(join(__dirname, "../../src/db/migrations/0028_slot_open.sql"), "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter((x) => x && !/^ALTER TABLE/.test(x));
  const runConversion = () =>
    db.transaction(async (tx) => {
      for (const st of stmts) await tx.execute(sql.raw(st));
    });
  const at = (y: number, m: number, d: number, h: number, mi = 0) => localToUtc(y, m, d, h, mi, "Europe/Rome");
  const auditRows = async () => (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "migration.slot_open"))).length;

  it("converte solo le righe future, in griglia e con una delega attiva; revoca le deleghe; seconda esecuzione senza effetti", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const times = {
      open: at(2037, 6, 20, 20),
      underEvent: at(2037, 6, 21, 20),
      underBooking: at(2037, 6, 22, 20),
      underHold: at(2037, 6, 23, 20),
      revoked: at(2037, 6, 24, 20),
      past: at(2020, 6, 24, 20),
      offGrid: at(2037, 6, 25, 18),
      dst: at(2037, 3, 29, 20),
      verifiedOffGrid: at(2037, 6, 26, 18),
      verifiedOnGrid: at(2037, 6, 27, 20),
    };
    const mkDelegation = async (status: "active" | "revoked", start: Date) => {
      const [d] = await db.insert(schema.delegations).values({ structureId: s.id, kind: "single", status, rule: {} }).returning();
      await db.insert(schema.delegationSlots).values({ delegationId: d!.id, fieldId: f.id, startAt: start, endAt: plus(start, 90), status: "included" });
      return d!;
    };
    const mkRow = async (start: Date, state: "DELEGATED_FREE" | "VERIFIED_FREE") => {
      const [r] = await db.insert(schema.slotStates).values({ fieldId: f.id, startAt: start, endAt: plus(start, 90), state, source: "test" }).returning();
      return r!;
    };
    const rows: Record<string, typeof schema.slotStates.$inferSelect> = {};
    for (const k of ["open", "underEvent", "underBooking", "underHold", "dst", "offGrid", "past"] as const) {
      await mkDelegation("active", times[k]);
      rows[k] = await mkRow(times[k], "DELEGATED_FREE");
    }
    const revokedDelegation = await mkDelegation("revoked", times.revoked);
    rows.revoked = await mkRow(times.revoked, "DELEGATED_FREE");
    rows.verifiedOffGrid = await mkRow(times.verifiedOffGrid, "VERIFIED_FREE");
    rows.verifiedOnGrid = await mkRow(times.verifiedOnGrid, "VERIFIED_FREE");
    // un'occupazione reale, un blocco di spostamento e una prenotazione sotto tre slot
    await db.insert(schema.externalEvents).values({ structureId: s.id, fieldId: f.id, startAt: times.underEvent, endAt: plus(times.underEvent, 90), kind: "busy", source: "gestore" });
    await db.insert(schema.externalEvents).values({ structureId: s.id, fieldId: f.id, startAt: times.underHold, endAt: plus(times.underHold, 90), kind: "busy", source: "move_hold" });
    await insertBooking(w, s, f.id, times.underBooking);

    const fingerprint = async () => {
      const bs = await db.select().from(schema.bookings).where(eq(schema.bookings.structureId, s.id));
      return createHash("md5").update(bs.sort((a, b) => (a.id < b.id ? -1 : 1)).map((b) => `${b.id}|${b.status}|${b.fieldId}|${b.startAt.toISOString()}|${b.endAt.toISOString()}`).join(",")).digest("hex");
    };
    const before = await fingerprint();
    const auditsBefore = await auditRows();

    await runConversion();

    const now = async () => new Map((await db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, f.id))).map((r) => [r.id, r]));
    const after = await now();
    const stateOf = (k: string) => after.get(rows[k]!.id)!.state;
    expect(stateOf("open")).toBe("VERIFIED_FREE");
    expect(stateOf("underBooking")).toBe("VERIFIED_FREE");
    expect(stateOf("underHold")).toBe("VERIFIED_FREE");
    expect(stateOf("dst")).toBe("VERIFIED_FREE");
    expect(stateOf("underEvent")).toBe("UNKNOWN");
    expect(stateOf("revoked")).toBe("UNKNOWN");
    expect(stateOf("past")).toBe("UNKNOWN");
    expect(stateOf("offGrid")).toBe("UNKNOWN");
    expect(after.get(rows.underEvent!.id)!.source).toBe("migration_0028");
    for (const k of Object.keys(rows)) {
      const converted = !["verifiedOffGrid", "verifiedOnGrid"].includes(k);
      expect(after.get(rows[k]!.id)!.version).toBe(rows[k]!.version + (converted ? 1 : 0));
    }
    expect(after.get(rows.verifiedOffGrid!.id)!.state).toBe("VERIFIED_FREE");
    expect([...after.values()].some((r) => r.state === "DELEGATED_FREE")).toBe(false);

    const ds = await db.select().from(schema.delegations).where(eq(schema.delegations.structureId, s.id));
    expect(ds.every((d) => d.status === "revoked")).toBe(true);
    expect((await db.select().from(schema.delegations).where(eq(schema.delegations.id, revokedDelegation.id)))[0]!.revokedAt).toBeNull();
    expect(await fingerprint()).toBe(before);
    expect(await auditRows()).toBe(auditsBefore + 1);
    const [audit] = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "migration.slot_open"))).slice(-1);
    expect((audit!.payload as { opened: number }).opened).toBeGreaterThanOrEqual(4);
    expect((audit!.payload as { delegationsRevoked: number }).delegationsRevoked).toBeGreaterThanOrEqual(7);

    // seconda esecuzione: niente da convertire, nessuna riga di registro in piu'
    await runConversion();
    const again = await now();
    for (const [id, r] of after) expect(again.get(id)!.version).toBe(r.version);
    expect(await auditRows()).toBe(auditsBefore + 1);
  });
});
