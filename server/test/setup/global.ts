/**
 * Vitest globalSetup: tutti i test girano su un database SEPARATO (`cecampo_test`), mai su quello di sviluppo.
 * Lo crea se manca (connessione di servizio al db `postgres`) e applica le migrazioni.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { runMigrations } from "../../src/db/migrate";
import { testDatabaseUrl } from "./urls";

export default async function setup() {
  const url = new URL(testDatabaseUrl());
  const name = decodeURIComponent(url.pathname.slice(1));
  if (!/test/i.test(name)) throw new Error(`refusing to run tests on database "${name}" (its name must contain "test")`);

  const admin = new URL(url);
  admin.pathname = "/postgres";
  const adminPool = new pg.Pool({ connectionString: admin.toString(), max: 1 });
  try {
    const { rows } = await adminPool.query("select 1 from pg_database where datname = $1", [name]);
    if (rows.length === 0) await adminPool.query(`create database "${name.replace(/"/g, '""')}"`);
  } finally {
    await adminPool.end();
  }

  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    await runMigrations(drizzle(pool) as never);
  } finally {
    await pool.end();
  }
}
