import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce } from "./helpers";

/** The two player_prefs backfill statements of migration 0010, run on a scratch table of the same shape. */
describe.skipIf(!hasDb)("migration 0010: preferences per structure", () => {
  const w = new World();
  beforeAll(async () => {
    await migrateOnce();
  });
  afterAll(async () => {
    await db.execute(sql`drop table if exists tmp_prefs_backfill`);
    await w.cleanup();
    await closeDb();
  });

  it("a structure takes the position of its first field; it is excluded only if all its active fields were", async () => {
    const stmts = readFileSync(join(__dirname, "../../src/db/migrations/0010_structure_search.sql"), "utf8")
      .split("--> statement-breakpoint")
      .filter((x) => /UPDATE "player_prefs" pp SET "(ordered|excluded)_structure_ids"/.test(x))
      .map((x) => x.replaceAll('"player_prefs"', '"tmp_prefs_backfill"'));
    expect(stmts).toHaveLength(2);

    const sa = await w.structure();
    const sb = await w.structure();
    const sc = await w.structure();
    const a1 = await w.field(sa.id);
    const a2 = await w.field(sa.id);
    const b1 = await w.field(sb.id);
    const b2 = await w.field(sb.id);
    const c1 = await w.field(sc.id);
    const c2 = await w.field(sc.id);
    await db.execute(sql`update fields set status = 'archived' where id = ${c2.id}`);

    await db.execute(sql`drop table if exists tmp_prefs_backfill`);
    await db.execute(sql`create table tmp_prefs_backfill (k text primary key, ordered_field_ids jsonb not null, excluded_field_ids jsonb not null, ordered_structure_ids jsonb not null default '[]', excluded_structure_ids jsonb not null default '[]')`);
    const j = (v: string[]) => JSON.stringify(v);
    await db.execute(sql`insert into tmp_prefs_backfill (k, ordered_field_ids, excluded_field_ids) values
      ('p1', ${j([b2.id, a1.id, c1.id, b1.id])}::jsonb, ${j([a1.id, a2.id, b1.id, c1.id])}::jsonb),
      ('empty', '[]'::jsonb, '[]'::jsonb)`);
    for (const st of stmts) await db.execute(sql.raw(st));

    const rows = (await db.execute(sql`select k, ordered_structure_ids o, excluded_structure_ids e from tmp_prefs_backfill order by k`)).rows as Array<{ k: string; o: string[]; e: string[] }>;
    const p1 = rows.find((r) => r.k === "p1")!;
    expect(p1.o).toEqual([sb.id, sa.id, sc.id]); // by the position of each structure's first field
    expect([...p1.e].sort()).toEqual([sa.id, sc.id].sort()); // SB keeps B2; SC's only active field was excluded
    expect(rows.find((r) => r.k === "empty")).toMatchObject({ o: [], e: [] });
  });
});
