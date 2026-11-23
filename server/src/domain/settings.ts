/**
 * Impostazioni globali modificabili dall'admin senza deploy (docs/06 «Impostazioni»).
 * Nel DB stanno solo gli override rispetto ai valori predefiniti dell'env; il risultato effettivo
 * vive in `domainConfig` (memoria di processo: un'istanza sola, vedi docs/06).
 */
import { eq, sql } from "drizzle-orm";
import { ADMIN_SETTING_KEYS, adminSettingSchema, type AdminSettingKey, type AdminSettingsValues } from "@cecampo/shared";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { HttpError } from "../http/util";
import { setDomainConfig } from "./config";

export interface SettingsState {
  settings: AdminSettingsValues;
  defaults: AdminSettingsValues;
  version: number;
}

export const envDefaults = (): AdminSettingsValues => ({
  gestoreCheckFallbackMinutes: env.GESTORE_CHECK_FALLBACK_MINUTES,
  gestoreFieldChoiceMinutes: env.GESTORE_FIELD_CHOICE_MINUTES,
  phoneRetryIntervalMin: env.PHONE_RETRY_INTERVAL_MIN,
  phoneRetryMax: env.PHONE_RETRY_MAX,
  accountDeletionGraceDays: env.ACCOUNT_DELETION_GRACE_DAYS,
  noticeAlertDays: env.NOTICE_ALERT_DAYS,
  agentTurnsPerHour: env.AGENT_TURNS_PER_HOUR,
  agentTurnsPerDay: env.AGENT_TURNS_PER_DAY,
});

/** Solo le chiavi note con valore valido; il resto viene scartato (con un avviso). */
function validOverrides(raw: unknown): Partial<AdminSettingsValues> {
  const out: Partial<AdminSettingsValues> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = k as AdminSettingKey;
    if (!ADMIN_SETTING_KEYS.includes(key) || !adminSettingSchema(key).safeParse(v).success) {
      console.warn(`[settings] override ignorato: ${k}=${JSON.stringify(v)}`);
      continue;
    }
    out[key] = v as number;
  }
  return out;
}

async function readRow(): Promise<{ values: unknown; version: number }> {
  const [row] = await db.select().from(schema.adminSettings).where(eq(schema.adminSettings.id, 1));
  return row ?? { values: {}, version: 1 };
}

const state = (overrides: Partial<AdminSettingsValues>, version: number): SettingsState => {
  const defaults = envDefaults();
  return { settings: { ...defaults, ...overrides }, defaults, version };
};

/** All'avvio (dopo le migrazioni): applica gli override salvati a `domainConfig`. */
export async function loadSettings(): Promise<SettingsState> {
  const row = await readRow();
  const s = state(validOverrides(row.values), row.version);
  setDomainConfig(s.settings);
  return s;
}

export async function getSettings(): Promise<SettingsState> {
  const row = await readRow();
  return state(validOverrides(row.values), row.version);
}

/** Salva con concorrenza ottimistica: `version` obsoleta => 409. Nel DB solo i valori diversi dall'env. */
export async function saveSettings(values: AdminSettingsValues, version: number): Promise<SettingsState> {
  const defaults = envDefaults();
  const overrides: Partial<AdminSettingsValues> = {};
  for (const k of ADMIN_SETTING_KEYS) if (values[k] !== defaults[k]) overrides[k] = values[k];
  await db.insert(schema.adminSettings).values({ id: 1 }).onConflictDoNothing();
  const [row] = await db
    .update(schema.adminSettings)
    .set({ values: overrides, version: sql`${schema.adminSettings.version} + 1`, updatedAt: new Date() })
    .where(sql`${schema.adminSettings.id} = 1 and ${schema.adminSettings.version} = ${version}`)
    .returning();
  if (!row) throw new HttpError(409, { error: { code: "version_conflict", message: "Le impostazioni sono state modificate da qualcun altro." } });
  const s = state(overrides, row.version);
  setDomainConfig(s.settings);
  return s;
}
