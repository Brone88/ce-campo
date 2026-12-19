import { createApp } from "./app";
import { flushClassifications } from "./agent/classify";
import { flushPlayerNotices, startOutboxDispatcher } from "./channels/dispatcher";
import { env, features } from "./config/env";
import { db, pool } from "./db/client";
import { runMigrations } from "./db/migrate";
import { seedPriceList } from "./db/seed";
import { warnMissingOpenAIPrices } from "./metering";
// Importare il dominio installa le implementazioni dietro `domainCommands`.
import "./domain";
import { loadSettings } from "./domain/settings";
import { setupWebPush, teardownWebPush } from "./http/push";
import { setupSearchStatus, teardownSearchStatus } from "./channels/search-status";
import { startJobs, stopJobs } from "./jobs";

await runMigrations(db);
console.log("[db] migrations applied");

// Impostazioni admin: gli override salvati sovrascrivono i predefiniti dell'env in domainConfig.
await loadSettings();
console.log("[settings] loaded");
console.log(`[db] price list ${await seedPriceList()} seeded`);
await warnMissingOpenAIPrices();

// Job (pg-boss): fallback telefonico delle verifiche senza risposta; installa lo scheduler nel dominio.
await startJobs();
console.log("[jobs] started");

console.log(`[push] web push ${setupWebPush() ? "enabled" : "disabled (VAPID_* not set)"}`);
console.log(`[telegram] search status ${setupSearchStatus() ? "enabled" : "disabled"}`);

const app = createApp(db);
const server = app.listen(env.PORT, () => {
  console.log(`[api] listening on :${env.PORT} (APP_MODE=${env.APP_MODE})`);
  const entries = Object.entries(features.providers);
  const on = entries.filter(([, v]) => v).map(([k]) => k);
  const off = entries.filter(([, v]) => !v).map(([k]) => k);
  console.log(`[api] providers enabled: ${on.join(", ") || "none"}; disabled: ${off.join(", ") || "none"}`);
});

// Un solo poller dell'outbox (i job del dominio non ne fanno un secondo).
const stopDispatcher = startOutboxDispatcher();

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  console.log("[api] shutting down");
  stopDispatcher();
  teardownWebPush();
  teardownSearchStatus();
  // forza la chiusura se le connessioni SSE restano aperte
  const force = setTimeout(() => process.exit(0), 8000);
  force.unref();
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  await stopJobs().catch((e) => console.error("[jobs] stop failed", e));
  // classificazioni di sessione partite con `/nuova` e ancora in corso (al massimo 5 s)
  await Promise.race([flushClassifications(), new Promise((r) => setTimeout(r, 5000))]).catch(() => undefined);
  // le scritture in cronologia degli avvisi in corso (al massimo 3 s)
  await Promise.race([flushPlayerNotices(), new Promise((r) => setTimeout(r, 3000))]).catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
