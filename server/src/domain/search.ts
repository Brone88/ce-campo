/** Search lifecycle: recap preview, immutable snapshot, cancellation (docs/01 §2, UC03/04/11). */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { OperationChannel } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { runInOperation, startOperation } from "../metering";
import { evaluateSearch } from "./availability";
import { closeCheckOps } from "./arbitration";
import { buildList, loadCatalog, type Criteria, type ListedField } from "./catalog";
import { domainConfig, SLOT_MS } from "./config";
import { finishSearchOp } from "./metering";
import { ACTIVE_SEARCH, cancelOrphanChecks } from "./slots";
import { audit, pgCode, runTx } from "./tx";

const { users, playerPrefs, searches, searchOptions, bookings, fields, structures } = schema;

export interface SearchDraft {
  /** Exact start (UTC instant). Duration is fixed at 90 minutes. */
  startAt: Date | string;
  footballType?: number | null;
  environment?: "indoor" | "outdoor" | null;
  maxPriceCents?: number | null;
  radiusKm?: number;
  /** Search location; defaults to the player's home. */
  location?: { lat: number; lng: number } | null;
}

/** Per-search overrides of the profile (only honoured with FEATURE_SEARCH_RECAP=true, D3). */
export interface SearchOverrides {
  mode?: "auto" | "manual";
  orderedFieldIds?: string[];
  excludedFieldIds?: string[];
}

export type VerificationMissing = Array<"email" | "phone" | "identity">;

export interface SearchPlan {
  startAt: Date;
  endAt: Date;
  mode: "auto" | "manual";
  criteria: Criteria;
  list: ListedField[];
  effectiveFirstChoiceFieldId: string | null;
  orderedFieldIds: string[];
  excludedFieldIds: string[];
  /** false when FEATURE_SEARCH_RECAP=false: the recap is read-only. */
  recapEditable: boolean;
}

export type PlanError = { error: "invalid_start" | "start_in_past" | "user_not_found" };

export async function verificationMissing(userId: string): Promise<VerificationMissing | "user_not_found"> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) return "user_not_found";
  const missing: VerificationMissing = [];
  if (!u.emailVerifiedAt) missing.push("email");
  if (!u.phoneVerifiedAt || !u.phoneE164) missing.push("phone");
  if (!u.identityVerifiedAt) missing.push("identity");
  return missing;
}

export async function buildPlan(
  userId: string,
  draft: SearchDraft,
  overrides?: SearchOverrides,
): Promise<SearchPlan | PlanError> {
  const startAt = new Date(draft.startAt);
  if (Number.isNaN(startAt.getTime())) return { error: "invalid_start" };
  if (startAt.getTime() <= Date.now()) return { error: "start_in_past" };
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) return { error: "user_not_found" };
  const [prefs] = await db.select().from(playerPrefs).where(eq(playerPrefs.userId, userId));

  const recap = domainConfig.featureSearchRecap;
  const ov = recap ? (overrides ?? {}) : {};
  const orderedFieldIds = ov.orderedFieldIds ?? prefs?.orderedFieldIds ?? [];
  const excludedFieldIds = ov.excludedFieldIds ?? prefs?.excludedFieldIds ?? [];
  const mode = ov.mode ?? (prefs?.automaticBookingDefault ? "auto" : "manual");

  const home = prefs?.homeLat != null && prefs.homeLng != null ? { lat: prefs.homeLat, lng: prefs.homeLng } : null;
  const criteria: Criteria = {
    footballType: draft.footballType !== undefined ? draft.footballType : (prefs?.footballType ?? null),
    environment: draft.environment !== undefined ? draft.environment : (prefs?.environment ?? null),
    maxPriceCents: draft.maxPriceCents !== undefined ? draft.maxPriceCents : (prefs?.maxPriceCents ?? null),
    radiusKm: draft.radiusKm ?? prefs?.radiusKm ?? 10,
    location: draft.location !== undefined ? draft.location : home,
  };
  const catalog = await loadCatalog();
  const list = buildList(catalog, orderedFieldIds, excludedFieldIds, criteria);
  return {
    startAt,
    endAt: new Date(startAt.getTime() + SLOT_MS),
    mode,
    criteria,
    list,
    effectiveFirstChoiceFieldId: list[0]?.fieldId ?? null,
    orderedFieldIds,
    excludedFieldIds,
    recapEditable: recap,
  };
}

export interface SearchPreview extends SearchPlan {
  verification: { ok: boolean; missing: VerificationMissing };
}

