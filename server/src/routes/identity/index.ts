import type { Express } from "express";
import { features } from "../../config/env";
import { spidProxy, spidRouter } from "./spid";


/** Prima dei body parser: il proxy inoltra lo stream grezzo all'adapter SPID. */
export function mountIdentityPreJson(app: Express) {
  if (features.providers.spid) app.use("/spid", spidProxy);
}

/** Dopo express.json() e cookie-parser (serve req.cookies). `req.user` arriva dal middleware di sessione. */
export function mountIdentity(app: Express) {
  app.use(spidRouter);
}
