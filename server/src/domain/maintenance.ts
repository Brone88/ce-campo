/**
 * Manutenzione per ruolo (Trello #130): due interruttori dell'admin che fermano tutti i canali in ingresso del ruolo.
 * Nel DB stanno in `admin_settings`; qui la copia in memoria di processo (un'istanza sola, come `domainConfig`),
 * caricata all'avvio da `loadSettings` e aggiornata dopo il commit del salvataggio. Le uscite (verifiche, avvisi, chiamate di ripiego) continuano.
 */
import type { MaintenanceStatus } from "@cecampo/shared";

export type MaintenanceRole = "player" | "gestore";

let current: MaintenanceStatus = { player: false, gestore: false };

export const getMaintenance = (): MaintenanceStatus => ({ ...current });
export const setMaintenance = (m: MaintenanceStatus): void => {
  current = { player: m.player, gestore: m.gestore };
};
export const isMaintenance = (role: string | null | undefined): boolean =>
  role === "player" ? current.player : role === "gestore" ? current.gestore : false;
