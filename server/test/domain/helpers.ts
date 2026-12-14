import { randomInt, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import "./setup";
import { db, pool, schema } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrate";
import { localToUtc } from "../../src/domain/time";
import type { Actor } from "../../src/domain/commands";
import { env } from "../../src/config/env";
import { setDomainConfig } from "../../src/domain/config";
import { answerCheck, closeStructure, openSlots, createSearch, getSearch, previewClosure } from "../../src/domain";
import { lockField } from "../../src/domain/tx";
import type { FootballType } from "@cecampo/shared";

export { db, pool, schema };

export const hasDb = true;

/** Run migrations once per process, serialized across parallel test files with an advisory lock. */
export async function migrateOnce() {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(424242)");
    await runMigrations(db);
  } finally {
    await client.query("select pg_advisory_unlock(424242)").catch(() => undefined);
    client.release();
  }
}

export async function closeDb() {
  await pool.end();
}

/** A wall-clock slot in Europe/Rome. Far in the future and DST-neutral by default (June). */
export const slot = (day = 0, hour = 20, minute = 0) => {
  const d = new Date(Date.UTC(2037, 5, 1 + day));
  return localToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, minute);
};
export const plus = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);

export const gestoreActor = (userId: string | null): Actor => ({ userId, role: "gestore", channel: "pwa" });
export const systemActor: Actor = { userId: null, role: "system", channel: "system" };

export function resetConfig() {
  setDomainConfig({
    gestoreCheckFallbackMinutes: 15,
    gestoreFieldChoiceMinutes: 10,
    phoneRetryIntervalMin: 10,
    phoneRetryMax: 3,
    accountDeletionGraceDays: env.ACCOUNT_DELETION_GRACE_DAYS,
    noticeAlertDays: 7,
    agentTurnsPerHour: env.AGENT_TURNS_PER_HOUR,
    agentTurnsPerDay: env.AGENT_TURNS_PER_DAY,
    phoneConcurrentCalls: env.PHONE_CONCURRENT_CALLS,
    phoneBusyDeferSec: env.PHONE_BUSY_DEFER_SEC,
    gestorePushAckSeconds: 0,
    usdEurRate: env.REPORT_USD_EUR_RATE,
    playerPlanPriceEur: env.PLAYER_PLAN_PRICE_EUR,
    gestorePlanPriceEur: env.GESTORE_PLAN_PRICE_EUR,
    playerTrialDays: env.PLAYER_TRIAL_DAYS,
    gestoreTrialDays: env.GESTORE_TRIAL_DAYS,
    playerFreeDailyTokens: env.PLAYER_FREE_DAILY_TOKENS,
    moveRequests: false,
  });
}

export interface StructureFx {
  id: string;
  gestoreId: string;
  name: string;
}
export interface FieldFx {
  id: string;
  structureId: string;
  name: string;
}

/** Isolated fixtures: every test world lives at its own random place so catalog filters keep worlds apart. */
export class World {
  readonly lat = randomInt(-7000, 7000) / 100 + 0.0123;
  readonly lng = randomInt(-17000, 17000) / 100 + 0.0456;
  readonly tag = randomUUID().slice(0, 8);
  private structureIds: string[] = [];
  private fieldStructure = new Map<string, string>();
  private n = 0;

  /** Preferences are per structure: a field id of this world stands for its structure (first position wins). */
  private structuresOf(ids: string[]): string[] {
    return [...new Set(ids.map((id) => this.fieldStructure.get(id) ?? id))];
  }

  async structure(opts: { status?: "active" | "draft" } = {}): Promise<StructureFx> {
    const name = `S${++this.n}-${this.tag}`;
    const [gestore] = await db
      .insert(schema.users)
      .values({
        role: "gestore",
        name: `Gestore ${name}`,
        email: `g-${name}-${randomUUID().slice(0, 6)}@test.local`.toLowerCase(),
        emailVerifiedAt: new Date(),
        phoneE164: `+39333${randomInt(1000000, 9999999)}`,
        phoneVerifiedAt: new Date(),
      })
      .returning();
    const [s] = await db
      .insert(schema.structures)
      .values({
        name,
        status: opts.status ?? "active",
        lat: this.lat + this.n * 0.0005,
        lng: this.lng,
        coordinatesVerified: true,
        managerUserId: gestore!.id,
      })
      .returning();
    this.structureIds.push(s!.id);
    return { id: s!.id, gestoreId: gestore!.id, name };
  }

