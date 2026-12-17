import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderError } from "../../src/metering/providers/errors";
import { ADHESION_RECIPIENT } from "../../src/routes/api/landing";
import { failNext, sent } from "../fakes/providers";
import { brand, env } from "../../src/config/env";
import { domainConfig } from "../../src/domain/config";
import { resetConfig } from "../domain/helpers";
import { app, makeApp } from "./helpers";

const valid = { firstName: "Mario", lastName: "Rossi", email: "mario@example.it", message: "Abbiamo 3 campi", consent: true };
const post = (body: unknown, a = app) => request(a).post("/api/landing/adesione").set("Origin", "https://landing.brugno.it").send(body as object);

describe("POST /api/landing/adesione (pubblico)", () => {
  it("204 e un'email al titolare con oggetto e dati", async () => {
    const res = await post(valid);
    expect(res.status).toBe(204);
    expect(sent.emails).toHaveLength(1);
    const mail = sent.emails[0]!;
    expect(mail.to).toBe(ADHESION_RECIPIENT);
    expect(mail.subject).toBe("Nuova richiesta di adesione: Mario Rossi");
    expect(mail.html).toContain("mailto:mario@example.it");
    expect(mail.html).toContain("Abbiamo 3 campi");
  });

  it("senza messaggio mostra il trattino; i newline diventano <br>", async () => {
    await post({ ...valid, message: "" });
    expect(sent.emails[0]!.html).toContain("—");
    await post({ ...valid, message: "riga1\nriga2" });
    expect(sent.emails[1]!.html).toContain("riga1<br>riga2");
  });

  it("escapa l'HTML nel messaggio e nel nome", async () => {
    await post({ ...valid, firstName: "<b>Mar</b>", message: "<script>alert(1)</script>" });
    const mail = sent.emails[0]!;
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<b>Mar</b>");
    expect(mail.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(mail.html).toContain("&lt;b&gt;Mar&lt;/b&gt;");
  });

  it("400 con i campi non validi", async () => {
    const res = await post({ ...valid, email: "non-una-email", consent: false });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_request");
    expect([...res.body.fields].sort()).toEqual(["consent", "email"]);
    const missing = await post({ email: "a@b.it", consent: true });
    expect([...missing.body.fields].sort()).toEqual(["firstName", "lastName"]);
    expect(sent.emails).toHaveLength(0);
  });

  it("honeypot: 204 e nessuna email, anche con il resto non valido", async () => {
    expect((await post({ ...valid, website: "http://spam.example" })).status).toBe(204);
    expect((await post({ website: "x" })).status).toBe(204);
    expect(sent.emails).toHaveLength(0);
  });

  it("502 se l'email non parte", async () => {
    failNext.email = new ProviderError("giu", "resend", true);
    const res = await post(valid);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: "email_unavailable" });
  });

  it("429 dopo 5 invii dallo stesso IP", async () => {
    const limited = makeApp({ rateLimit: true });
    for (let i = 0; i < 5; i++) expect((await post(valid, limited)).status).toBe(204);
    const res = await post(valid, limited);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "rate_limited" });
  });
});

describe("messaggio", () => {
  it("massimo 1000 caratteri", async () => {
    expect((await post({ ...valid, message: "a".repeat(1000) })).status).toBe(204);
    const res = await post({ ...valid, message: "a".repeat(1001) });
    expect(res.status).toBe(400);
    expect(res.body.fields).toEqual(["message"]);
  });
});

describe("GET /api/landing/config (pubblico)", () => {
  afterEach(() => resetConfig());

  it("forma della risposta e cache di 5 minuti", async () => {
    const res = await request(app).get("/api/landing/config").set("Origin", "https://landing.brugno.it");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
    expect(res.body).toEqual({
      appUrl: new URL(env.WEB_BASE_URL).origin,
      agentName: brand.agentName,
      agentNameMid: brand.agentNameMid,
      plans: {
        player: { trialDays: domainConfig.playerTrialDays, priceEur: domainConfig.playerPlanPriceEur },
        gestore: { trialDays: domainConfig.gestoreTrialDays, priceEur: domainConfig.gestorePlanPriceEur },
      },
    });
  });

  it("riflette i valori impostati dall'admin", async () => {
    domainConfig.playerPlanPriceEur = 7.5;
    domainConfig.gestoreTrialDays = 21;
    const res = await request(app).get("/api/landing/config");
    expect(res.body.plans.player.priceEur).toBe(7.5);
    expect(res.body.plans.gestore.trialDays).toBe(21);
  });
});
