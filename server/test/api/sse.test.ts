import http from "node:http";
import express from "express";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { deliversTo, eventsHandler, hasLiveConnection, liveConnectionCount } from "../../src/http/events";
import { setupWebPush, setWebPushTransport, teardownWebPush } from "../../src/http/push";
import { cancelMoveRequest, requestMove } from "../../src/domain";
import { setDomainConfig } from "../../src/domain/config";
import { answer, bookingOfSearch, delegate, search } from "../domain/helpers";
import { closeDb, db, listen, sessionCookie, slot, sleep, waitFor, World } from "./helpers";

afterAll(closeDb);

interface Sse {
  events: Array<{ event: string; data: Record<string, unknown> }>;
  raw: () => string;
  close: () => void;
}

/** Apre GET /api/events e accumula gli eventi ricevuti. */
async function openSse(base: string, userId: string): Promise<Sse> {
  const cookie = await sessionCookie(userId);
  return new Promise((resolve, reject) => {
    const events: Sse["events"] = [];
    let raw = "";
    const req = http.get(`${base}/api/events`, { headers: { Cookie: cookie } }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`status ${res.statusCode}`));
      expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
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
      resolve({ events, raw: () => raw, close: () => req.destroy() });
    });
    req.on("error", (e) => {
      if ((e as NodeJS.ErrnoException).code !== "ECONNRESET") reject(e);
    });
  });
}