  async field(
    structureId: string,
    opts: { type?: FootballType; env?: "indoor" | "outdoor"; priceCents?: number; name?: string } = {},
  ): Promise<FieldFx> {
    const name = opts.name ?? `Campo-${++this.n}-${this.tag}`;
    const [f] = await db
      .insert(schema.fields)
      .values({
        structureId,
        name,
        footballType: opts.type ?? 5,
        environment: opts.env ?? "outdoor",
        price90Cents: opts.priceCents ?? 8000,
      })
      .returning();
    this.fieldStructure.set(f!.id, structureId);
    return { id: f!.id, structureId, name };
  }

  /** Verified player with prefs; `order` is the global preference order and `excluded` the excluded set: structure ids, or ids of this world's fields (mapped to their structure). */
  async player(
    opts: {
      order?: string[];
      excluded?: string[];
      auto?: boolean;
      verified?: boolean;
      radiusKm?: number;
      maxPriceCents?: number | null;
      /** The profile's format (searches need one); null leaves it unset. Default 5. */
      footballType?: number | null;
      environment?: "indoor" | "outdoor" | null;
      at?: { lat: number; lng: number };
    } = {},
  ) {
    const verified = opts.verified ?? true;
    const [u] = await db
      .insert(schema.users)
      .values({
        role: "player",
        name: `Player ${this.tag}-${++this.n}`,
        email: `p-${this.tag}-${this.n}-${randomUUID().slice(0, 6)}@test.local`.toLowerCase(),
        emailVerifiedAt: verified ? new Date() : null,
        phoneE164: `+39320${randomInt(1000000, 9999999)}`,
        phoneVerifiedAt: verified ? new Date() : null,
        identityVerifiedAt: verified ? new Date() : null,
        identityMethod: verified ? "SPID" : null,
      })
      .returning();
    const home = opts.at ?? { lat: this.lat, lng: this.lng };
    await db.insert(schema.playerPrefs).values({
      userId: u!.id,
      orderedStructureIds: this.structuresOf(opts.order ?? []),
      excludedStructureIds: this.structuresOf(opts.excluded ?? []),
      automaticBookingDefault: opts.auto ?? false,
      footballType: opts.footballType === undefined ? 5 : opts.footballType,
      environment: opts.environment ?? null,
      radiusKm: opts.radiusKm ?? 5,
      maxPriceCents: opts.maxPriceCents ?? null,
      homeLat: home.lat,
      homeLng: home.lng,
    });
    return u!;
  }

  async cleanup() {
    if (this.structureIds.length === 0) return;
    await db.execute(
      sql`update structures set status = 'archived' where id in (${sql.join(
        this.structureIds.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`,
    );
  }
}

export async function search(
  userId: string,
  start: Date,
  overrides: Parameters<typeof createSearch>[2] = undefined,
  opts?: Parameters<typeof createSearch>[3],
) {
  const r = await createSearch(userId, { startAt: start }, overrides, opts);
  if (!r.ok) throw new Error(`createSearch failed: ${JSON.stringify(r)}`);
  return r.search;
}

/** The newest check that has `fieldId` among its candidates (a check is per structure and format). */
export async function checkFor(fieldId: string, start: Date) {
  const [c] = await db
    .select({ c: schema.availabilityChecks })
    .from(schema.availabilityCheckFields)
    .innerJoin(schema.availabilityChecks, eq(schema.availabilityChecks.id, schema.availabilityCheckFields.checkId))
    .where(and(eq(schema.availabilityCheckFields.fieldId, fieldId), eq(schema.availabilityChecks.startAt, start)))
    .orderBy(desc(schema.availabilityChecks.requestedAt))
    .limit(1);
  return c?.c;
}

export async function checksFor(fieldId: string, start: Date) {
  const rows = await db
    .select({ c: schema.availabilityChecks })
    .from(schema.availabilityCheckFields)
    .innerJoin(schema.availabilityChecks, eq(schema.availabilityChecks.id, schema.availabilityCheckFields.checkId))
    .where(and(eq(schema.availabilityCheckFields.fieldId, fieldId), eq(schema.availabilityChecks.startAt, start)));
  return rows.map((r) => r.c);
}

/** Candidate rows of a check, by `ord`. */
export async function candidatesOf(checkId: string) {
  return db
    .select()
    .from(schema.availabilityCheckFields)
    .where(eq(schema.availabilityCheckFields.checkId, checkId))
    .orderBy(schema.availabilityCheckFields.ord);
}

