import { it, type CopyKey } from "../copy/it";

type Tone = "default" | "ok" | "warn" | "bad" | "muted";

export const STATUSES = ["active", "suspended", "draft", "archived"] as const;
export const SERVICE_STATES = ["setup", "trial", "ending", "active", "expired"] as const;

export const statusKey = (s: string) => `adm.status.${s}` as CopyKey;
export const statusTone = (s: string): Tone => (s === "active" ? "ok" : s === "archived" ? "muted" : "warn");
export const serviceKey = (s: string) => `adm.service.${s}` as CopyKey;

/** Chiave del testo di un requisito di attivazione, o null se il codice non è noto. */
export const checkKey = (code: string): CopyKey | null => {
  const k = `adm.check.${code}`;
  return k in it ? (k as CopyKey) : null;
};

export const list = (items: string[]) => new Intl.ListFormat("it", { style: "long", type: "conjunction" }).format(items);
