import cookieParser from "cookie-parser";
import cors from "cors";
import { sql } from "drizzle-orm";
import express, { type ErrorRequestHandler, type Express } from "express";
import { brand, env } from "./config/env";
import { domainConfig } from "./domain/config";
import { corsAllowList, buildAppConfig } from "./config/parse";
import type { Db } from "./db/client";
import { resolveOptions, type AppOptions } from "./http/options";
import { adminSessionMiddleware, csrfProtection, sessionMiddleware } from "./http/session";
import { HttpError } from "./http/util";
import { mountAdmin } from "./routes/admin";
import { mountApi } from "./routes/api";
import { mountIdentity, mountIdentityPreJson } from "./routes/identity";
import { mountWebhooks } from "./routes/webhooks";

function trustProxyValue(v: string): boolean | number | string {
  if (v === "true") return true;
  if (v === "false") return false;
  return /^\d+$/.test(v) ? Number(v) : v;
}

export function createApp(db: Db, options: Partial<AppOptions> = {}): Express {
  const opts = resolveOptions(options);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxyValue(env.TRUST_PROXY));

  // L'API risponde JSON, immagini e redirect, mai pagine: la CSP blocca tutto. Non tocca le foto caricate dalla PWA
  // (vale la CSP della pagina che le mostra) ne' SPID (redirect e XML; le pagine sono dell'IdP, su un'altra origine).
  const hsts = env.PUBLIC_BASE_URL.startsWith("https://");
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      ...(hsts ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    });
    next();
  });

  // Allow-list sempre attiva: origine di WEB_BASE_URL + CORS_ORIGINS (normalizzate in parseEnv).
  // Le richieste same-origin non portano Origin e non ne risentono. Il manifest ha un CORS proprio (senza credenziali).
  const origins = corsAllowList(env);
  const apiCors = cors({ origin: origins, credentials: true });
  app.use((req, res, next) => (req.path === "/manifest.webmanifest" ? next() : apiCors(req, res, next)));

  app.get("/healthz", async (_req, res) => {
    try {
      await db.execute(sql`select 1`);
      res.json({ ok: true, db: "up" });
    } catch {
      res.status(503).json({ ok: false, db: "down" });
    }
  });

  app.get("/api/config", (_req, res) => {
    const config = buildAppConfig(env);
    // the runtime value (tests, later the admin settings) wins over the env default
    res.json({ ...config, features: { ...config.features, moveRequests: domainConfig.moveRequests } });
  });

  // Il manifest descrive la PWA, che vive sull'origine web (WEB_BASE_URL): start_url, scope e icone sono URL assoluti.
  // Con FE e API su origini diverse il <link rel="manifest"> lo carica cross-origin, quindi serve il CORS (GET, senza credenziali).
  const webUrl = (path: string) => new URL(path, env.WEB_BASE_URL).toString();
    app.get("/manifest.webmanifest", cors({ origin: origins, methods: ["GET"], credentials: false }), (_req, res) => {
    res.type("application/manifest+json").json({
      name: brand.serviceName,
      short_name: brand.serviceName,
      description: brand.tagline,
      start_url: webUrl("/"),
      scope: webUrl("/"),
      display: "standalone",
      theme_color: "#123c2e",
      background_color: "#f6f6ef",
      // ?v=N: alzarlo a ogni cambio di icona (anche in web/index.html, landing/index.html, web/src/sw.ts) — i browser tengono le icone in cache.
      icons: [
        { src: webUrl("/icons/icon-192.png?v=3"), sizes: "192x192", type: "image/png" },
        { src: webUrl("/icons/icon-512.png?v=3"), sizes: "512x512", type: "image/png" },
        { src: webUrl("/icons/icon-maskable-192.png?v=3"), sizes: "192x192", type: "image/png", purpose: "maskable" },
        { src: webUrl("/icons/icon-maskable-512.png?v=3"), sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    });
  });

  // Prima dei body parser: proxy SPID e webhook (raw body per la firma Telnyx).
  mountIdentityPreJson(app, opts.rateLimit);
  mountWebhooks(app);

  app.use(express.json());
  app.use(cookieParser());

  // Sessione (utente e admin) e CSRF per ogni route sotto: identity, /api, /admin/api.
  app.use(sessionMiddleware);
  app.use(adminSessionMiddleware);
  app.use(csrfProtection);

  mountIdentity(app);
  mountApi(app, opts);
  mountAdmin(app, opts);

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) return;
    if (err instanceof HttpError) return void res.status(err.status).json(err.body);
    const status = typeof err?.status === "number" && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error("[error]", err);
    res.status(status).json({ error: status >= 500 ? "internal_error" : status === 400 ? "invalid_json" : (err?.type ?? err?.message ?? "error") });
  };
  app.use(onError);

  return app;
}
