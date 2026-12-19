import cookieParser from "cookie-parser";
import type { Express } from "express";
import { features } from "../../config/env";
import { limiter } from "../../http/ratelimit";
import { spidProxy, spidRouter } from "./spid";

/** Prima dei body parser: il proxy inoltra lo stream grezzo all'adapter SPID (cookie-parser non tocca il corpo). */
export function mountIdentityPreJson(app: Express, rateLimit: boolean) {
  // Un accesso sono 2 richieste: il tetto lascia spazio a chi condivide l'IP (rete mobile, uffici).
  if (features.providers.spid) app.use("/spid", limiter(rateLimit, 10 * 60_000, 120), cookieParser(), spidProxy);
}

/** Dopo express.json() e cookie-parser (serve req.cookies). `req.user` arriva dal middleware di sessione. */
export function mountIdentity(app: Express) {
  app.use(spidRouter);
}
