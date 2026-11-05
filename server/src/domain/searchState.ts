/** Search status derivation shared by search, availability and arbitration. docs/01 §3, UC10. */
import { and, eq, inArray, sql } from "drizzle-orm";
import { schema } from "../db/client";
import { enqueueNotification } from "./ports";
import { finishSearchOp } from "./metering";
import { ACTIVE_SEARCH } from "./slots";
import { audit, type Ctx } from "./tx";

const { searches, searchOptions, eventsAudit } = schema;

export interface SearchSummary {
  status: "SEARCHING" | "OPTIONS_AVAILABLE" | "COMPLETED" | "CANCELLED";
  exhausted: boolean;
}

/**
 * Recompute SEARCHING / OPTIONS_AVAILABLE from the options and detect exhaustion.
 * An exhausted search stays SEARCHING (it can resume if a slot is freed) and carries `exhausted`.
 */
export async function refreshSearch(c: Ctx, searchId: string): Promise<SearchSummary> {
  const { tx } = c;
  const [s] = await tx.select().from(searches).where(eq(searches.id, searchId));
  if (!s) throw new Error(`search ${searchId} not found`);
  if (!(ACTIVE_SEARCH as readonly string[]).includes(s.status)) {
    return { status: s.status, exhausted: false };
  }
  const opts = await tx
    .select({ state: searchOptions.state })
    .from(searchOptions)
    .where(eq(searchOptions.searchId, searchId));
  const hasAvailable = opts.some((o) => o.state === "available");
  const hasPending = opts.some((o) => o.state === "pending");
  const exhausted = opts.length > 0 && !hasAvailable && !hasPending;
  const status = hasAvailable ? "OPTIONS_AVAILABLE" : "SEARCHING";

  if (status !== s.status) {
    await tx.update(searches).set({ status, updatedAt: new Date() }).where(eq(searches.id, searchId));
    c.events.push({ type: "search.updated", userId: s.userId, searchId });
  }

  if (exhausted) {
    const [ex] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(eventsAudit)
      .where(and(eq(eventsAudit.type, "search.exhausted"), eq(eventsAudit.entityId, searchId)));
    const [re] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(eventsAudit)
      .where(and(eq(eventsAudit.type, "search.reopened"), eq(eventsAudit.entityId, searchId)));
    if ((ex?.n ?? 0) <= (re?.n ?? 0)) {
      await audit(tx, { type: "search.exhausted", entityType: "search", entityId: searchId, actorRole: "system" });
      await enqueueNotification(tx, {
        kind: "player.search_exhausted",
        userId: s.userId,
        payload: { searchId, startAt: s.startAt.toISOString() },
      });
      c.after.push(() => finishSearchOp(searchId, "not_completed"));
      c.events.push({ type: "search.updated", userId: s.userId, searchId });
    }
  }
  return { status, exhausted };
}

/** Mark that options were reactivated after an exhaustion (so a new exhaustion notifies again). */
export async function markReopened(c: Ctx, searchId: string) {
  await audit(c.tx, { type: "search.reopened", entityType: "search", entityId: searchId, actorRole: "system" });
}

/** Active searches that have an option on exactly this slot in one of `states`. */
export async function optionsOnSlot(
  c: Ctx,
  fieldId: string,
  startAt: Date,
  states: Array<(typeof schema.searchOptions.$inferSelect)["state"]>,
) {
  return c.tx
    .select({ option: searchOptions, search: searches })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(
      and(
        eq(searchOptions.fieldId, fieldId),
        eq(searchOptions.startAt, startAt),
        inArray(searchOptions.state, states),
        inArray(searches.status, [...ACTIVE_SEARCH]),
      ),
    );
}
