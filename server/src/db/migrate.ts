import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Db } from "./client";

export const MIGRATIONS_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), "migrations");

/** Chiave dell'advisory lock delle migrazioni (costante arbitraria, unica per l'applicazione). */
export const MIGRATION_LOCK_KEY = 7_262_025_001;

/**
 * Applica le migrazioni sotto `pg_advisory_lock` di sessione: due avvii contemporanei (piu' repliche, test paralleli)
 * si mettono in coda invece di eseguire la stessa migrazione insieme. Lock, migrazione e unlock usano lo stesso
 * client dedicato del pool (il lock di sessione vive finche' la connessione resta aperta).
 */
export async function runMigrations(db: Db) {
  const client = await db.$client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    } finally {
      await client.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