/** UC03 recap data: inherited mode, filtered list with the effective first choice. Creates nothing. */
export async function previewSearch(
  userId: string,
  draft: SearchDraft,
  overrides?: SearchOverrides,
): Promise<SearchPreview | PlanError> {
  const plan = await buildPlan(userId, draft, overrides);
  if ("error" in plan) return plan;
  const missing = await verificationMissing(userId);
  const m = missing === "user_not_found" ? [] : missing;
  return { ...plan, verification: { ok: m.length === 0, missing: m } };
}

export interface SearchView {
  id: string;
  userId: string;
  status: (typeof searches.$inferSelect)["status"];
  mode: "auto" | "manual";
  startAt: Date;
  endAt: Date;
  createdAt: Date;
  effectiveFirstChoiceFieldId: string | null;
  snapshot: unknown;
  /** All options resolved to a dead end: the search stays SEARCHING and can resume (UC10). */
  exhausted: boolean;
  options: Array<typeof searchOptions.$inferSelect & { fieldName: string; structureName: string; footballType: number }>;
  bookingId: string | null;
}

export async function getSearch(searchId: string): Promise<SearchView | undefined> {
  const [s] = await db.select().from(searches).where(eq(searches.id, searchId));
  if (!s) return undefined;
  const opts = await db
    .select({ o: searchOptions, fieldName: fields.name, footballType: fields.footballType, structureName: structures.name })
    .from(searchOptions)
    .innerJoin(fields, eq(fields.id, searchOptions.fieldId))
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(eq(searchOptions.searchId, searchId))
    .orderBy(asc(searchOptions.rank));
  const [b] = await db.select({ id: bookings.id }).from(bookings).where(eq(bookings.searchId, searchId));
  const active = (ACTIVE_SEARCH as readonly string[]).includes(s.status);
  const exhausted = active && opts.length > 0 && opts.every((x) => !["pending", "available"].includes(x.o.state));
  return {
    id: s.id,
    userId: s.userId,
    status: s.status,
    mode: s.mode,
    startAt: s.startAt,
    endAt: s.endAt,
    createdAt: s.createdAt,
    effectiveFirstChoiceFieldId: s.effectiveFirstChoiceFieldId,
    snapshot: s.snapshot,
    exhausted,
    options: opts.map((x) => ({ ...x.o, fieldName: x.fieldName, structureName: x.structureName, footballType: x.footballType })),
    bookingId: b?.id ?? null,
  };
}

export async function getActiveSearch(userId: string): Promise<SearchView | undefined> {
  const [s] = await db
    .select({ id: searches.id })
    .from(searches)
    .where(and(eq(searches.userId, userId), inArray(searches.status, [...ACTIVE_SEARCH])));
  return s ? getSearch(s.id) : undefined;
}

export type CreateSearchResult =
  | { ok: true; search: SearchView }
  | { ok: false; error: "active_search_exists"; searchId: string }
  | { ok: false; error: "verification_required"; missing: VerificationMissing }
  | { ok: false; error: "no_eligible_fields" | "invalid_start" | "start_in_past" | "user_not_found" };

export interface CreateSearchOptions {
  /** «Salva come predefinito» (UC03): the only explicit way to update the profile. Needs the recap enabled. */
  saveAsDefault?: boolean;
  channel?: OperationChannel;
}

