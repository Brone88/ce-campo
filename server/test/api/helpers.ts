import { eq } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { createApp } from "../../src/app";
import { db, pool, schema } from "../../src/db/client";
import "../../src/domain";
import type { AppOptions } from "../../src/http/options";
import { SESSION_COOKIE, SESSION_TTL_MS } from "../../src/http/session";

export { db, pool };
export { lastEmail, lastEmailCode, lastEmailLink, lastPhoneCode, sent } from "../fakes/providers";
export { World, closeDb, plus, slot, answer, bookingOfSearch, checkFor } from "../domain/helpers";

export const app = createApp(db, { rateLimit: false });
export const makeApp = (o: Partial<AppOptions>) => createApp(db, { rateLimit: false, ...o });

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

/** Crea una sessione vera (riga in `sessions`) per l'utente e ne restituisce il token del cookie `cc_session`. */
export async function createTestSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(schema.sessions).values({ id: sha256(token), userId, expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
  return token;
}

/** Cookie di una sessione con l'identita' appena confermata: serve per chiedere il cambio di email o telefono (D68). */
export async function confirmedSessionCookie(userId: string): Promise<string> {
  const token = await createTestSession(userId);
  await db.update(schema.sessions).set({ reauthAt: new Date() }).where(eq(schema.sessions.id, sha256(token)));
  return `${SESSION_COOKIE}=${token}`;
}

/** Valore dell'header `Cookie` per una sessione vera dell'utente. */
export const sessionCookie = async (userId: string) => `${SESSION_COOKIE}=${await createTestSession(userId)}`;

/**
 * Richiesta come un utente, con il cookie di sessione vero (stessa strada del login): il middleware di sessione
 * non ha scorciatoie. La riga di sessione e' creata prima dell'invio della richiesta.
 */
export const as = (userId: string, a = app) => {
  const withSession = (t: request.Test): request.Test => {
    const token = randomBytes(32).toString("base64url");
    const ready = db
      .insert(schema.sessions)
      .values({ id: sha256(token), userId, expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
      .then(() => undefined);
    ready.catch(() => undefined);
    t.set("Cookie", `${SESSION_COOKIE}=${token}`);
    const end = t.end.bind(t);
    t.end = ((fn?: (err: Error | null, res: request.Response) => void) => {
      ready.then(
        () => end(fn),
        (e) => fn?.(e as Error, undefined as never),
      );
      return t;
    }) as typeof t.end;
    return t;
  };
  return {
    get: (p: string) => withSession(request(a).get(p)),
    post: (p: string) => withSession(request(a).post(p)),
    put: (p: string) => withSession(request(a).put(p)),
    patch: (p: string) => withSession(request(a).patch(p)),
    delete: (p: string) => withSession(request(a).delete(p)),
  };
};

/** Server HTTP vero per SSE (supertest non gestisce gli stream). */
export async function listen(a = app): Promise<{ server: Server; base: string; close: () => Promise<void> }> {
  const server = a.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    base: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(fn: () => T | undefined | Promise<T | undefined>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("waitFor timed out");
    await sleep(25);
  }
}
