import http from "node:http";
import express, { Router, type RequestHandler } from "express";
import { env, features } from "../../config/env";
import { SPID_TEST_IDP_ENTITY_ID } from "../../config/parse";
import { safeEqual } from "../../channels/secrets";
import { beginIdentity, completeIdentity, PENDING_COOKIE, relayStateOf, storeIdentityResult, webUrl } from "./flow";

/** Host dell'adapter nella rete Docker (servizio `spid-express-app`). */
const ADAPTER_HOST = "spid-express-app";
const ADAPTER_PORT = 3000;

/** IdP usato: quello configurato; l'IdP di test e' il default in dev e staging (in production `parseEnv` lo rifiuta). */
const idpEntityId = () => env.SPID_IDP_ENTITY_ID ?? SPID_TEST_IDP_ENTITY_ID;

/**
 * Percorso da chiedere all'adapter, o `null` se la richiesta non e' ammessa. Si confronta il percorso grezzo (niente
 * maiuscole, codifiche o barre doppie) e la query si ricostruisce da zero: cosi' l'adapter non riceve mai un entityID
 * ripetuto, un altro IdP, un authLevel o una SAMLResponse in query. /refresh, /success ed /error restano interni.
 */
export function adapterPath(method: string, url: string, pendingToken: string | undefined): string | null {
  const q = url.indexOf("?");
  const path = q < 0 ? url : url.slice(0, q);
  const entity = `entityID=${encodeURIComponent(idpEntityId())}`;
  switch (`${method} ${path}`) {
    case "GET /login": {
      const asked = new URLSearchParams(q < 0 ? "" : url.slice(q + 1)).getAll("entityID");
      if (!pendingToken || asked.length !== 1 || asked[0] !== idpEntityId()) return null;
      return `/login?${entity}&RelayState=${relayStateOf(pendingToken)}`;
    }
    case "POST /acs": // con l'entityID l'adapter accetta solo le firme di quell'IdP, non di tutti quelli che conosce
      return `/acs?${entity}`;
    case "GET /metadata":
    case "POST /logout":
      return path;
    default:
      return null;
  }
}

/** Reverse proxy /spid -> adapter (montare PRIMA dei body parser, dopo cookie-parser). */
export const spidProxy: RequestHandler = (req, res) => {
  const pending: unknown = req.cookies?.[PENDING_COOKIE];
  const pendingToken = typeof pending === "string" && pending ? pending : undefined;
  const path = adapterPath(req.method, req.url, pendingToken);
  if (!path) {
    // Tentativo scaduto o pagina riaperta dalla cronologia: si torna alla web app, non a un errore JSON.
    if (req.method === "GET" && req.path === "/login" && !pendingToken) return void res.redirect(webUrl(false));
    return void res.status(404).json({ error: "not_found" });
  }
  // All'adapter non servono la sessione dell'utente ne' credenziali: si inoltra il resto.
  const { cookie: _cookie, authorization: _authorization, "x-spid-internal-secret": _secret, ...headers } = req.headers;
  const proxyReq = http.request(
    {
      hostname: ADAPTER_HOST,
      port: ADAPTER_PORT,
      path,
      method: req.method,
      headers: { ...headers, host: `${ADAPTER_HOST}:${ADAPTER_PORT}`, "x-forwarded-host": req.headers.host, "x-forwarded-proto": "https" },
    },
    (proxyRes) => {
      const { "x-powered-by": _powered, ...resHeaders } = proxyRes.headers;
      res.writeHead(proxyRes.statusCode || 502, resHeaders);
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
    res.redirect(`/spid/login?entityID=${encodeURIComponent(idpEntityId())}`);
  } catch (e) {
    next(e);
  }
});

/** Chiamato dall'adapter (rete interna) con X-SPID-Internal-Secret. */
spidRouter.post("/internal/identity/spid", express.json({ limit: "32kb" }), async (req, res, next) => {
  try {
    if (!env.SPID_INTERNAL_SECRET || !safeEqual(req.get("x-spid-internal-secret"), env.SPID_INTERNAL_SECRET)) return res.sendStatus(401);
    const { resultToken, relayState, name, familyName, fiscalNumber } = req.body ?? {};
    if (typeof resultToken !== "string" || typeof fiscalNumber !== "string" || !resultToken || !fiscalNumber) return res.sendStatus(400);
    await storeIdentityResult("SPID", {
      resultToken,
      relayState: typeof relayState === "string" ? relayState : undefined,
      name,
      familyName,
      fiscalNumber,
    });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

spidRouter.get("/identity/spid/complete", (req, res, next) => {
  completeIdentity(req, res, "SPID").catch(next);
});
