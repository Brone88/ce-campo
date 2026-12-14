/** /admin/api/* — login separato (email + password + TOTP), strutture, report. Nessuna registrazione admin. */
import { Router, type Express, type RequestHandler } from "express";
import type { AppOptions } from "../../http/options";
import { adminAuthRouter, adminConfigured, adminError } from "./auth";
import { adminPlayersRouter } from "./players";
import { adminReportRouter } from "./report";
import { adminSettingsRouter } from "./settings";
import { adminStructuresRouter } from "./structures";

/** Senza sessione admin: 403 se c'e' un utente giocatore/gestore, 401 altrimenti. */
const adminGuard: RequestHandler = (req, _res, next) => {
  if (req.admin) return next();
  throw adminError(req.user ? 403 : 401, req.user ? "forbidden" : "admin_unauthenticated", req.user ? "Area riservata." : "Accesso amministratore richiesto.");
};

export function mountAdmin(app: Express, opts: AppOptions): Router {
  const r = Router();
  r.get("/auth/config", (_req, res) => void res.json({ configured: adminConfigured() }));
  r.use("/auth", adminAuthRouter(opts));
  r.use(adminGuard);
  r.use(adminStructuresRouter(opts));
  r.use(adminPlayersRouter());
  r.use(adminReportRouter());
  r.use(adminSettingsRouter());
  app.use("/admin/api", r);
  return r;
}
