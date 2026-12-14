/**
 * Impostazioni globali modificabili dall'admin senza deploy (docs/06 «Impostazioni»).
 * Nel DB stanno solo gli override rispetto ai valori predefiniti dell'env; il risultato effettivo
 * vive in `domainConfig` (memoria di processo: un'istanza sola, vedi docs/06).
 */
import { eq, sql } from "drizzle-orm";
import { ADMIN_SETTING_KEYS, adminSettingSchema, type AdminSettingKey, type AdminSettingsValues, type MaintenanceStatus } from "@cecampo/shared";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { HttpError } from "../http/util";
import { setOutboundConcurrentCallLimit } from "../metering/providers/telnyx";
import { enqueuePriceChange } from "../billing/price-change";
import { domainConfig, setDomainConfig } from "./config";
import { setMaintenance } from "./maintenance";

export interface SettingsState {
  settings: AdminSettingsValues;
  defaults: AdminSettingsValues;
  version: number;
  /** Manutenzione per ruolo (Trello #130): colonne booleane, fuori dagli override numerici. */
  maintenance: MaintenanceStatus;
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
  phoneConcurrentCalls: env.PHONE_CONCURRENT_CALLS,
  phoneBusyDeferSec: env.PHONE_BUSY_DEFER_SEC,
  gestorePushAckSeconds: env.GESTORE_PUSH_ACK_SECONDS,
  usdEurRate: env.REPORT_USD_EUR_RATE,
  playerPlanPriceEur: env.PLAYER_PLAN_PRICE_EUR,
  gestorePlanPriceEur: env.GESTORE_PLAN_PRICE_EUR,
  playerTrialDays: env.PLAYER_TRIAL_DAYS,
  gestoreTrialDays: env.GESTORE_TRIAL_DAYS,
  playerFreeDailyTokens: env.PLAYER_FREE_DAILY_TOKENS,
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

async function readRow(): Promise<{ values: unknown; version: number; maintenance: MaintenanceStatus }> {
  const [row] = await db.select().from(schema.adminSettings).where(eq(schema.adminSettings.id, 1));
  if (!row) return { values: {}, version: 1, maintenance: { player: false, gestore: false } };
  return { values: row.values, version: row.version, maintenance: { player: row.maintenancePlayer, gestore: row.maintenanceGestore } };
}

const state = (overrides: Partial<AdminSettingsValues>, version: number, maintenance: MaintenanceStatus): SettingsState => {
  const defaults = envDefaults();
  return { settings: { ...defaults, ...overrides }, defaults, version, maintenance };
};

/** All'avvio (dopo le migrazioni): applica gli override salvati a `domainConfig`. */
export async function loadSettings(): Promise<SettingsState> {
  const row = await readRow();
  const s = state(validOverrides(row.values), row.version, row.maintenance);
  setDomainConfig(s.settings);
  setMaintenance(s.maintenance);
  return s;
}

export async function getSettings(): Promise<SettingsState> {
  const row = await readRow();
  return state(validOverrides(row.values), row.version, row.maintenance);
}

/**
 * Salva con concorrenza ottimistica: `version` obsoleta => 409. Nel DB solo i valori diversi dall'env.
 * A ogni salvataggio `phoneConcurrentCalls` e' impostato sul profilo Telnyx DENTRO la transazione: se Telnyx
 * rifiuta (502) non si salva nulla. `domainConfig` si aggiorna solo dopo il commit.
 */
export async function saveSettings(values: AdminSettingsValues, version: number, maintenance?: MaintenanceStatus): Promise<SettingsState> {
  const defaults = envDefaults();
  const overrides: Partial<AdminSettingsValues> = {};
  for (const k of ADMIN_SETTING_KEYS) if (values[k] !== defaults[k]) overrides[k] = values[k];
  const before = { player: domainConfig.playerPlanPriceEur, gestore: domainConfig.gestorePlanPriceEur };
  const s = await db.transaction(async (tx) => {
    await tx.insert(schema.adminSettings).values({ id: 1 }).onConflictDoNothing();
    const [current] = await tx.select().from(schema.adminSettings).where(eq(schema.adminSettings.id, 1)).for("update");
    if (!current || current.version !== version) {
      throw new HttpError(409, { error: { code: "version_conflict", message: "Le impostazioni sono state modificate da qualcun altro." } });
    }
    const [row] = await tx
      .update(schema.adminSettings)
      .set({
        values: overrides,
        // senza `maintenance` nel corpo gli interruttori restano come sono
        ...(maintenance ? { maintenancePlayer: maintenance.player, maintenanceGestore: maintenance.gestore } : {}),
        version: sql`${schema.adminSettings.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(schema.adminSettings.id, 1))
      .returning();
    // a ogni salvataggio, anche senza modifiche: la PATCH e' idempotente e riallinea Telnyx se diverge dal DB
    // (timeout ambiguo, profilo configurato dopo, predefinito dell'env cambiato con un deploy)
    await syncConcurrentCalls(values.phoneConcurrentCalls);
    return state(overrides, row!.version, { player: row!.maintenancePlayer, gestore: row!.maintenanceGestore });
  });
  setDomainConfig(s.settings);
  setMaintenance(s.maintenance);
  // prezzi cambiati (Trello #116): chi e' gia' abbonato passa al prezzo nuovo dal rinnovo successivo
  for (const plan of ["player", "gestore"] as const) {
    const next = plan === "player" ? s.settings.playerPlanPriceEur : s.settings.gestorePlanPriceEur;
    if (next !== before[plan]) await enqueuePriceChange({ plan, oldCents: Math.round(before[plan] * 100), newCents: Math.round(next * 100) }).catch((e) => console.error("[billing] cambio di prezzo non accodato:", (e as Error).message));
  }
  return s;
}

/** Imposta il limite sul profilo vocale Telnyx; senza chiave o profilo si salta (dev). Mai all'avvio. */
async function syncConcurrentCalls(limit: number): Promise<void> {
  const profileId = env.TELNYX_OUTBOUND_VOICE_PROFILE_ID;
  if (!env.TELNYX_API_KEY || !profileId) {
    console.warn("[settings] TELNYX_API_KEY o TELNYX_OUTBOUND_VOICE_PROFILE_ID mancanti: limite di chiamate non sincronizzato con Telnyx");
    return;
  }
  try {
    await setOutboundConcurrentCallLimit(profileId, limit);
  } catch (e) {
    console.error("[settings] sync concurrent_call_limit su Telnyx fallita:", (e as Error).message);
    throw new HttpError(502, { error: { code: "provider_rejected", message: "Telnyx non ha accettato il nuovo limite di chiamate." } });
  }
}
