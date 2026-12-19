import { randomUUID } from "node:crypto";
import { and, eq, gt, like, lte, sql } from "drizzle-orm";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { hmacHex } from "./secrets";

const { channelEvents } = schema;

/** Dedupe nel DB (non in memoria): true se l'evento e' nuovo. */
export async function claimEvent(provider: string, eventId: string, kind?: string): Promise<boolean> {
  const rows = await db
    .insert(channelEvents)
    .values({ provider, eventId, kind: kind ?? null })
    .onConflictDoNothing()
    .returning({ id: channelEvents.id });
  return rows.length > 0;
}

const HOUR_MS = 3_600_000;
/** Risposte WhatsApp a chi non ha un account collegato (Trello #155): per mittente e in tutto. Ogni risposta si paga. */
export const unlinkedReplyLimits = {
  greeting: { max: 1, windowMs: 12 * HOUR_MS },
  maintenance: { max: 1, windowMs: 12 * HOUR_MS },
  /** Esiti di un codice di collegamento che non collega nulla. */
  code: { max: 5, windowMs: HOUR_MS },
  globalPerHour: 200,
};
const UNLINKED = "wa-unlinked-reply";
const KEEP_MS = 12 * HOUR_MS;

/** Prenota una risposta al mittente: false se ha finito le sue o se e' finito il tetto orario complessivo. Il numero si salva solo come HMAC. */
export async function claimUnlinkedReply(phone: string, kind: "greeting" | "maintenance" | "code"): Promise<boolean> {
  const sender = hmacHex(env.SESSION_SECRET, `${UNLINKED}|${phone}`);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${UNLINKED}))`);
    const now = Date.now();
    const mine = eq(channelEvents.provider, UNLINKED);
    await tx.delete(channelEvents).where(and(mine, lte(channelEvents.receivedAt, new Date(now - KEEP_MS))));
    const count = async (since: number, ...where: ReturnType<typeof eq>[]) =>
      (await tx.select({ n: sql<number>`count(*)::int` }).from(channelEvents).where(and(mine, gt(channelEvents.receivedAt, new Date(since)), ...where)))[0]!.n;
    const limit = unlinkedReplyLimits[kind];
    if ((await count(now - limit.windowMs, eq(channelEvents.kind, kind), like(channelEvents.eventId, `${sender}:%`))) >= limit.max) return false;
    if ((await count(now - HOUR_MS)) >= unlinkedReplyLimits.globalPerHour) return false;
    await tx.insert(channelEvents).values({ provider: UNLINKED, eventId: `${sender}:${randomUUID()}`, kind, receivedAt: new Date(now) });
    return true;
  });
}
