/**
 * Mount point di tutte le route /api (task 5). Il router della chat PWA (task 4, src/routes/api/chat.ts) si aggancia
 * qui sotto (`api.use("/chat", chatRouter)`): usa `requireUser` da src/http/auth.ts.
 */
import { Router, type Express } from "express";
import { ACK_DEVICE_GRACE_MS, markAlertAcked, markDeviceAcked, verifyAckToken } from "../../channels/push-ack";
import { billingRouter } from "../../billing/checkout";
import { eventsHandler, presenceHandler } from "../../http/events";
import { getMaintenance } from "../../domain/maintenance";
import { maintenanceGuard } from "../../http/maintenance";
import { limiter } from "../../http/ratelimit";
import type { AppOptions } from "../../http/options";
import { authRouter } from "./auth";
import { changesRouter } from "./changes";
import { chatLimiter, chatRouter } from "./chat";
import { fieldPhotosRouter } from "./field-photos";
import { geoRouter } from "./geo";
import { conflictHandler, gestoreRouter } from "./gestore";
import { landingRouter } from "./landing";
import { meRouter } from "./me";
import { playerRouter } from "./player";

export function mountApi(app: Express, opts: AppOptions): Router {
  const api = Router();

  // stato di manutenzione per ruolo (Trello #130): pubblico, lo legge anche chi non ha (piu') una sessione
  api.get("/status", (_req, res) => void res.json(getMaintenance()));
  // 503 «maintenance» per l'utente il cui ruolo e' fermo: prima di ogni router, SSE compreso
  api.use(maintenanceGuard);

  // SSE fuori dai limitatori; richiede la sessione (401 altrimenti).
  api.get("/events", eventsHandler());
  // la presenza e' un POST senza body: stessa protezione Origin delle altre scritture, con il suo limite per IP
  api.post("/events/presence", limiter(opts.rateLimit, 60_000, 120), presenceHandler());

  // conferma di ricezione della push al gestore (Trello #113): chiamata dal service worker senza cookie ne' body (nessun preflight);
  // il token firmato e' l'unica credenziale, risponde sempre 204 (un token non valido non deve dire nulla)
  api.post("/push/ack", limiter(opts.rateLimit, 60_000, 120), async (req, res) => {
    // il dispositivo e' confermato anche con un token scaduto da poco (sino a 7 giorni); l'avviso solo entro la scadenza di 1 h
    const t = verifyAckToken(req.query.t, ACK_DEVICE_GRACE_MS);
    if (t) {
      try {
        await markDeviceAcked(t.subscriptionId);
        if (t.exp > Date.now()) await markAlertAcked(t.kind, t.refId, "push");
      } catch (e) {
        console.error("[push] ack failed:", (e as Error).message);
      }
    }
    res.status(204).end();
  });

  api.use(fieldPhotosRouter()); // pubblico: foto dei campi
  api.use("/auth", authRouter(opts));
  api.use("/geo", geoRouter(opts)); // pubblico: autocompletamento indirizzi
  api.use("/landing", landingRouter(opts)); // pubblico: form di adesione della landing (Trello #73)
  api.use("/me", meRouter(opts));
  api.use("/gestore", gestoreRouter(opts));
  api.use("/billing", billingRouter(opts)); // pagamenti dei piani (Trello #116)
  api.post("/bookings/:id/conflict", conflictHandler);
  api.use(playerRouter());
  api.use(changesRouter());
  api.use("/chat", chatLimiter(opts.rateLimit), chatRouter); // task 4 (PWA chat + transcription)

  app.use("/api", api);
  return api;
}
