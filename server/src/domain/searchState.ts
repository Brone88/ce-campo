/** Search status derivation shared by search, availability and arbitration. docs/01 §3, UC10. */
import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../db/client";
import { enqueueNotification } from "./ports";
import { finishSearchOp } from "./metering";
import { ACTIVE_SEARCH } from "./slots";
import { audit, type Ctx } from "./tx";

const { searches, searchOptions } = schema;

export interface SearchSummary {
  status: "SEARCHING" | "OPTIONS_AVAILABLE" | "NO_AVAILABILITY" | "COMPLETED" | "CANCELLED";
  exhausted: boolean;
}

/**
 * Recompute SEARCHING / OPTIONS_AVAILABLE from the options and detect exhaustion.
 * An exhausted search (options exist, none pending or available) closes as NO_AVAILABILITY: it is
 * outside ACTIVE_SEARCH, so nothing reopens it and the player's one-active-search slot is free again.
 */
export async function refreshSearch(c: Ctx, searchId: string): Promise<SearchSummary> {
  const { tx } = c;
  const [s] = await tx.select().from(searches).where(eq(searches.id, searchId)).for("update");
  if (!s) throw new Error(`search ${searchId} not found`);
  if (!(ACTIVE_SEARCH as readonly string[]).includes(s.status)) {
    return { status: s.status, exhausted: s.status === "NO_AVAILABILITY" };
  }
  const opts = await tx
    .select({ state: searchOptions.state })
    .from(searchOptions)
    .where(eq(searchOptions.searchId, searchId));
  const hasAvailable = opts.some((o) => o.state === "available");
  const hasPending = opts.some((o) => o.state === "pending");
  const exhausted = opts.length > 0 && !hasAvailable && !hasPending;

  if (exhausted) {
    const closed = await tx
      .update(searches)
      .set({ status: "NO_AVAILABILITY", updatedAt: new Date() })
      .where(and(eq(searches.id, searchId), inArray(searches.status, [...ACTIVE_SEARCH])))
      .returning({ id: searches.id });
    if (closed.length > 0) {
      await audit(tx, { type: "search.exhausted", entityType: "search", entityId: searchId, actorRole: "system" });
      await enqueueNotification(tx, {
        kind: "player.search_exhausted",
        userId: s.userId,
        payload: { searchId, startAt: s.startAt.toISOString() },
      });
      c.after.push(() => finishSearchOp(searchId, "not_completed"));
      c.events.push({ type: "search.updated", userId: s.userId, searchId });
    }
    return { status: "NO_AVAILABILITY", exhausted: true };
  }

  const status = hasAvailable ? "OPTIONS_AVAILABLE" : "SEARCHING";
  if (status !== s.status) {
    await tx.update(searches).set({ status, updatedAt: new Date() }).where(eq(searches.id, searchId));
    c.events.push({ type: "search.updated", userId: s.userId, searchId });
  }
  return { status, exhausted: false };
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
