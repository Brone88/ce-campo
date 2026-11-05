/**
 * Runtime knobs of the domain. Initialised from `env`, mutable so tests can flip them
 * without reloading modules (env is frozen at import).
 */
import { env } from "../config/env";

export const SLOT_MINUTES = 90;
export const SLOT_MS = SLOT_MINUTES * 60_000;

export interface DomainConfig {
  featureSearchRecap: boolean;
  gestoreCheckFallbackMinutes: number;
  phoneRetryIntervalMin: number;
  phoneRetryMax: number;
  /** Fallback timezone when a structure does not define one. */
  timezone: string;
}

export const domainConfig: DomainConfig = {
  featureSearchRecap: env.FEATURE_SEARCH_RECAP,
  gestoreCheckFallbackMinutes: env.GESTORE_CHECK_FALLBACK_MINUTES,
  phoneRetryIntervalMin: env.PHONE_RETRY_INTERVAL_MIN,
  phoneRetryMax: env.PHONE_RETRY_MAX,
  timezone: "Europe/Rome",
};

export function setDomainConfig(patch: Partial<DomainConfig>): void {
  Object.assign(domainConfig, patch);
}
