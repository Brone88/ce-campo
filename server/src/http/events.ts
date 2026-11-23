/**
 * Realtime: GET /api/events (SSE) sull'event bus del dominio (docs/04 §6).
 * Ogni connessione riceve solo gli eventi del proprio utente (giocatore per userId, gestore per strutture).
 */
import type { Request, RequestHandler, Response } from "express";
import type { SessionUser } from "./auth";
import { bus, type RealtimeEvent } from "../domain/ports";

export const HEARTBEAT_MS = 25_000;

const connections = new Map<string, Set<Response>>();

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
    case "move.requested":
    case "calendar.updated":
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
    set.add(res);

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
      set.delete(res);
      if (set.size === 0) connections.delete(user.id);
    };
    req.on("close", cleanup);
    res.on("error", cleanup);
  };
}
