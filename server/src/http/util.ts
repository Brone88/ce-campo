import type { Request } from "express";
import type { z } from "zod";

/** Errore HTTP tipizzato: il gestore globale (app.ts) risponde con `status` e `body`. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: Record<string, unknown>,
  ) {
    super(typeof body.error === "string" ? body.error : "http_error");
  }
}

export const httpError = (status: number, error: string, extra: Record<string, unknown> = {}) =>
  new HttpError(status, { error, ...extra });

/** Valida con zod; 400 `invalid_request` con le segnalazioni. */
export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(400, {
      error: "invalid_request",
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}

export const uuidParam = (req: Request, name: string): string => {
  const v = req.params[name];
  if (typeof v !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
    throw new HttpError(404, { error: "not_found" });
  }
  return v;
};

export const requireUserId = (req: Request): string => {
  if (!req.user) throw new HttpError(401, { error: "unauthenticated" });
  return req.user.id;
};

/** Escape dei caratteri speciali HTML per il testo inserito in un'email. */
export const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Ricava l'indirizzo IP del client (trust proxy gia' configurato in app.ts). */
export const clientIp = (req: Request) => req.ip ?? "unknown";
