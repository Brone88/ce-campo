import { db, pool } from "./client";
import { runMigrations } from "./migrate";

await runMigrations(db);
console.log("migrations applied");
await pool.end();
