/** Who may act on a structure (docs/03). Webhook-authenticated actors without a user id are trusted by the caller. */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { Actor } from "./commands";

export async function canActOnStructure(actor: Actor, structureId: string): Promise<boolean> {
  if (actor.role === "system" || actor.role === "admin") return true;
  if (actor.role !== "gestore") return false;
  if (!actor.userId) return true; // channel adapters authenticate the sender before calling the domain
  const [s] = await db
    .select({ manager: schema.structures.managerUserId })
    .from(schema.structures)
    .where(eq(schema.structures.id, structureId));
  if (s?.manager === actor.userId) return true;
  const [m] = await db
    .select({ u: schema.structureMembers.userId })
    .from(schema.structureMembers)
    .where(and(eq(schema.structureMembers.structureId, structureId), eq(schema.structureMembers.userId, actor.userId)));
  return Boolean(m);
}
