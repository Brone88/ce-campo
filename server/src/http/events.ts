/**
 * Realtime: GET /api/events (SSE) sull'event bus del dominio (docs/04 §6).
 * Ogni connessione riceve solo gli eventi del proprio utente (giocatore per userId, gestore per strutture).
 * Presenza: ogni scheda puo' dichiarare con `POST /api/events/presence` che il portale e' visibile (45 s); lo stato sta
 * sulla connessione, in memoria (un solo processo API), e decide il push delle verifiche.
 */
import type { Request, RequestHandler, Response } from "express";
import type { SessionUser } from "./auth";
import { bus, type RealtimeEvent } from "../domain/ports";
import { setPresenceProbe } from "../channels/push";

export const HEARTBEAT_MS = 25_000;
/** Per quanto tempo una dichiarazione «visibile» vale senza essere rinnovata. */
export const VISIBLE_TTL_MS = 45_000;

interface Conn {
  res: Response;
  /** UUID della scheda (facoltativo). */
  tab: string | undefined;
  /** Epoch ms fino a cui la scheda conta come visibile; 0 = non visibile. */
  visibleUntil: number;
}
const connections = new Map<string, Set<Conn>>();

let clock: () => number = Date.now;
/** Solo test: orologio iniettato per la scadenza della presenza. */
export function setPresenceClock(fn: (() => number) | null): void {
  clock = fn ?? Date.now;
}

const TAB_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tabOf = (v: unknown): string | undefined => (typeof v === "string" && TAB_RE.test(v) ? v.toLowerCase() : undefined);

/** true se almeno una connessione aperta dell'utente e' dichiarata visibile e non scaduta. */
export function isVisible(userId: string): boolean {
  const now = clock();
  for (const conn of connections.get(userId) ?? []) if (conn.visibleUntil > now) return true;
  return false;
}
// il dispatcher (channels/) legge la presenza senza importare da http/ (Trello #113)
setPresenceProbe(isVisible);

/** true se l'utente ha almeno una connessione SSE aperta (decide il Web Push, docs/04 §6). */
export function hasLiveConnection(userId: string): boolean {
  return (connections.get(userId)?.size ?? 0) > 0;
}

export function liveConnectionCount(): number {
  let n = 0;
  for (const s of connections.values()) n += s.size;
  return n;
}

/** Filtro per utente. */
export function deliversTo(user: SessionUser, e: RealtimeEvent): boolean {
  const mine = (structureId: string) => user.structureIds.includes(structureId);
  switch (e.type) {
    case "search.updated":
    case "option.updated":
    case "chat.message":
      return e.userId === user.id;
    case "booking.committed":
    case "booking.updated":
      return e.userId === user.id || mine(e.structureId);
    case "notice.updated":
      return true;
    case "check.created":
    case "check.updated":
    case "move.requested":
    case "move.updated":
    case "calendar.updated":
    case "bookings.seen":
      return mine(e.structureId);
  }
}

export function eventsHandler(opts: { heartbeatMs?: number } = {}): RequestHandler {
  return (req: Request, res: Response) => {
    const user = req.user;
    if (!user) return void res.status(401).json({ error: "unauthenticated" });

    res.status(200).set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write(`retry: 3000\n: connected\n\n`);

    let set = connections.get(user.id);
    if (!set) connections.set(user.id, (set = new Set()));
    // a new connection always starts as not visible, whatever its tab said before
    const conn: Conn = { res, tab: tabOf(req.query.tab), visibleUntil: 0 };
    set.add(conn);

    let seq = 0;
    const unsubscribe = bus.subscribe((e) => {
      if (!deliversTo(user, e)) return;
      res.write(`id: ${++seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    });
    const timer = setInterval(() => res.write(": ping\n\n"), opts.heartbeatMs ?? HEARTBEAT_MS);
    timer.unref();

    const cleanup = () => {
      clearInterval(timer);
      unsubscribe();
      set.delete(conn);
      if (set.size === 0 && connections.get(user.id) === set) connections.delete(user.id);
    };
    req.on("close", cleanup);
    res.on("error", cleanup);
  };
}

/** POST /api/events/presence?tab=<uuid>&visible=1|0 (senza body): la scheda dichiara se il portale e' visibile. */
export function presenceHandler(): RequestHandler {
  return (req: Request, res: Response) => {
    const user = req.user;
    if (!user) return void res.status(401).json({ error: "unauthenticated" });
    const tab = tabOf(req.query.tab);
    const visible = req.query.visible;
    if (!tab || (visible !== "1" && visible !== "0")) return void res.status(400).json({ error: "invalid_query" });
    let found = false;
    for (const conn of connections.get(user.id) ?? []) {
      if (conn.tab !== tab || conn.res.writableEnded || conn.res.destroyed) continue;
      conn.visibleUntil = visible === "1" ? clock() + VISIBLE_TTL_MS : 0;
      found = true;
    }
    if (!found) return void res.status(409).json({ error: "no_connection" });
    res.status(204).end();
  };
}