export async function answer(
  structure: StructureFx,
  fieldId: string,
  start: Date,
  ans: "yes" | "no",
  extra: { idempotencyKey?: string; fieldId?: string; fieldOrd?: number } = {},
) {
  const c = await checkFor(fieldId, start);
  if (!c) throw new Error("no check for slot");
  return answerCheck({
    checkId: c.id,
    answer: ans,
    actor: gestoreActor(structure.gestoreId),
    ...extra,
  });
}

export async function delegate(structure: StructureFx, fieldId: string, start: Date) {
  const r = await openSlots(structure.id, { kind: "single", fieldId, startAt: start }, gestoreActor(structure.gestoreId));
  if (r.status !== "applied") throw new Error(`open slots failed: ${JSON.stringify(r)}`);
  return r;
}

export async function bookingsOf(fieldId: string) {
  return db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, fieldId));
}
export async function bookingOfSearch(searchId: string) {
  const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.searchId, searchId));
  return b;
}
export async function optionState(searchId: string, fieldId: string) {
  const [o] = await db
    .select()
    .from(schema.searchOptions)
    .where(and(eq(schema.searchOptions.searchId, searchId), eq(schema.searchOptions.fieldId, fieldId)));
  return o;
}
export async function stateOf(searchId: string) {
  const s = await getSearch(searchId);
  return s!;
}
export async function outbox(filter: { kind: string; userId?: string; structureId?: string; bookingId?: string }) {
  const rows = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.kind, filter.kind));
  return rows.filter(
    (r) =>
      (!filter.userId || r.userId === filter.userId) &&
      (!filter.structureId || r.structureId === filter.structureId) &&
      (!filter.bookingId || r.bookingId === filter.bookingId),
  );
}
export async function auditOf(entityId: string, type?: string) {
  const rows = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, entityId));
  return type ? rows.filter((r) => r.type === type) : rows;
}

/**
 * `closeStructure` as the portal does it: the preview first, then the confirmation with the token the preview returned.
 * A closure that cancels bookings is refused without it (`preview_required`).
 */
export async function closeSeen(input: Parameters<typeof closeStructure>[0]) {
  const { structureId, ranges, actor, fieldId } = input;
  const preview = await previewClosure({ structureId, ranges, actor, fieldId });
  return closeStructure({ ...input, previewToken: preview.previewToken });
}

/**
 * An automatic booking on `field`: the slot is delegated and a player who books on the spot searches it. The search
 * considers only this structure, so the booking lands on `field`.
 */
export async function bookedSlot(w: World, s: StructureFx, field: FieldFx, start: Date) {
  await delegate(s, field.id, start);
  const p = await w.player({ order: [field.id], auto: true, radiusKm: 48 });
  const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
  const sr = await search(p.id, start, { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
  const b = await bookingOfSearch(sr.id);
  if (!b) throw new Error("no booking was made");
  if (b.fieldId !== field.id) throw new Error("the booking is on another field");
  return { p, b, start };
}

/** A field lock held by another transaction until `release()`: whatever needs the field waits behind it. */
export async function holdFieldLock(fieldId: string) {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let locked!: () => void;
  const got = new Promise<void>((r) => (locked = r));
  const done = db.transaction(async (tx) => {
    await lockField(tx, fieldId);
    locked();
    await gate;
  });
  done.catch(() => undefined);
  await got;
  return {
    release: async () => {
      open();
      await done;
    },
    /** For `finally`: releases and waits for the holder, ignoring its error. */
    cleanup: async () => {
      open();
      await Promise.allSettled([done]);
    },
  };
}

/** Waits until a session is really blocked on the advisory lock of the field (never a fixed sleep). */
export async function waitBlockedOn(fieldId: string) {
  for (let i = 0; i < 400; i++) {
    const r = await db.execute(
      sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and objid::bigint = (hashtext(${"field:" + fieldId})::bigint & 4294967295)`,
    );
    if ((r.rows[0] as { n: number }).n >= 1) return;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("nothing blocked on the field lock");
}

/** A BOOKED booking inserted straight into the table (no search, no arbitration): for tests that commit it at a chosen moment. */
export async function insertBooking(w: World, s: { id: string }, fieldId: string, start: Date, minutes = 90) {
  const player = await w.player();
  const [b] = await db
    .insert(schema.bookings)
    .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId, startAt: start, endAt: plus(start, minutes), priceCents: 6000 })
    .returning();
  return b!;
}
