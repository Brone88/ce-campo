import { rateLimit } from "express-rate-limit";
import type { RequestHandler } from "express";

/**
 * Limitatore in memoria per IP. `trustProxy: false` nella validazione: la configurazione di `trust proxy`
 * (TRUST_PROXY) e' decisa dall'operatore in app.ts; la libreria si limita a non lamentarsi di `true`.
 */
export function limiter(enabled: boolean, windowMs: number, limit: number, error = "rate_limited"): RequestHandler {
  if (!enabled) return (_req, _res, next) => next();
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { trustProxy: false },
    message: { error },
  });
}
