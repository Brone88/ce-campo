import { rateLimit } from "express-rate-limit";
import type { Request, RequestHandler } from "express";

/**
 * Limitatore in memoria per IP. `trustProxy: false` nella validazione: la configurazione di `trust proxy`
 * (TRUST_PROXY) e' decisa dall'operatore in app.ts; la libreria si limita a non lamentarsi di `true`.
 */
export function limiter(
  enabled: boolean,
  windowMs: number,
  limit: number,
  error = "rate_limited",
  extra: { keyGenerator?: (req: Request) => string; skipSuccessfulRequests?: boolean } = {},
): RequestHandler {
  if (!enabled) return (_req, _res, next) => next();
  return rateLimit({
    ...extra,
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { trustProxy: false },
    message: { error },
  });
}