describe("SSE /api/events", () => {
  it("booking.committed reaches the right player and the structure's gestore, nobody else", async () => {
    const w = new World();
    const s = await w.structure();
    const other = await w.structure();
    const f = await w.field(s.id);
    const player = await w.player({ order: [f.id] });
    const stranger = await w.player();
    const srv = await listen();
    try {
      const a = await openSse(srv.base, player.id);
      const g = await openSse(srv.base, s.gestoreId);
      const go = await openSse(srv.base, other.gestoreId);
      const b = await openSse(srv.base, stranger.id);
      await waitFor(() => (liveConnectionCount() >= 4 ? true : undefined));
      expect(hasLiveConnection(player.id)).toBe(true);

      const evt: RealtimeEvent = { type: "booking.committed", userId: player.id, bookingId: "00000000-0000-4000-8000-000000000001", structureId: s.id };
      bus.publish(evt);
      bus.publish({ type: "search.updated", userId: stranger.id, searchId: "00000000-0000-4000-8000-000000000002" });
      bus.publish({ type: "check.created", structureId: s.id, checkId: "00000000-0000-4000-8000-000000000003" });

      await waitFor(() => (a.events.length >= 1 && g.events.length >= 2 && b.events.length >= 1 ? true : undefined));
      await sleep(100);
      expect(a.events.map((e) => e.event)).toEqual(["booking.committed"]); // il giocatore: solo il proprio
      expect(g.events.map((e) => e.event).sort()).toEqual(["booking.committed", "check.created"]); // il gestore: la sua struttura
      expect(b.events.map((e) => e.event)).toEqual(["search.updated"]); // l'altro giocatore: solo il suo
      expect(go.events).toEqual([]); // il gestore di un'altra struttura: nulla
      for (const x of [a, g, go, b]) x.close();
      await waitFor(() => (liveConnectionCount() === 0 ? true : undefined));
      expect(hasLiveConnection(player.id)).toBe(false);
    } finally {
      await srv.close();
    }
  });

  it("booking.updated reaches the booking's player and the structure's gestore, nobody else", async () => {
    const w = new World();
    const s = await w.structure();
    const other = await w.structure();
    const f = await w.field(s.id);
    const player = await w.player({ order: [f.id] });
    const stranger = await w.player();
    const srv = await listen();
    try {
      const a = await openSse(srv.base, player.id);
      const g = await openSse(srv.base, s.gestoreId);
      const go = await openSse(srv.base, other.gestoreId);
      const b = await openSse(srv.base, stranger.id);
      await waitFor(() => (liveConnectionCount() >= 4 ? true : undefined));
      bus.publish({ type: "booking.updated", bookingId: "00000000-0000-4000-8000-000000000001", structureId: s.id, userId: player.id });
      await waitFor(() => (a.events.length >= 1 && g.events.length >= 1 ? true : undefined));
      await sleep(100);
      expect(a.events.map((e) => e.event)).toEqual(["booking.updated"]);
      expect(g.events.map((e) => e.event)).toEqual(["booking.updated"]);
      expect(b.events).toEqual([]);
      expect(go.events).toEqual([]);
      for (const x of [a, g, go, b]) x.close();
      await waitFor(() => (liveConnectionCount() === 0 ? true : undefined));
    } finally {
      await srv.close();
    }
  });

  it("notice.updated reaches every authenticated connection, even an unrelated player", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const stranger = await w.player();
    const other = await w.structure();
    const srv = await listen();
    try {
      const a = await openSse(srv.base, stranger.id);
      const g = await openSse(srv.base, other.gestoreId);
      await waitFor(() => (liveConnectionCount() >= 2 ? true : undefined));
      expect(f.id).toBeTruthy();
      bus.publish({ type: "notice.updated", structureId: s.id });
      await waitFor(() => (a.events.length >= 1 && g.events.length >= 1 ? true : undefined));
      expect(a.events[0]).toMatchObject({ event: "notice.updated", data: { structureId: s.id } });
      expect(g.events[0]!.event).toBe("notice.updated");
      for (const x of [a, g]) x.close();
      await waitFor(() => (liveConnectionCount() === 0 ? true : undefined));
    } finally {
      await srv.close();
    }
  });

  it("deliversTo: each event reaches only its recipient", () => {
    const me = { id: "u1", role: "player" as const, structureIds: [] };
    const gest = { id: "g1", role: "gestore" as const, structureIds: ["s1"] };
    expect(deliversTo(me, { type: "chat.message", userId: "u1", conversationId: "c" })).toBe(true);
    expect(deliversTo({ ...me, id: "u2" }, { type: "chat.message", userId: "u1", conversationId: "c" })).toBe(false);
    expect(deliversTo(gest, { type: "calendar.updated", structureId: "s1", fieldId: "f" })).toBe(true);
    expect(deliversTo(gest, { type: "calendar.updated", structureId: "s2", fieldId: "f" })).toBe(false);
    expect(deliversTo(me, { type: "booking.updated", bookingId: "b", structureId: "s1", userId: "u1" })).toBe(true);
    expect(deliversTo({ ...me, id: "u2" }, { type: "booking.updated", bookingId: "b", structureId: "s1", userId: "u1" })).toBe(false);
    expect(deliversTo(gest, { type: "booking.updated", bookingId: "b", structureId: "s1", userId: null })).toBe(true);
    expect(deliversTo(gest, { type: "booking.updated", bookingId: "b", structureId: "s2", userId: "u1" })).toBe(false);
  });

  it("sends a heartbeat comment so proxies keep the stream open", async () => {
    const mini = express();
    mini.use((req, _res, next) => {
      req.user = { id: "hb", role: "player", structureIds: [] };
      next();
    });
    mini.get("/events", eventsHandler({ heartbeatMs: 40 }));
    const srv = await listen(mini);
    try {
      let raw = "";
      const req = http.get(`${srv.base}/events`, (res) => {
        res.setEncoding("utf8");
        res.on("data", (c: string) => (raw += c));
      });
      req.on("error", () => undefined);
      await waitFor(() => (raw.includes(": ping") ? true : undefined));
      req.destroy();
    } finally {
      await srv.close();
    }
  });
});

