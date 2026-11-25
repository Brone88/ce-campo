/**
 * Chi sta chiamando (o viene chiamato) e per quali strutture: base dei tool dell'assistente vocale.
 * Un gestore con telefono verificato vale per le strutture che gestisce; il telefono di contatto
 * di una struttura vale per quella struttura. Un numero solo in whitelist non ha strutture.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "../db/client";

export interface CallerIdentity {
  userId: string | null;
  structureIds: string[];
}

/** Strutture che un utente gestisce o di cui e' membro. */
export async function structureIdsOfUser(userId: string, ids: Set<string> = new Set()): Promise<Set<string>> {
  const managed = await db.select({ id: schema.structures.id }).from(schema.structures).where(eq(schema.structures.managerUserId, userId));
  for (const r of managed) ids.add(r.id);
  const member = await db.select({ id: schema.structureMembers.structureId }).from(schema.structureMembers).where(eq(schema.structureMembers.userId, userId));
  for (const r of member) ids.add(r.id);
  return ids;
}

export async function identifyGestoreCaller(phone: string): Promise<CallerIdentity> {
  const ids = new Set<string>();
  const [u] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.phoneE164, phone), eq(schema.users.role, "gestore"), isNotNull(schema.users.phoneVerifiedAt)))
    .limit(1);
  if (u) await structureIdsOfUser(u.id, ids);
  const contact = await db.select({ id: schema.structures.id }).from(schema.structures).where(eq(schema.structures.contactPhoneE164, phone));
  for (const r of contact) ids.add(r.id);
  return { userId: u?.id ?? null, structureIds: [...ids] };
}

