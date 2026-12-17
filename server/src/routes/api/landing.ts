/** /api/landing/* — form di adesione delle strutture dalla landing statica (Trello #73): email al titolare, nessun salvataggio. */
import { Router } from "express";
import { landingJoinRequest, type LandingConfigResponse } from "@cecampo/shared";
import { brand, env } from "../../config/env";
import { domainConfig } from "../../domain/config";
import { ProviderError } from "../../metering/providers/errors";
import { sendEmail } from "../../metering/providers/resend";
import type { AppOptions } from "../../http/options";
import { limiter } from "../../http/ratelimit";
import { escapeHtml, httpError } from "../../http/util";

/** Destinatario delle richieste di adesione (per ora nel codice). */
export const ADHESION_RECIPIENT = "br.one988@gmail.com";

const nl2br = (s: string) => escapeHtml(s).replace(/\r?\n/g, "<br>");

export function landingRouter(opts: AppOptions): Router {
  const r = Router();
  const configLimit = limiter(opts.rateLimit, 60_000, 60);
  const joinLimit = limiter(opts.rateLimit, 60 * 60_000, 5);

  /** Dati dinamici per la landing: URL dell'app, nome dell'agente, piani con i valori che l'admin ha impostato adesso. */
  r.get("/config", configLimit, (_req, res) => {
    const body: LandingConfigResponse = {
      appUrl: new URL(env.WEB_BASE_URL).origin,
      agentName: brand.agentName,
      agentNameMid: brand.agentNameMid,
      plans: {
        player: { trialDays: domainConfig.playerTrialDays, priceEur: domainConfig.playerPlanPriceEur },
        gestore: { trialDays: domainConfig.gestoreTrialDays, priceEur: domainConfig.gestorePlanPriceEur },
      },
    };
    res.set("Cache-Control", "public, max-age=300").json(body);
  });

  r.post("/adesione", joinLimit, async (req, res) => {
    const body: Record<string, unknown> = req.body && typeof req.body === "object" ? req.body : {};
    // honeypot: un bot compila il campo nascosto; risposta di successo, nulla viene inviato
    if (typeof body.website === "string" && body.website !== "") return void res.status(204).end();

    const parsed = landingJoinRequest.safeParse(body);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "")).filter(Boolean))];
      throw httpError(400, "invalid_request", { fields });
    }
    const { firstName, lastName, email, message } = parsed.data;
    const when = new Intl.DateTimeFormat("it-IT", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Rome" }).format(new Date());
    const html = [
      `<p><strong>Nome:</strong> ${escapeHtml(firstName)}</p>`,
      `<p><strong>Cognome:</strong> ${escapeHtml(lastName)}</p>`,
      `<p><strong>Email:</strong> <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></p>`,
      `<p><strong>Messaggio:</strong><br>${message ? nl2br(message) : "—"}</p>`,
      `<p><small>Ricevuta il ${escapeHtml(when)} (Europe/Rome)</small></p>`,
    ].join("\n");
    try {
      await sendEmail({ to: ADHESION_RECIPIENT, subject: `Nuova richiesta di adesione: ${firstName} ${lastName}`.replace(/[\r\n]+/g, " "), html });
    } catch (e) {
      if (e instanceof ProviderError) throw httpError(502, "email_unavailable");
      throw e;
    }
    res.status(204).end();
  });

  return r;
}
