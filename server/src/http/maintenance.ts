/**
 * Manutenzione per ruolo (Trello #130): le richieste di un utente il cui ruolo e' in manutenzione ricevono 503
 * `{ error: "maintenance" }`. Una richiesta anonima passa (i 401 restano quelli di sempre); l'admin non ha `req.user`.
 */
import type { RequestHandler } from "express";
import { isMaintenance } from "../domain/maintenance";
import { httpError } from "./util";

/** Percorsi (sotto /api) che restano aperti anche in manutenzione: accesso, profilo, stato, conferma push, foto e geocoding. */
const OPEN = ["/auth", "/me", "/status", "/push/ack", "/geo", "/fields"];

export const maintenanceGuard: RequestHandler = (req, res, next) => {
  if (!req.user || !isMaintenance(req.user.role) || OPEN.some((p) => req.path === p || req.path.startsWith(`${p}/`))) return next();
  res.status(503).json({ error: "maintenance" });
};

/** Registrazione anonima di un ruolo (nessuna sessione): 503 se quel ruolo e' in manutenzione. */
export function assertNotInMaintenance(role: "player" | "gestore"): void {
  if (isMaintenance(role)) throw httpError(503, "maintenance");
}
