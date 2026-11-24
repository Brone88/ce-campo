/**
 * Ricalcola i costi OpenAI gia' registrati con il listino corrente (Trello #72, fase B):
 * `npx tsx src/scripts/reprice.ts [--dry-run]` dalla cartella server (funziona anche nell'immagine Docker;
 * in sviluppo `pnpm --filter @cecampo/server metering:reprice`). Tocca solo gli eventi prezzati da una voce
 * PLACEHOLDER o rimasti `no_price`, usando il listino piu' recente e il cambio `usdEurRate` di adesso,
 * qualunque sia la data dell'evento. Le colonne `actual_*` non si toccano. Si puo' rilanciare senza effetti.
 * Con `--dry-run` stampa solo i conteggi.
 */
import { pool } from "../db/client";
import { seedPriceList } from "../db/seed";
import { loadSettings } from "../domain/settings";
import { repriceUsage } from "../metering";

const dryRun = process.argv.includes("--dry-run");
await loadSettings();
console.log(`[reprice] listino ${await seedPriceList()}`);
const { examined, updated } = await repriceUsage({ provider: "openai", dryRun });
console.log(
  dryRun
    ? `[reprice] openai (dry-run): ${examined} eventi esaminati, ${updated} da ricalcolare`
    : `[reprice] openai: ${examined} eventi esaminati, ${updated} ricalcolati`,
);
await pool.end();
