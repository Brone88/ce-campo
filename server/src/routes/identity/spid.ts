import http from "node:http";
import express, { Router, type RequestHandler } from "express";
import { env, features } from "../../config/env";
import { safeEqual } from "../../channels/secrets";
import { beginIdentity, completeIdentity, storeIdentityResult } from "./flow";

/** Host dell'adapter nella rete Docker (servizio `spid-express-app`). */
const ADAPTER_HOST = "spid-express-app";
const ADAPTER_PORT = 3000;

/** Reverse proxy /spid -> adapter (montare PRIMA dei body parser). */
export const spidProxy: RequestHandler = (req, res) => {
  const proxyReq = http.request(
    {
      hostname: ADAPTER_HOST,
      port: ADAPTER_PORT,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `${ADAPTER_HOST}:${ADAPTER_PORT}`, "x-forwarded-host": req.headers.host, "x-forwarded-proto": "https" },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on("error", (error) => {
    console.error("SPID proxy error:", error.message);
    if (!res.headersSent) res.status(502).json({ error: "SPID service unavailable" });
  });
  req.pipe(proxyReq);
};

export const spidRouter: Router = Router();

spidRouter.get("/identity/spid/start", async (req, res, next) => {
  try {
    if (!features.providers.spid) return res.status(503).json({ error: "spid_unavailable" });
    if (!(await beginIdentity(req, res, "SPID"))) return;
    res.redirect(`/spid/login?entityID=${encodeURIComponent(env.SPID_IDP_ENTITY_ID ?? "xx_testenv2")}`);
  } catch (e) {
    next(e);
  }
});

/** Chiamato dall'adapter (rete interna) con X-SPID-Internal-Secret. */
spidRouter.post("/internal/identity/spid", express.json({ limit: "32kb" }), async (req, res, next) => {
  try {
    if (!env.SPID_INTERNAL_SECRET || !safeEqual(req.get("x-spid-internal-secret"), env.SPID_INTERNAL_SECRET)) return res.sendStatus(401);
    const { resultToken, name, familyName, fiscalNumber } = req.body ?? {};
    if (typeof resultToken !== "string" || typeof fiscalNumber !== "string" || !resultToken || !fiscalNumber) return res.sendStatus(400);
    await storeIdentityResult("SPID", { resultToken, name, familyName, fiscalNumber });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

spidRouter.get("/identity/spid/complete", (req, res, next) => {
  completeIdentity(req, res, "SPID").catch(next);
});