export async function createSearch(
  userId: string,
  draft: SearchDraft,
  overrides?: SearchOverrides,
  opts: CreateSearchOptions = {},
): Promise<CreateSearchResult> {
  const missing = await verificationMissing(userId);
  if (missing === "user_not_found") return { ok: false, error: "user_not_found" };
  if (missing.length > 0) return { ok: false, error: "verification_required", missing };

  const existing = await getActiveSearchId(userId);
  if (existing) return { ok: false, error: "active_search_exists", searchId: existing };

  const plan = await buildPlan(userId, draft, overrides);
  if ("error" in plan) return { ok: false, error: plan.error };
  if (plan.list.length === 0) return { ok: false, error: "no_eligible_fields" };

  const snapshot = {
    version: 1,
    createdFrom: plan.recapEditable ? "recap" : "profile",
    mode: plan.mode,
    startAt: plan.startAt.toISOString(),
    endAt: plan.endAt.toISOString(),
    footballType: plan.criteria.footballType ?? null,
    environment: plan.criteria.environment ?? null,
    maxPriceCents: plan.criteria.maxPriceCents ?? null,
    radiusKm: plan.criteria.radiusKm,
    location: plan.criteria.location ?? null,
    globalOrder: plan.orderedFieldIds,
    excludedFieldIds: plan.excludedFieldIds,
    effectiveFirstChoiceFieldId: plan.effectiveFirstChoiceFieldId,
    orderedFields: plan.list.map((f) => ({
      fieldId: f.fieldId,
      structureId: f.structureId,
      fieldName: f.fieldName,
      structureName: f.structureName,
      rank: f.rank,
      priceCents: f.priceCents,
      distanceKm: f.distanceKm,
    })),
  };

  let searchId: string;
  try {
    searchId = await runTx(async (c) => {
      const { tx } = c;
      const row = await tx.transaction(async (sp) => {
        const [r] = await sp
          .insert(searches)
          .values({
            userId,
            snapshot,
            effectiveFirstChoiceFieldId: plan.effectiveFirstChoiceFieldId,
            mode: plan.mode,
            status: "SEARCHING",
            startAt: plan.startAt,
            endAt: plan.endAt,
          })
          .returning();
        return r!;
      });
      await tx.insert(searchOptions).values(
        plan.list.map((f) => ({
          searchId: row.id,
          fieldId: f.fieldId,
          structureId: f.structureId,
          startAt: plan.startAt,
          endAt: plan.endAt,
          rank: f.rank,
          state: "pending" as const,
          priceCents: f.priceCents,
        })),
      );
      if (opts.saveAsDefault && plan.recapEditable) {
        const patch = {
          automaticBookingDefault: plan.mode === "auto",
          orderedFieldIds: plan.orderedFieldIds,
          excludedFieldIds: plan.excludedFieldIds,
          updatedAt: new Date(),
        };
        await tx
          .insert(playerPrefs)
          .values({ userId, ...patch })
          .onConflictDoUpdate({ target: playerPrefs.userId, set: patch });
      }
      // written through the transaction: a rollback/retry leaves no orphan `search` operation
      const op = await startOperation(
        {
          type: "search",
          userId,
          searchId: row.id,
          actorRole: "player",
          channel: opts.channel ?? "pwa",
        },
        tx,
      );
      await runInOperation(op, () =>
        audit(tx, {
          type: "search.created",
          entityType: "search",
          entityId: row.id,
          actorUserId: userId,
          actorRole: "player",
          payload: { mode: plan.mode, options: plan.list.length, startAt: plan.startAt, savedAsDefault: Boolean(opts.saveAsDefault && plan.recapEditable) },
        }),
      );
      c.events.push({ type: "search.updated", userId, searchId: row.id });
      return row.id;
    });
  } catch (e) {
    // searches_one_active_per_user_uq: another request won the race
    if (pgCode(e) === "23505") {
      const other = await getActiveSearchId(userId);
      if (other) return { ok: false, error: "active_search_exists", searchId: other };
    }
    throw e;
  }

  await evaluateSearch(searchId);
  const view = await getSearch(searchId);
  return { ok: true, search: view! };
}

async function getActiveSearchId(userId: string): Promise<string | undefined> {
  const [s] = await db
    .select({ id: searches.id })
    .from(searches)
    .where(and(eq(searches.userId, userId), inArray(searches.status, [...ACTIVE_SEARCH])));
  return s?.id;
}

/** UC11 «Interrompi»: the search can no longer generate bookings. */
export async function cancelSearch(
  userId: string,
  searchId: string,
): Promise<{ status: "cancelled" | "not_active" | "forbidden" | "not_found" }> {
  const dropped: string[] = [];
  const r = await runTx(async (c) => {
    const { tx } = c;
    dropped.length = 0; // the transaction may be retried
    const [s] = await tx.select().from(searches).where(eq(searches.id, searchId)).for("update");
    if (!s) return { status: "not_found" as const };
    if (s.userId !== userId) return { status: "forbidden" as const };
    if (!(ACTIVE_SEARCH as readonly string[]).includes(s.status)) return { status: "not_active" as const };
    await tx.update(searches).set({ status: "CANCELLED", updatedAt: new Date() }).where(eq(searches.id, searchId));
    const closed = await tx
      .update(searchOptions)
      .set({ state: "unavailable", updatedAt: new Date() })
      .where(and(eq(searchOptions.searchId, searchId), inArray(searchOptions.state, ["pending", "available"])))
      .returning();
    for (const o of closed) {
      for (const ch of await cancelOrphanChecks(c, o.fieldId, o.startAt, o.endAt)) dropped.push(ch.id);
    }
    await audit(tx, {
      type: "search.cancelled",
      entityType: "search",
      entityId: searchId,
      actorUserId: userId,
      actorRole: "player",
    });
    c.events.push({ type: "search.updated", userId, searchId });
    c.after.push(async () => {
      await finishSearchOp(searchId, "not_completed");
      await closeCheckOps(dropped);
    });
    return { status: "cancelled" as const };
  });
  return r;
}
