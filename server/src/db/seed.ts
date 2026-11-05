import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { env, SERVER_ROOT } from "../config/env";
import { db, schema } from "./client";

const { priceList } = schema;

/**
 * Listino prezzi (docs/07): seed idempotente, eseguito all'avvio dopo le migrazioni e dal reset del DB.
 * Una versione già presente non viene toccata (onConflictDoNothing sulla chiave versione/provider/metrica/modello).
 */
export async function seedPriceList(): Promise<string> {
  const file = isAbsolute(env.PRICE_LIST_FILE) ? env.PRICE_LIST_FILE : resolve(SERVER_ROOT, env.PRICE_LIST_FILE);
  const json = JSON.parse(readFileSync(file, "utf8")) as {
    version: string;
    entries: {
      provider: (typeof priceList.$inferInsert)["provider"];
      metric: string;
      model?: string;
      unit: string;
      unitPriceMicros: number;
      source?: string;
    }[];
  };
  const contentHash = createHash("sha256").update(JSON.stringify(json.entries)).digest("hex");
  for (const e of json.entries) {
    await db
      .insert(priceList)
      .values({
        version: json.version,
        contentHash,
        provider: e.provider,
        metric: e.metric,
        model: e.model ?? "",
        unit: e.unit,
        unitPriceMicros: e.unitPriceMicros,
        source: e.source ?? null,
      })
      .onConflictDoNothing();
  }
  return json.version;
}
