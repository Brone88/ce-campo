/**
 * Reset del DB di staging: `tsx src/db/reset.ts --confirm <nome-db>`.
 * Svuota i dati transazionali (ricerche, prenotazioni, outbox, consumi, chat) e rilancia il seed del listino.
 * Utenti, strutture, campi e canali collegati restano. Rifiuta di partire con APP_MODE=production o se il valore di
 * --confirm non è il nome del database di DATABASE_URL.
 */
import { sql } from "drizzle-orm";
import { env } from "../config/env";
import { db, pool } from "./client";
import { runMigrations } from "./migrate";
import { seedPriceList } from "./seed";

const dbName = decodeURIComponent(new URL(env.DATABASE_URL).pathname.slice(1));

function fail(message: string): never {
  console.error(`[reset] ${message}`);
  process.exit(1);
}

if (env.APP_MODE === "production") fail("rifiutato: APP_MODE=production");
const i = process.argv.indexOf("--confirm");
const confirm = i >= 0 ? process.argv[i + 1] : undefined;
if (!confirm) fail(`manca --confirm <nome-db> (database corrente: "${dbName}")`);
if (confirm !== dbName) fail(`--confirm "${confirm}" non corrisponde al database "${dbName}"`);

await runMigrations(db);
await db.transaction(async (tx) => {
  await tx.execute(sql`truncate table change_requests, notices, conflicts, bookings, search_options, searches, availability_checks, availability_check_fields, slot_states,
    external_events, delegation_slots, delegations, notifications_outbox, provider_cost_records, usage_events, agent_sessions, operations, chat_messages, conversations restart identity`);
  await tx.execute(sql`delete from idempotency_keys where coalesce(scope, '') not in ('admin_session', 'manager_invite')`);
});
const version = await seedPriceList();
console.log(`[reset] database "${dbName}" azzerato; listino ${version}`);
await pool.end();
