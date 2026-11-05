import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../src/db/migrate";
import * as schema from "../src/db/schema";

const url = process.env.TEST_DATABASE_URL;

/** Il driver incapsula l'errore Postgres in `cause`. */
const pgCode = (e: unknown): string | undefined =>
  (e as { code?: string; cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code;

describe.skipIf(!url)("bookings EXCLUDE constraint", () => {
  const pool = new pg.Pool({ connectionString: url });
  const db = drizzle(pool, { schema });
  let structureId: string;
  let fieldId: string;
  const suffix = randomUUID().slice(0, 8);

  const at = (h: number, m = 0) => new Date(Date.UTC(2031, 0, 5, h, m));
  const booking = (code: string, start: Date, end: Date, status: "BOOKED" | "CANCELLED" = "BOOKED") => ({
    code: `${code}-${suffix}`,
    structureId,
    fieldId,
    startAt: start,
    endAt: end,
    priceCents: 8000,
    status,
  });

  beforeAll(async () => {
    await runMigrations(db);
    const [s] = await db.insert(schema.structures).values({ name: `Test ${suffix}` }).returning();
    structureId = s!.id;
    const [f] = await db
      .insert(schema.fields)
      .values({ structureId, name: "Campo T", footballType: 5, environment: "outdoor", price90Cents: 8000 })
      .returning();
    fieldId = f!.id;
  });

  afterAll(async () => {
    if (structureId) {
      await db.delete(schema.bookings).where(
        eq(schema.bookings.structureId, structureId),
      );
      await db.delete(schema.fields).where(eq(schema.fields.structureId, structureId));
      await db.delete(schema.structures).where(eq(schema.structures.id, structureId));
    }
    await pool.end();
  });

  it("rejects an overlapping active booking on the same field", async () => {
    await db.insert(schema.bookings).values(booking("CC-A", at(18), at(19, 30)));

    let code: string | undefined;
    try {
      await db.insert(schema.bookings).values(booking("CC-B", at(19), at(20, 30)));
    } catch (e) {
      code = pgCode(e);
    }
    expect(code).toBe("23P01"); // exclusion_violation
  });

  it("allows adjacent intervals and overlaps with cancelled bookings", async () => {
    await expect(
      db.insert(schema.bookings).values(booking("CC-C", at(19, 30), at(21))),
    ).resolves.toBeDefined();
    await expect(
      db.insert(schema.bookings).values(booking("CC-D", at(18), at(19, 30), "CANCELLED")),
    ).resolves.toBeDefined();
  });
});
