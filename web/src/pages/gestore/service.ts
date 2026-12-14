import type { ServiceState } from "@cecampo/shared";
import type { CopyKey } from "../../copy/it";

/** UC22 (docs/03 §8): badge e azione principale di ciascuno stato. */
export const SERVICE_BADGE: Record<ServiceState, CopyKey> = {
  setup: "gestore.subscription.configura-agentname",
  trial: "gestore.subscription.prova-gratuita",
  ending: "gestore.subscription.prova-in-scadenza",
  active: "gestore.subscription.abbonamento-attivo",
  expired: "gestore.subscription.prova-terminata",
};

export const SERVICE_ACTION: Record<Exclude<ServiceState, "setup">, CopyKey> = {
  trial: "gestore.subscription.attiva-l-abbonamento",
  ending: "gestore.subscription.continua-con-un-abbonamento",
  active: "gestore.subscription.gestisci-abbonamento",
  expired: "gestore.subscription.attiva-l-abbonamento",
};

/** Stati che mostrano i giorni rimanenti della prova. */
export const SHOWS_DAYS = new Set<ServiceState>(["trial", "ending"]);

export const SUBSCRIPTION_PATH = "/gestore/account/abbonamento";
