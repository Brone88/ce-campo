/** Scrittura dei campi con il vincolo «un solo preferito per (struttura, formato)», in una transazione. */
import { and, eq, ne, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { Tx } from "./tx";

const { fields } = schema;
type FieldRow = typeof fields.$inferSelect;
type FieldInsert = typeof fields.$inferInsert;

/** Serializza le scritture dei campi di una struttura: due richieste concorrenti non possono lasciare due preferiti. */
async function lockStructure(tx: Tx, structureId: string) {
  await tx.execute(sql`select id from structures where id = ${structureId} for update`);
}

/** Azzera il preferito degli altri campi della stessa struttura e formato. */
async function clearOthers(tx: Tx, structureId: string, footballType: FieldRow["footballType"], exceptId?: string) {
  await tx
    .update(fields)
    .set({ preferred: false, updatedAt: new Date() })
    .where(and(eq(fields.structureId, structureId), eq(fields.footballType, footballType), eq(fields.preferred, true), exceptId ? ne(fields.id, exceptId) : undefined));
}

export async function createField(values: FieldInsert): Promise<FieldRow> {
  return db.transaction(async (tx) => {
    await lockStructure(tx, values.structureId);
    if (values.preferred) await clearOthers(tx, values.structureId, values.footballType);
    const [f] = await tx.insert(fields).values(values).returning();
    return f!;
  });
}

/** Aggiorna un campo; undefined se non esiste. Un preferito che cambia formato diventa l'unico preferito del nuovo. */
export async function patchField(fieldId: string, patch: Partial<FieldInsert>): Promise<FieldRow | undefined> {
  return db.transaction(async (tx) => {
    const [pre] = await tx.select({ structureId: fields.structureId }).from(fields).where(eq(fields.id, fieldId));
    if (!pre) return undefined;
    await lockStructure(tx, pre.structureId);
    const [before] = await tx.select().from(fields).where(eq(fields.id, fieldId)).for("update");
    if (!before) return undefined;
    const footballType = patch.footballType ?? before.footballType;
    const preferred = patch.preferred ?? before.preferred;
    if (preferred && (patch.preferred === true || footballType !== before.footballType)) await clearOthers(tx, before.structureId, footballType, fieldId);
    const [after] = await tx.update(fields).set({ ...patch, updatedAt: new Date() }).where(eq(fields.id, fieldId)).returning();
    return after!;
  });
}

/**
 * Sostituisce (o toglie, con `null`) la foto di un campo. Il file vecchio si rimuove a chi chiama, dopo il commit:
 * restituisce la chiave precedente, o undefined se il campo non esiste.
 */
export async function swapPhotoKey(fieldId: string, photoKey: string | null): Promise<{ field: FieldRow; previous: string | null } | undefined> {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(fields).where(eq(fields.id, fieldId)).for("update");
    if (!before) return undefined;
    const [field] = await tx.update(fields).set({ photoKey, updatedAt: new Date() }).where(eq(fields.id, fieldId)).returning();
    return { field: field!, previous: before.photoKey };
  });
}
