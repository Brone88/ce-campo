/** Profili di strutture con nome (Trello #100): solo ordine ed esclusioni; formato, raggio e prezzo restano personali. */
import { and, asc, eq, count, sql } from "drizzle-orm";
import type { StructureProfile, StructureProfileInput } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { isUniqueViolationOn, PROFILE_NAME_UQ } from "../db/errors";

const { playerPrefs, playerStructureProfiles: profiles } = schema;

export const MAX_PROFILES_PER_PLAYER = 20;

export type ProfileErrorCode = "unknown_profile" | "profile_name_taken" | "too_many_profiles";

/** Errore di dominio tipizzato: le rotte lo mappano su uno stato HTTP. */
export class ProfileError extends Error {
  constructor(public readonly code: ProfileErrorCode) {
    super(code);
  }
}

export interface ResolvedStructurePrefs {
  ordered: string[];
  excluded: string[];
  profile: { id: string; name: string } | null;
}

const view = (r: typeof profiles.$inferSelect): StructureProfile => ({
  id: r.id,
  name: r.name,
  orderedStructureIds: r.orderedStructureIds,
  excludedStructureIds: r.excludedStructureIds,
});

export async function listProfiles(userId: string): Promise<StructureProfile[]> {
  const rows = await db.select().from(profiles).where(eq(profiles.userId, userId)).orderBy(asc(sql`lower(${profiles.name})`), asc(profiles.id));
  return rows.map(view);
}

export async function createProfile(userId: string, input: StructureProfileInput): Promise<StructureProfile> {
  return db.transaction(async (tx) => {
    // serializzato per giocatore (blocco sulla riga utente, che non ferma gli inserimenti con chiave esterna verso l'utente): conteggio e inserimento non si incrociano con una richiesta gemella
    await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId)).for("no key update");
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(profiles).where(eq(profiles.userId, userId));
    if (n >= MAX_PROFILES_PER_PLAYER) throw new ProfileError("too_many_profiles");
    let ordered = input.orderedStructureIds;
    let excluded = input.excludedStructureIds;
    if (!ordered || !excluded) {
      const [prefs] = await tx.select().from(playerPrefs).where(eq(playerPrefs.userId, userId));
      ordered ??= prefs?.orderedStructureIds ?? [];
      excluded ??= prefs?.excludedStructureIds ?? [];
    }
    try {
      const [row] = await tx.insert(profiles).values({ userId, name: input.name, orderedStructureIds: ordered, excludedStructureIds: excluded }).returning();
      return view(row!);
    } catch (e) {
      if (isUniqueViolationOn(e, PROFILE_NAME_UQ)) throw new ProfileError("profile_name_taken");
      throw e;
    }
  });
}

export async function updateProfile(userId: string, id: string, input: StructureProfileInput): Promise<StructureProfile> {
  try {
    const [row] = await db
      .update(profiles)
      .set({
        name: input.name,
        ...(input.orderedStructureIds ? { orderedStructureIds: input.orderedStructureIds } : {}),
        ...(input.excludedStructureIds ? { excludedStructureIds: input.excludedStructureIds } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(profiles.id, id), eq(profiles.userId, userId)))
      .returning();
    if (!row) throw new ProfileError("unknown_profile");
    return view(row);
  } catch (e) {
    if (isUniqueViolationOn(e, PROFILE_NAME_UQ)) throw new ProfileError("profile_name_taken");
    throw e;
  }
}

export async function deleteProfile(userId: string, id: string): Promise<void> {
  const del = await db.delete(profiles).where(and(eq(profiles.id, id), eq(profiles.userId, userId))).returning({ id: profiles.id });
  if (del.length === 0) throw new ProfileError("unknown_profile");
}

/** Ordine ed esclusioni di base di una ricerca: del profilo scelto (deve essere del giocatore), altrimenti la preferenza personale. */
export async function resolveStructurePrefs(userId: string, profileId?: string | null): Promise<ResolvedStructurePrefs> {
  if (profileId) {
    const [p] = await db.select().from(profiles).where(and(eq(profiles.id, profileId), eq(profiles.userId, userId)));
    if (!p) throw new ProfileError("unknown_profile");
    return { ordered: p.orderedStructureIds, excluded: p.excludedStructureIds, profile: { id: p.id, name: p.name } };
  }
  const [prefs] = await db.select().from(playerPrefs).where(eq(playerPrefs.userId, userId));
  return { ordered: prefs?.orderedStructureIds ?? [], excluded: prefs?.excludedStructureIds ?? [], profile: null };
}