describe("Web Push for the gestore", () => {
  it("pushes check.created to the gestore unless the portal is visible (a connected but hidden portal still gets it)", async () => {
    const sent: Array<{ endpoint: string; payload: Record<string, string> }> = [];
    setWebPushTransport(async (sub, payload) => {
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) as Record<string, string> });
    });
    expect(setupWebPush()).toBe(true);
    const srv = await listen();
    try {
      const w = new World();
      const s = await w.structure();
      const f = await w.field(s.id);
      const p1 = await w.player({ order: [f.id] });
      const p2 = await w.player({ order: [f.id] });
      const endpoint = `https://fcm.googleapis.com/fcm/send/${s.gestoreId}`;
      await db.insert(schema.pushSubscriptions).values({ userId: s.gestoreId, endpoint, p256dh: "p".repeat(20), auth: "a".repeat(16) });

      // nessuna connessione SSE: push
      await search(p1.id, slot(50));
      await waitFor(() => (sent.length >= 1 ? true : undefined));
      expect(sent[0]).toMatchObject({ endpoint });
      expect(sent[0]!.payload.title).toBe("Verifica disponibilità");

      // SSE aperto ma portale non dichiarato visibile: il push parte comunque (connesso non vuol dire visibile).
      // Il caso «visibile = nessun push» e' in presence.test.ts
      const live = await openSse(srv.base, s.gestoreId);
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? true : undefined));
      const before = sent.length;
      await search(p2.id, slot(51));
      await waitFor(() => (live.events.some((e) => e.event === "check.created") ? true : undefined));
      await waitFor(() => (sent.length > before ? true : undefined));
      live.close();

      // il push registra l'ultimo invio riuscito
      const [row] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.endpoint, endpoint));
      expect(row!.lastOkAt).toBeTruthy();
    } finally {
      teardownWebPush();
      setWebPushTransport(null);
      await srv.close();
    }
  });

  it("booking.committed: no push when it is silent (born from the gestore's own yes), push otherwise; SSE still delivers it", async () => {
    const sent: Array<Record<string, string>> = [];
    setWebPushTransport(async (_sub, payload) => {
      sent.push(JSON.parse(payload) as Record<string, string>);
    });
    expect(setupWebPush()).toBe(true);
    const srv = await listen();
    try {
      const w = new World();
      const s = await w.structure();
      const f = await w.field(s.id);
      const p = await w.player({ order: [f.id] });
      await db.insert(schema.pushSubscriptions).values({ userId: s.gestoreId, endpoint: `https://fcm.googleapis.com/fcm/send/${s.gestoreId}`, p256dh: "p".repeat(20), auth: "a".repeat(16) });
      const sr = await search(p.id, slot(60));
      await waitFor(() => (sent.some((m) => m.title === "Verifica disponibilità") ? true : undefined));
      // the yes books the first choice silently: the gestore's SSE sees the booking, no «Prenotazione effettuata» push
      const live = await openSse(srv.base, s.gestoreId);
      expect((await answer(s, f.id, slot(60), "yes")).booked).toBeDefined();
      await waitFor(() => (live.events.some((e) => e.event === "booking.committed") ? true : undefined));
      live.close();
      await waitFor(() => (hasLiveConnection(s.gestoreId) ? undefined : true));
      await sleep(150);
      expect(sent.filter((m) => m.title === "Prenotazione effettuata")).toHaveLength(0);
      // the same event without `silent` (a manual booking) pushes as before
      const b = (await bookingOfSearch(sr.id))!;
      bus.publish({ type: "booking.committed", userId: p.id, bookingId: b.id, structureId: s.id });
      await waitFor(() => (sent.some((m) => m.title === "Prenotazione effettuata") ? true : undefined));
    } finally {
      teardownWebPush();
      setWebPushTransport(null);
      await srv.close();
    }
  });

  it("move.requested (S6a, #108): il gestore e' avvisato con un push anche con SSE aperto ma non visibile; SSE lo consegna alla sua struttura e non a un altro gestore", async () => {
    const sent: Array<Record<string, string>> = [];
    const optionsSeen: unknown[] = [];
    setWebPushTransport(async (_sub, payload, options) => {
      sent.push(JSON.parse(payload) as Record<string, string>);
      optionsSeen.push(options);
    });
    expect(setupWebPush()).toBe(true);
    setDomainConfig({ moveRequests: true });
    const srv = await listen();
    try {
      const w = new World();
      const s = await w.structure();
      const f = await w.field(s.id);
      const other = await w.structure();
      const start = slot(80, 20);
      await delegate(s, f.id, start);
      const p = await w.player({ order: [f.id], auto: true });
      const b = (await bookingOfSearch((await search(p.id, start)).id))!;
      await db.insert(schema.pushSubscriptions).values({ userId: s.gestoreId, endpoint: `https://fcm.googleapis.com/fcm/send/${s.gestoreId}`, p256dh: "p".repeat(20), auth: "a".repeat(16) });
      // senza SSE aperto: push
      const r1 = await requestMove({ bookingId: b.id, startAt: slot(80, 22), actor: { userId: p.id, role: "player", channel: "pwa" } });
      expect(r1.status).toBe("requested");
      await waitFor(() => (sent.some((m) => m.title === "Richiesta di spostamento") ? true : undefined));
      expect(sent.find((m) => m.title === "Richiesta di spostamento")).toMatchObject({ url: `/gestore/prenotazioni/${b.id}` });
      // il consumo dei push dell'altro gestore non c'e', il suo SSE non riceve l'evento
      await cancelMoveRequest({ requestId: (r1 as { requestId: string }).requestId, actor: { userId: p.id, role: "player", channel: "pwa" } });
      const live = await openSse(srv.base, s.gestoreId);
      const foreign = await openSse(srv.base, other.gestoreId);
      await waitFor(() => (hasLiveConnection(s.gestoreId) && hasLiveConnection(other.gestoreId) ? true : undefined));
      const before = sent.length;
      const r2 = await requestMove({ bookingId: b.id, startAt: slot(80, 22), actor: { userId: p.id, role: "player", channel: "pwa" } });
      expect(r2.status).toBe("requested");
      const rid = (r2 as { requestId: string }).requestId;
      await waitFor(() => (live.events.some((e) => e.event === "move.requested") ? true : undefined));
      expect(live.events.find((e) => e.event === "move.requested")!.data).toMatchObject({ structureId: s.id, requestId: rid });
      // le altre viste si aggiornano: la prenotazione e il calendario
      expect(live.events.some((e) => e.event === "booking.updated")).toBe(true);
      expect(live.events.some((e) => e.event === "calendar.updated")).toBe(true);
      await sleep(150);
      expect(foreign.events.some((e) => e.event === "move.requested")).toBe(false);
      // SSE aperto ma portale non visibile (app in background): il push parte comunque; il caso «visibile» e' in presence.test.ts
      await waitFor(() => (sent.length > before ? true : undefined));
      expect(sent.at(-1)).toMatchObject({ title: "Richiesta di spostamento", url: `/gestore/prenotazioni/${b.id}` });
      // il trasporto (quello vero le gira a web-push) riceve urgenza alta e un'ora di vita a ogni invio
      expect(optionsSeen.length).toBeGreaterThan(0);
      for (const o of optionsSeen) expect(o).toMatchObject({ urgency: "high", TTL: 3600 });
      live.close();
      foreign.close();
    } finally {
      setDomainConfig({ moveRequests: false });
      teardownWebPush();
      setWebPushTransport(null);
      await srv.close();
    }
  });

  it("subscribe / unsubscribe endpoints store the subscription for the session user", async () => {
    const w = new World();
    const p = await w.player();
    const { as } = await import("./helpers");
    const sub = { endpoint: `https://fcm.googleapis.com/fcm/send/${p.id}`, keys: { p256dh: "p".repeat(30), auth: "a".repeat(16) } };
    expect((await as(p.id).post("/api/me/push-subscriptions").send(sub)).status).toBe(201);
    expect((await as(p.id).post("/api/me/push-subscriptions").send(sub)).status).toBe(201); // upsert
    expect(await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, p.id))).toHaveLength(1);
    expect((await as(p.id).delete("/api/me/push-subscriptions").send({ endpoint: sub.endpoint })).status).toBe(200);
    expect(await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, p.id))).toHaveLength(0);
  });
});
