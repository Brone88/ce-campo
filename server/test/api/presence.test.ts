/**
 * Trello #104 phase 1: portal presence (POST /api/events/presence), `check.updated` delivery and the push rules for checks.
 * Scoped by id: the test database is shared between files.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { answerCheck, requestMove } from "../../src/domain";
import { setDomainConfig } from "../../src/domain/config";
import { bus } from "../../src/domain/ports";
import { hasLiveConnection, isVisible, liveConnectionCount, setPresenceClock, VISIBLE_TTL_MS } from "../../src/http/events";
import { setupWebPush, setWebPushTransport, teardownWebPush } from "../../src/http/push";
import { bookingOfSearch, delegate, search } from "../domain/helpers";
import { closeDb, db, listen, makeApp, sessionCookie, slot, sleep, waitFor, World } from "./helpers";

afterAll(closeDb);

interface Sse {
  events: Array<{ event: string; data: Record<string, unknown> }>;
  close: () => void;
}

async function openSse(base: string, userId: string, tab?: string): Promise<Sse> {
  const cookie = await sessionCookie(userId);
  return new Promise((resolve, reject) => {
    const events: Sse["events"] = [];
    let raw = "";
    const req = http.get(`${base}/api/events${tab ? `?tab=${tab}` : ""}`, { headers: { Cookie: cookie } }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`status ${res.statusCode}`));
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        raw += chunk;
        const blocks = raw.split("\n\n");
        raw = blocks.pop() ?? "";
        for (const block of blocks) {
          const ev = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (ev && data) events.push({ event: ev, data: JSON.parse(data) as Record<string, unknown> });
        }
      });
      resolve({ events, close: () => req.destroy() });
    });
    req.on("error", (e) => {
      if ((e as NodeJS.ErrnoException).code !== "ECONNRESET") reject(e);
    });
  });
}

async function presence(base: string, userId: string, tab: string, visible: string, headers: Record<string, string> = {}) {
  return fetch(`${base}/api/events/presence?tab=${tab}&visible=${visible}`, { method: "POST", headers: { Cookie: await sessionCookie(userId), ...headers } });
}

describe("POST /api/events/presence", () => {
  it("401 without a session, 403 with a foreign Origin, 400 for bad parameters", async () => {
    const w = new World();
    const s = await w.structure();
    const srv = await listen();
    try {
      const tab = randomUUID();
      expect((await fetch(`${srv.base}/api/events/presence?tab=${tab}&visible=1`, { method: "POST" })).status).toBe(401);
      expect((await presence(srv.base, s.gestoreId, tab, "1", { Origin: "https://evil.example" })).status).toBe(403);
      expect((await presence(srv.base, s.gestoreId, "not-a-uuid", "1")).status).toBe(400);
      expect((await presence(srv.base, s.gestoreId, tab, "2")).status).toBe(400);
      expect((await fetch(`${srv.base}/api/events/presence?visible=1`, { method: "POST", headers: { Cookie: await sessionCookie(s.gestoreId) } })).status).toBe(400);
    } finally {
      await srv.close();
    }
  });

  it("unknown tab or another user's tab: 409 no_connection; an invalid tab on the SSE is ignored, not an error", async () => {
    const w = new World();
    const s = await w.structure();
    const other = await w.structure();
    const srv = await listen();
    try {
      const tab = randomUUID();
      const a = await openSse(srv.base, s.gestoreId, tab);
      const b = await openSse(srv.base, other.gestoreId, "garbage");
      await waitFor(() => (hasLiveConnection(s.gestoreId) && hasLiveConnection(other.gestoreId) ? true : undefined));
      const unknown = await presence(srv.base, s.gestoreId, randomUUID(), "1");
      expect(unknown.status).toBe(409);
      expect(await unknown.json()).toEqual({ error: "no_connection" });
      expect((await presence(srv.base, other.gestoreId, tab, "1")).status).toBe(409); // same tab id, other user
      expect(isVisible(other.gestoreId)).toBe(false);
      a.close();
      b.close();
      await waitFor(() => (hasLiveConnection(s.gestoreId) || hasLiveConnection(other.gestoreId) ? undefined : true));
    } finally {
      await srv.close();
    }
  });

  it("visible for 45 s then expires; visible=0 clears it; one visible tab is enough; each tab has its own state", async () => {
    const w = new World();
    const s = await w.structure();
    const srv = await listen();
    let now = 1_000_000;
    setPresenceClock(() => now);
    try {
      const t1 = randomUUID();
      const t2 = randomUUID();
      const c1 = await openSse(srv.base, s.gestoreId, t1);
      const c2 = await openSse(srv.base, s.gestoreId, t2);
      await waitFor(() => (liveConnectionCount() >= 2 ? true : undefined));
      expect(isVisible(s.gestoreId)).toBe(false);
      expect((await presence(srv.base, s.gestoreId, t1, "1")).status).toBe(204);
      expect(isVisible(s.gestoreId)).toBe(true);
      now += VISIBLE_TTL_MS - 1;
      expect(isVisible(s.gestoreId)).toBe(true);
      now += 2;
      expect(isVisible(s.gestoreId)).toBe(false);
      await presence(srv.base, s.gestoreId, t1, "1");
      await presence(srv.base, s.gestoreId, t2, "1");
      await presence(srv.base, s.gestoreId, t1, "0");
      expect(isVisible(s.gestoreId)).toBe(true); // t2 still visible
      c2.close();
      await waitFor(() => (isVisible(s.gestoreId) ? undefined : true));
      c1.close();
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? undefined : true));
    } finally {
      setPresenceClock(null);
      await srv.close();
    }
  });

  it("same tab reconnecting while the old connection closes afterwards: the new state survives; a new connection starts hidden", async () => {
    const w = new World();
    const s = await w.structure();
    const srv = await listen();
    try {
      const tab = randomUUID();
      const old = await openSse(srv.base, s.gestoreId, tab);
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? true : undefined));
      await presence(srv.base, s.gestoreId, tab, "1");
      expect(isVisible(s.gestoreId)).toBe(true);
      const fresh = await openSse(srv.base, s.gestoreId, tab);
      await waitFor(() => (liveConnectionCount() >= 2 ? true : undefined));
      await presence(srv.base, s.gestoreId, tab, "1");
      old.close(); // the old connection goes away AFTER the new one is declared visible
      await waitFor(() => (liveConnectionCount() === 1 ? true : undefined));
      expect(isVisible(s.gestoreId)).toBe(true);
      fresh.close();
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? undefined : true));
      const again = await openSse(srv.base, s.gestoreId, tab);
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? true : undefined));
      expect(isVisible(s.gestoreId)).toBe(false);
      again.close();
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? undefined : true));
    } finally {
      await srv.close();
    }
  });

  it("rate limit: 120 per minute per IP", async () => {
    const w = new World();
    const s = await w.structure();
    const srv = await listen(makeApp({ rateLimit: true }));
    try {
      const cookie = await sessionCookie(s.gestoreId);
      const tab = randomUUID();
      let last = 0;
      for (let i = 0; i < 125; i++) {
        last = (await fetch(`${srv.base}/api/events/presence?tab=${tab}&visible=1`, { method: "POST", headers: { Cookie: cookie } })).status;
      }
      expect(last).toBe(429);
    } finally {
      await srv.close();
    }
  });
});

describe("check.updated delivery", () => {
  it("reaches the managers of the check's structure and nobody else", async () => {
    const w = new World();
    const s = await w.structure();
    const other = await w.structure();
    const srv = await listen();
    try {
      const g = await openSse(srv.base, s.gestoreId);
      const go = await openSse(srv.base, other.gestoreId);
      await waitFor(() => (hasLiveConnection(s.gestoreId) && hasLiveConnection(other.gestoreId) ? true : undefined));
      const checkId = randomUUID();
      bus.publish({ type: "check.updated", structureId: s.id, checkId });
      await waitFor(() => (g.events.some((e) => e.data.checkId === checkId) ? true : undefined));
      await sleep(100);
      expect(g.events.find((e) => e.data.checkId === checkId)).toMatchObject({ event: "check.updated", data: { structureId: s.id } });
      expect(go.events.some((e) => e.data.checkId === checkId)).toBe(false);
      g.close();
      go.close();
    } finally {
      await srv.close();
    }
  });
});

describe("push for checks follows the portal's visibility", () => {
  it("hidden, expired or tab-less connections get the push; visible, answered or started checks do not", async () => {
    const sent: Array<Record<string, string>> = [];
    setWebPushTransport(async (_sub, payload) => {
      sent.push(JSON.parse(payload) as Record<string, string>);
    });
    expect(setupWebPush()).toBe(true);
    const srv = await listen();
    let now = 5_000_000;
    setPresenceClock(() => now);
    try {
      const w = new World();
      const s = await w.structure();
      const f = await w.field(s.id);
      await db.insert(schema.pushSubscriptions).values({ userId: s.gestoreId, endpoint: `https://fcm.googleapis.com/fcm/send/${s.gestoreId}`, p256dh: "p".repeat(20), auth: "a".repeat(16) });
      const tab = randomUUID();
      const live = await openSse(srv.base, s.gestoreId, tab);
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? true : undefined));
      const mk = async (day: number) => {
        const p = await w.player({ order: [f.id] });
        const start = slot(day);
        await search(p.id, start);
        return start;
      };
      const checkAt = async (start: Date) =>
        (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.structureId, s.id))).find((c) => c.startAt.getTime() === start.getTime())!;
      const pushed = async (n: number) => waitFor(() => (sent.length > n ? true : undefined));

      let n = sent.length;
      await mk(70); // connected, never declared visible
      await pushed(n);

      await presence(srv.base, s.gestoreId, tab, "1");
      n = sent.length;
      const visibleStart = await mk(71);
      await sleep(250);
      expect(sent.length).toBe(n); // visible: no push

      now += VISIBLE_TTL_MS + 1; // expired
      n = sent.length;
      await mk(72);
      await pushed(n);

      await presence(srv.base, s.gestoreId, tab, "1");
      await presence(srv.base, s.gestoreId, tab, "0"); // hidden
      n = sent.length;
      await mk(73);
      await pushed(n);

      live.close();
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? undefined : true));
      const noTab = await openSse(srv.base, s.gestoreId); // no tab id
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? true : undefined));
      n = sent.length;
      await mk(74);
      await pushed(n);
      noTab.close();
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? undefined : true));

      // answered meanwhile: the event is replayed, nothing is sent
      const answered = await checkAt(visibleStart);
      await answerCheck({ checkId: answered.id, answer: "no", actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
      n = sent.length;
      bus.publish({ type: "check.created", structureId: s.id, checkId: answered.id });
      await sleep(250);
      expect(sent.length).toBe(n);

      // started meanwhile
      const lateStart = await mk(75);
      const late = await checkAt(lateStart);
      await db.update(schema.availabilityChecks).set({ startAt: new Date(Date.now() - 1000), endAt: new Date(Date.now() + 3_000_000) }).where(eq(schema.availabilityChecks.id, late.id));
      await sleep(250);
      n = sent.length;
      bus.publish({ type: "check.created", structureId: s.id, checkId: late.id });
      await sleep(250);
      expect(sent.length).toBe(n);
    } finally {
      setPresenceClock(null);
      teardownWebPush();
      setWebPushTransport(null);
      await srv.close();
    }
  });
});

describe("push for move requests and bookings follows the portal's visibility (Trello #108)", () => {
  it("connected but hidden (app in background) gets the push; visible gets none", async () => {
    const sent: Array<Record<string, string>> = [];
    setWebPushTransport(async (_sub, payload) => {
      sent.push(JSON.parse(payload) as Record<string, string>);
    });
    expect(setupWebPush()).toBe(true);
    setDomainConfig({ moveRequests: true });
    const srv = await listen();
    const now = 7_000_000;
    setPresenceClock(() => now);
    try {
      const w = new World();
      const s = await w.structure();
      const f = await w.field(s.id);
      const start = slot(90, 20);
      await delegate(s, f.id, start);
      const p = await w.player({ order: [f.id], auto: true });
      const b = (await bookingOfSearch((await search(p.id, start)).id))!;
      await db.insert(schema.pushSubscriptions).values({ userId: s.gestoreId, endpoint: `https://fcm.googleapis.com/fcm/send/${s.gestoreId}`, p256dh: "p".repeat(20), auth: "a".repeat(16) });
      // the gestore's own booking sweep can push too: count from here
      await sleep(150);
      const tab = randomUUID();
      const live = await openSse(srv.base, s.gestoreId, tab);
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? true : undefined));
      const actor = { userId: p.id, role: "player" as const, channel: "pwa" as const };
      const count = (title: string) => sent.filter((m) => m.title === title).length;

      // connected, never declared visible: both pushes go out
      const r1 = (await requestMove({ bookingId: b.id, startAt: slot(90, 22), actor })) as { requestId: string };
      await waitFor(() => (count("Richiesta di spostamento") >= 1 ? true : undefined));
      bus.publish({ type: "booking.committed", userId: p.id, bookingId: b.id, structureId: s.id });
      await waitFor(() => (count("Prenotazione effettuata") >= 1 ? true : undefined));
      // il clic porta alla pagina della prenotazione, non al dialog del Calendario (Trello #120)
      expect(sent.find((m) => m.title === "Prenotazione effettuata")?.url).toBe(`/gestore/prenotazioni/${b.id}`);

      // visible: nothing
      await presence(srv.base, s.gestoreId, tab, "1");
      expect(isVisible(s.gestoreId)).toBe(true);
      const moves = count("Richiesta di spostamento");
      const books = count("Prenotazione effettuata");
      bus.publish({ type: "booking.committed", userId: p.id, bookingId: b.id, structureId: s.id });
      bus.publish({ type: "move.requested", structureId: s.id, requestId: r1.requestId });
      await sleep(300);
      expect(count("Richiesta di spostamento")).toBe(moves);
      expect(count("Prenotazione effettuata")).toBe(books);

      // hidden again: back to pushing
      await presence(srv.base, s.gestoreId, tab, "0");
      bus.publish({ type: "move.requested", structureId: s.id, requestId: r1.requestId });
      await waitFor(() => (count("Richiesta di spostamento") > moves ? true : undefined));
      live.close();
    } finally {
      setPresenceClock(null);
      setDomainConfig({ moveRequests: false });
      teardownWebPush();
      setWebPushTransport(null);
      await srv.close();
    }
  });
});

describe("push for checks with two managers of one structure", () => {
  async function twoManagers(w: World) {
    const s = await w.structure();
    const f = await w.field(s.id);
    const [second] = await db
      .insert(schema.users)
      .values({ role: "gestore", name: "Secondo", email: `m-${randomUUID()}@test.local`, emailVerifiedAt: new Date(), phoneE164: `+39333${Math.floor(1000000 + Math.random() * 8999999)}`, phoneVerifiedAt: new Date() })
      .returning();
    await db.insert(schema.structureMembers).values({ structureId: s.id, userId: second!.id, role: "staff" });
    const ep = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
    for (const id of [s.gestoreId, second!.id]) await db.insert(schema.pushSubscriptions).values({ userId: id, endpoint: ep(id), p256dh: "p".repeat(20), auth: "a".repeat(16) });
    return { s, f, first: s.gestoreId, second: second!.id, ep };
  }

  it("one manager visible, the other hidden: only the hidden one is pushed", async () => {
    const endpoints: string[] = [];
    setWebPushTransport(async (sub) => {
      endpoints.push(sub.endpoint);
    });
    expect(setupWebPush()).toBe(true);
    const srv = await listen();
    try {
      const w = new World();
      const x = await twoManagers(w);
      const tabA = randomUUID();
      const tabB = randomUUID();
      const a = await openSse(srv.base, x.first, tabA);
      const b = await openSse(srv.base, x.second, tabB);
      await waitFor(() => (hasLiveConnection(x.first) && hasLiveConnection(x.second) ? true : undefined));
      expect((await presence(srv.base, x.first, tabA, "1")).status).toBe(204);
      const p = await w.player({ order: [x.f.id] });
      await search(p.id, slot(80));
      await waitFor(() => (endpoints.includes(x.ep(x.second)) ? true : undefined));
      await sleep(250);
      expect(endpoints.filter((e) => e === x.ep(x.first))).toHaveLength(0);
      expect(endpoints.filter((e) => e === x.ep(x.second))).toHaveLength(1);
      a.close();
      b.close();
    } finally {
      teardownWebPush();
      setWebPushTransport(null);
      await srv.close();
    }
  });

  it.each(["answered", "started"] as const)("two hidden managers, the check is %s while the first push is being sent: the second gets nothing", async (how) => {
    const endpoints: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let firstStarted!: () => void;
    const started = new Promise<void>((r) => (firstStarted = r));
    const w = new World();
    const x = await twoManagers(w);
    const order = [x.ep(x.first), x.ep(x.second)];
    setWebPushTransport(async (sub) => {
      endpoints.push(sub.endpoint);
      if (endpoints.length === 1) {
        firstStarted();
        await gate; // the first push is "in flight"
      }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      expect(setupWebPush()).toBe(true);
      const p = await w.player({ order: [x.f.id] });
      const start = slot(how === "answered" ? 81 : 82);
      await search(p.id, start);
      // bounded: if no push is ever sent the test fails clearly instead of hanging
      await Promise.race([
        started,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("the first push was never sent")), 5000);
        }),
      ]);
      const check = (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.structureId, x.s.id))).find((c) => c.startAt.getTime() === start.getTime())!;
      if (how === "answered") await answerCheck({ checkId: check.id, answer: "no", actor: { userId: x.first, role: "gestore", channel: "pwa" } });
      else await db.update(schema.availabilityChecks).set({ startAt: new Date(Date.now() - 1000), endAt: new Date(Date.now() + 3_000_000) }).where(eq(schema.availabilityChecks.id, check.id));
      release();
      await sleep(400);
      expect(endpoints).toHaveLength(1);
      expect(order).toContain(endpoints[0]);
    } finally {
      clearTimeout(timer);
      release(); // the gate is always opened, whatever failed
      teardownWebPush();
      setWebPushTransport(null);
      setPresenceClock(null);
    }
  });
});
