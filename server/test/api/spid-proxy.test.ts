/** Proxy /spid verso l'adapter (filtro dei percorsi), legame fra esito SPID e tentativo, intestazioni di sicurezza. */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema } from "../../src/db/client";
import { PENDING_COOKIE, relayStateOf } from "../../src/routes/identity/flow";
import { app, closeDb, db, makeApp, sessionCookie } from "./helpers";

const { users } = schema;
const IDP = "xx_testenv2"; // default fuori da production
const TOKEN = "a".repeat(64);
const PENDING = `${PENDING_COOKIE}=${TOKEN}`;

let adapter: http.Server;
let seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];

beforeAll(async () => {
  adapter = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      res.writeHead(302, { location: "https://idp.test/sso", "x-powered-by": "Express" }).end();
    });
  });
  await new Promise<void>((r) => adapter.listen(0, "127.0.0.1", r));
  const { port } = adapter.address() as AddressInfo;
  const original = http.request;
  vi.spyOn(http, "request").mockImplementation(((opts: http.RequestOptions, ...rest: unknown[]) =>
    (original as (...a: unknown[]) => http.ClientRequest)(opts?.hostname === "spid-express-app" ? { ...opts, hostname: "127.0.0.1", port } : opts, ...rest)) as typeof http.request);
});
beforeEach(() => {
  seen = [];
});
afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise((r) => adapter.close(r));
  await closeDb();
});

describe("proxy /spid", () => {
  it("forwards the login of the configured IdP, adding the RelayState and dropping session and credentials", async () => {
    const res = await request(app)
      .get(`/spid/login?entityID=${IDP}&authLevel=SpidL3&SAMLResponse=x&RelayState=altro`)
      .set("Cookie", `cc_session=segreto; ${PENDING}`)
      .set("Authorization", "Bearer x")
      .set("X-SPID-Internal-Secret", "x");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://idp.test/sso");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(`/login?entityID=${IDP}&RelayState=${relayStateOf(TOKEN)}`);
    for (const h of ["cookie", "authorization", "x-spid-internal-secret"]) expect(seen[0]!.headers[h]).toBeUndefined();
  });

  it.each([
    "/spid/login",
    "/spid/login?entityID=altro",
    `/spid/login?entityID=${IDP}&entityID=altro`,
    `/spid/login?entityID=altro&entityID=${IDP}`,
    `/spid/login?entityID[]=${IDP}`,
    `/spid/login?entityid=${IDP}`,
    `/spid/Login?entityID=${IDP}`,
    `/spid/%6cogin?entityID=${IDP}`,
    `/spid//login?entityID=${IDP}`,
    `/spid/login/?entityID=${IDP}`,
    `/spid/./login?entityID=${IDP}`,
    "/spid",
    "/spid/",
    "/spid/acs",
    "/spid/refresh",
    "/spid/REFRESH",
    "/spid/success",
    "/spid/error",
    "/spid/metadata/..%2frefresh",
  ])("does not forward GET %s", async (path) => {
    const res = await request(app).get(path).set("Cookie", PENDING);
    expect(res.status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it("without the pending-identity cookie the login goes back to the web app", async () => {
    const res = await request(app).get(`/spid/login?entityID=${IDP}`);
    expect(res.headers.location).toBe("http://localhost:5173/verifiche?identity=error");
    expect(seen).toHaveLength(0);
  });

  it("forwards /acs without cookies (cross-site POST), body untouched and only for the configured IdP", async () => {
    await request(app).post("/spid/acs?entityID=altro&SAMLRequest=x").type("form").send("SAMLResponse=abc%3D&RelayState=r");
    expect(seen).toMatchObject([{ method: "POST", url: `/acs?entityID=${IDP}`, body: "SAMLResponse=abc%3D&RelayState=r" }]);
  });

  it("forwards GET /metadata and POST /logout, not the other methods", async () => {
    await request(app).get("/spid/metadata?x=1");
    await request(app).post("/spid/logout");
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /metadata", "POST /logout"]);
    expect((await request(app).post("/spid/login").set("Cookie", PENDING)).status).toBe(404);
    expect((await request(app).put("/spid/acs")).status).toBe(404);
    expect(seen).toHaveLength(2);
  });

  it("limits the requests per IP", async () => {
    const limited = makeApp({ rateLimit: true });
    const statuses = [];
    for (let i = 0; i < 121; i++) statuses.push((await request(limited).get("/spid/refresh")).status);
    expect(statuses[119]).toBe(404);
    expect(statuses[120]).toBe(429);
  });
});

describe("SPID result binding", () => {
  let n = 0;
  const player = async () =>
    (await db.insert(users).values({ role: "player", name: "Ada", email: `spid-${randomUUID()}@test.local` }).returning())[0]!.id;

  async function start(userId: string) {
    const session = await sessionCookie(userId);
    const res = await request(app).get("/identity/spid/start").set("Cookie", session);
    const cookies = res.headers["set-cookie"] as unknown as string[];
    const token = cookies.map((c) => new RegExp(`^${PENDING_COOKIE}=([^;]+)`).exec(c)?.[1]).find(Boolean)!;
    return { session, token };
  }
  async function deliver(relayState?: string) {
    const resultToken = `result-${process.pid}-${Date.now()}-${++n}`;
    const res = await request(app)
      .post("/internal/identity/spid")
      .set("X-SPID-Internal-Secret", "spid-internal-test")
      .send({ resultToken, relayState, name: "Ada", familyName: "Rossi", fiscalNumber: `TEST${resultToken}` });
    expect(res.status).toBe(200);
    return resultToken;
  }
  const complete = (a: { session: string; token: string }, result: string) =>
    request(app).get(`/identity/spid/complete?result=${result}`).set("Cookie", `${a.session}; ${PENDING_COOKIE}=${a.token}`);
  const verifiedAt = async (id: string) => (await db.select({ at: users.identityVerifiedAt }).from(users).where(eq(users.id, id)))[0]!.at;

  it("binds the identity when the result belongs to the same attempt", async () => {
    const user = await player();
    const attempt = await start(user);
    const res = await complete(attempt, await deliver(relayStateOf(attempt.token)));
    expect(res.headers.location).toContain("identity=ok");
    expect(await verifiedAt(user)).not.toBeNull();
  });

  it("refuses the result of another attempt, or one without RelayState", async () => {
    const victim = await player();
    const attacker = await player();
    const other = await start(attacker);
    for (const relayState of [relayStateOf(other.token), undefined]) {
      const attempt = await start(victim);
      const res = await complete(attempt, await deliver(relayState));
      expect(res.headers.location).toContain("identity=error");
      expect(await verifiedAt(victim)).toBeNull();
    }
  });
});

describe("security headers", () => {
  it.each(["/healthz", "/api/config", "/non-esiste", "/spid/refresh"])("are set on %s", async (path) => {
    const { headers } = await request(app).get(path);
    expect(headers).toMatchObject({
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    });
    expect(headers["x-powered-by"]).toBeUndefined();
    expect(headers["strict-transport-security"]).toBeUndefined(); // PUBLIC_BASE_URL http nei test
  });

  it("HSTS only when PUBLIC_BASE_URL is https", async () => {
    const { env } = await import("../../src/config/env");
    const before = env.PUBLIC_BASE_URL;
    try {
      (env as { PUBLIC_BASE_URL: string }).PUBLIC_BASE_URL = "https://api.example.com";
      expect((await request(makeApp({})).get("/healthz")).headers["strict-transport-security"]).toBe("max-age=31536000");
    } finally {
      (env as { PUBLIC_BASE_URL: string }).PUBLIC_BASE_URL = before;
    }
  });
});
