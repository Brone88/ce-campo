/**
 * Mount point di tutte le route /api (task 5). Il router della chat PWA (task 4, src/routes/api/chat.ts) si aggancia
 * qui sotto (`api.use("/chat", chatRouter)`): usa `requireUser` da src/http/auth.ts.
 */
import { Router, type Express } from "express";
import { eventsHandler } from "../../http/events";
import type { AppOptions } from "../../http/options";
import { authRouter } from "./auth";
import { changesRouter } from "./changes";
import { chatRouter } from "./chat";
import { fieldPhotosRouter } from "./field-photos";
import { geoRouter } from "./geo";
import { conflictHandler, gestoreRouter } from "./gestore";
import { meRouter } from "./me";
import { playerRouter } from "./player";

export function mountApi(app: Express, opts: AppOptions): Router {
  const api = Router();

  // SSE fuori dai limitatori; richiede la sessione (401 altrimenti).
  api.get("/events", eventsHandler());

  api.use(fieldPhotosRouter()); // pubblico: foto dei campi
  api.use("/auth", authRouter(opts));
  api.use("/geo", geoRouter(opts)); // pubblico: autocompletamento indirizzi
  api.use("/me", meRouter(opts));
  api.use("/gestore", gestoreRouter(opts));
  api.post("/bookings/:id/conflict", conflictHandler);
  api.use(playerRouter());
  api.use(changesRouter());
  api.use("/chat", chatRouter); // task 4 (PWA chat + transcription)

  app.use("/api", api);
  return api;
}
