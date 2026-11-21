/**
 * «Cerca un altro campo» (S3b): dopo l'annullamento della struttura il giocatore può far partire una NUOVA ricerca per lo
 * stesso orario, con le strutture della ricerca d'origine meno quella che ha annullato (e quelle di conflitti precedenti
 * della stessa catena). Una sola volta per prenotazione; solo il proprietario, solo prima dell'inizio.
 */
import { and, eq, sql } from "drizzle-orm";
import type { OperationChannel } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { loadCatalog } from "./catalog";
import { retryOfferStructures } from "./conflict";
import type { Tx } from "./tx";
import { createSearch, type CreateSearchResult, type SearchDraft, type SearchOverrides } from "./search";

const { bookings } = schema;
type BookingRow = typeof bookings.$inferSelect;

type SearchSnapshot = {
  mode?: "auto" | "manual";
  footballType?: number | null;
  environment?: "indoor" | "outdoor" | null;
  maxPriceCents?: number | null;
  radiusKm?: number;
  location?: { lat: number; lng: number } | null;
};
type BookingSnapshot = { searchSnapshot?: SearchSnapshot; retrySearchId?: string; retryClaimedAt?: string; retryExhausted?: boolean } | null;

/** A claim older than this is a crashed attempt: the offer is free again. */
const CLAIM_TTL_SECONDS = 60;

/** Structures still offerable for this booking, or [] when the offer does not apply (not cancelled by the structure, started, already used). */
export async function retryOfferFor(booking: BookingRow): Promise<Array<{ id: string; name: string }>> {
  if (booking.status !== "CANCELLED" || booking.cancelReason !== "structure") return [];
  if (booking.startAt.getTime() <= Date.now()) return [];
  const snap = booking.snapshot as BookingSnapshot;
  if (snap?.retrySearchId || snap?.retryExhausted) return [];
  return retryOfferStructures(db as unknown as Tx, booking);
}

export type RetrySearchResult =
  | { status: "started"; searchId: string; search: Extract<CreateSearchResult, { ok: true }>["search"] }
  | { status: "already_started"; searchId: string }
  | { status: "not_found" | "forbidden" | "not_offered" | "booking_started" | "in_progress" }
  | { status: "failed"; error: Extract<CreateSearchResult, { ok: false }> };

export async function retrySearchForBooking(input: { bookingId: string; userId: string; channel?: OperationChannel }): Promise<RetrySearchResult> {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!b) return { status: "not_found" };
  if (b.userId !== input.userId) return { status: "forbidden" };
  const prior = (b.snapshot as BookingSnapshot)?.retrySearchId;
  if (prior) return { status: "already_started", searchId: prior };
  if ((b.snapshot as BookingSnapshot)?.retryExhausted) return { status: "not_offered" };
  if (b.status !== "CANCELLED" || b.cancelReason !== "structure") return { status: "not_offered" };
  if (b.startAt.getTime() <= Date.now()) return { status: "booking_started" };
  const rest = await retryOfferStructures(db as unknown as Tx, b);
  if (rest.length === 0) return { status: "not_offered" };

  // atomic claim with a timestamp: two taps (or the page and the chat) start one search only; a claim older than 60 s is a crashed attempt
  const claimed = await db
    .update(bookings)
    .set({ snapshot: sql`coalesce(${bookings.snapshot}, '{}'::jsonb) || jsonb_build_object('retryClaimedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))` })
    .where(
      and(
        eq(bookings.id, b.id),
        sql`coalesce(${bookings.snapshot}->>'retrySearchId', '') = ''`,
        sql`(coalesce(${bookings.snapshot}->>'retryClaimedAt', '') = '' or (${bookings.snapshot}->>'retryClaimedAt')::timestamptz < now() - make_interval(secs => ${CLAIM_TTL_SECONDS}))`,
      ),
    )
    .returning({ id: bookings.id });
  if (claimed.length === 0) {
    const [fresh] = await db.select({ snapshot: bookings.snapshot }).from(bookings).where(eq(bookings.id, b.id));
    const sid = (fresh?.snapshot as BookingSnapshot)?.retrySearchId;
    return sid ? { status: "already_started", searchId: sid } : { status: "in_progress" };
  }
  const release = () =>
    db
      .update(bookings)
      .set({ snapshot: sql`coalesce(${bookings.snapshot}, '{}'::jsonb) - 'retryClaimedAt'` })
      .where(eq(bookings.id, b.id));

  let created = false;
  try {
    const snap = (b.snapshot as BookingSnapshot)?.searchSnapshot ?? {};
    const keep = new Set(rest.map((x) => x.id));
    const all = [...new Set((await loadCatalog()).map((f) => f.structureId))];
    const draft: SearchDraft = {
      startAt: b.startAt,
      footballType: snap.footballType,
      environment: snap.environment,
      maxPriceCents: snap.maxPriceCents,
      radiusKm: snap.radiusKm,
      location: snap.location,
    };
    const overrides: SearchOverrides = {
      ...(snap.mode ? { mode: snap.mode } : {}),
      orderedStructureIds: rest.map((x) => x.id),
      excludedStructureIds: all.filter((id) => !keep.has(id)),
    };
    const r = await createSearch(input.userId, draft, overrides, { channel: input.channel });
    if (!r.ok) {
      if (r.error === "no_eligible_fields") {
        // nothing to search for this time slot: the offer is consumed, the button goes away
        await db
          .update(bookings)
          .set({ snapshot: sql`(coalesce(${bookings.snapshot}, '{}'::jsonb) - 'retryClaimedAt') || '{"retryExhausted": true}'::jsonb` })
          .where(eq(bookings.id, b.id));
      } else await release();
      return { status: "failed", error: r };
    }
    created = true;
    await db
      .update(bookings)
      .set({ snapshot: sql`coalesce(${bookings.snapshot}, '{}'::jsonb) || jsonb_build_object('retrySearchId', ${r.search.id}::text)` })
      .where(eq(bookings.id, b.id));
    return { status: "started", searchId: r.search.id, search: r.search };
  } catch (e) {
    // once the search exists the claim is never released (a retry would start a second one)
    if (!created) await release();
    throw e;
  }
}
