/** /admin/api/structures, fields, contacts, availability, audit (docs/06 §12). Nessun endpoint scrive slot_states. */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, ilike, inArray, or, sql } from "drizzle-orm";
import { Router, type Request } from "express";
import {
  AdminCancellationWindowSchema,
  AdminManagerInviteSchema,
  AdminManagerSchema,
  AdminPreferredSchema,
  AdminStructureCreateSchema,
  AdminStructurePatchSchema,
  CallWindowsSchema,
  FieldInputSchema,
  FieldPatchSchema,
  ServiceStateSchema,
} from "@cecampo/shared";
import { brand, env } from "../../config/env";
import { db, schema } from "../../db/client";
import { createTelegramLinkRequest, createWhatsAppLinkRequest, findActiveLink, insertActiveLink, setPrimaryLink, LinkError } from "../../channels/linking";
import { sendEmail } from "../../metering/providers/resend";
import { resolvePreferredChannel } from "../../domain/channels";
import { lockFields } from "../../domain/tx";
import { getCalendar, localToUtc, parseYMD, addDays } from "../../domain";
import { activationChecklist, loadStructure, managerUserIds, readCallWindows, writeCallWindows } from "../../http/structures";
import { HttpError, parse } from "../../http/util";
import { adminError } from "./auth";

const {
  structures,
  fields,
  users,
  channelLinks,
  structureMembers,
  eventsAudit,
  slotStates,
  idempotencyKeys,
  bookings,
  conflicts,
  notificationsOutbox,
  searchOptions,
  availabilityChecks,
  searches,
  delegations,
  delegationSlots,
  externalEvents,
  operations,
  conversations,
} = schema;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const uuidOk = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function idParam(req: Request, name = "id"): string {
  const v = req.params[name];
  if (!uuidOk(v)) throw adminError(404, "not_found");
  return v;
}
const q = (req: Request, k: string) => (typeof req.query[k] === "string" && req.query[k] ? (req.query[k] as string) : undefined);

const maskPhone = (p: string | null) => (p ? `${p.slice(0, 3)} ••• ••• ${p.slice(-4)}` : null);

/** Audit amministrativo: operatore, entita', prima/dopo (mai segreti). */
async function audit(req: Request, type: string, structureId: string, entityType: string, entityId: string, change: Record<string, unknown>) {
  await db.insert(eventsAudit).values({
    type,
    actorRole: "admin",
    entityType,
    entityId,
    payload: { structureId, operator: req.admin?.email ?? null, ...change },
  });
}

function diff<T extends Record<string, unknown>>(before: T, after: Partial<T>) {
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(after)) {
    if (v === undefined) continue;
    const b = before[k];
    if (JSON.stringify(b) !== JSON.stringify(v)) changes[k] = [b ?? null, v];
  }
  return changes;
}

function structureJson(s: typeof structures.$inferSelect) {
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    serviceState: s.serviceState,
    street: s.street,
    streetNumber: s.streetNumber,
    postalCode: s.postalCode,
    city: s.city,
    province: s.province,
    country: s.country,
    lat: s.lat,
    lng: s.lng,
    coordinatesVerified: s.coordinatesVerified,
    timezone: s.timezone,
    internalNotes: s.internalNotes,
    contactName: s.contactName,
    contactPhone: maskPhone(s.contactPhoneE164),
    preferredChannel: s.preferredChannel,
    cancellationFreeWindowMinutes: s.cancellationFreeWindowMinutes,
    operationalAuthorizationAt: s.operationalAuthorizationAt?.toISOString() ?? null,
    managerUserId: s.managerUserId,
    version: s.version,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}
const fieldJson = (f: typeof fields.$inferSelect) => ({
  id: f.id,
  structureId: f.structureId,
  name: f.name,
  footballType: f.footballType,
  environment: f.environment,
  surface: f.surface,
  price90Cents: f.price90Cents,
  status: f.status,
});

const isUniqueViolation = (e: unknown) => ((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === "23505";

type Update = Partial<typeof structures.$inferInsert>;

function toColumns(b: ReturnType<typeof AdminStructurePatchSchema.parse>): Update {
  const { operationalAuthorization, version: _v, fields: _f, contactPhoneE164, ...rest } = b as typeof b & { fields?: unknown };
  void _v;
  void _f;
  const out: Update = { ...rest };
  if (contactPhoneE164 !== undefined) out.contactPhoneE164 = contactPhoneE164;
  if (operationalAuthorization !== undefined) out.operationalAuthorizationAt = operationalAuthorization ? new Date() : null;
  return out;
}

/** Aggiornamento con concorrenza ottimistica: `version` obsoleta => 409. */
async function updateStructure(req: Request, id: string, patch: Update, version: number | undefined, auditType: string, extra: Record<string, unknown> = {}) {
  const before = await loadStructure(id);
  if (version !== undefined && version !== before.version) throw adminError(409, "version_conflict", "La struttura è stata modificata da qualcun altro.");
  const changes = diff(before as unknown as Record<string, unknown>, patch as Record<string, unknown>);
  let updated;
  try {
    [updated] = await db
      .update(structures)
      .set({ ...patch, version: before.version + 1, updatedAt: new Date() })
      .where(and(eq(structures.id, id), eq(structures.version, before.version)))
      .returning();
  } catch (e) {
    if (isUniqueViolation(e)) throw adminError(409, "name_taken", "Esiste già una struttura con questo nome.");
    throw e;
  }
  if (!updated) throw adminError(409, "version_conflict");
  // le coordinate non sono tracciate col contenuto sensibile; il telefono si audita mascherato
  if ("contactPhoneE164" in changes) changes.contactPhoneE164 = [maskPhone(before.contactPhoneE164), maskPhone(updated.contactPhoneE164)];
  await audit(req, auditType, id, "structure", id, { changes, ...extra });
  return updated;
}

export function adminStructuresRouter(): Router {
  const r = Router();

  /* ───────── Elenco e statistiche ───────── */

  r.get("/structures", async (req, res) => {
    const search = q(req, "q");
    const status = q(req, "status");
    const footballType = q(req, "footballType") ? Number(q(req, "footballType")) : undefined;
    const incomplete = q(req, "incomplete") === "1" || q(req, "incomplete") === "true";
    const sort = q(req, "sort") ?? "name";
    const page = Math.max(1, Number(q(req, "page") ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(q(req, "pageSize") ?? 25)));

    const all = await db.select().from(structures);
    const fs = await db.select().from(fields);
    const byStructure = new Map<string, (typeof fs)[number][]>();
    for (const f of fs) byStructure.set(f.structureId, [...(byStructure.get(f.structureId) ?? []), f]);

    const counts = { draft: 0, active: 0, suspended: 0, archived: 0 } as Record<string, number>;
    for (const s of all) counts[s.status] = (counts[s.status] ?? 0) + 1;
    const types = [...new Set(fs.map((f) => f.footballType))].sort((a, b) => a - b);

    // "Da completare": bozze (e sospese) con requisiti mancanti; il primo motivo alimenta la riga della statistica.
    const checklists = new Map<string, Awaited<ReturnType<typeof activationChecklist>>>();
    for (const s of all.filter((x) => x.status === "draft" || x.status === "suspended" || incomplete)) {
      checklists.set(s.id, await activationChecklist(s.id));
    }
    const toComplete = all.filter((s) => (s.status === "draft" || s.status === "suspended") && !checklists.get(s.id)?.canActivate);

    const needle = search?.toLowerCase();
    let rows = all.filter((s) => {
      if (status && s.status !== status) return false;
      if (needle && ![s.name, s.city, s.street, s.postalCode].some((x) => x?.toLowerCase().includes(needle))) return false;
      if (footballType && !(byStructure.get(s.id) ?? []).some((f) => f.footballType === footballType)) return false;
      if (incomplete && checklists.get(s.id)?.canActivate !== false) return false;
      return true;
    });
    const key = (s: (typeof all)[number]) => (sort === "created" ? s.createdAt.getTime() : sort === "updated" ? s.updatedAt.getTime() : s.name.toLowerCase());
    rows = rows.sort((a, b) => (key(a) < key(b) ? (sort === "name" ? -1 : 1) : key(a) > key(b) ? (sort === "name" ? 1 : -1) : 0));
    const total = rows.length;
    rows = rows.slice((page - 1) * pageSize, page * pageSize);

    res.json({
      stats: {
        total: all.length,
        byStatus: counts,
        fields: fs.length,
        footballTypes: types,
        toComplete: { count: toComplete.length, firstReason: toComplete[0] ? (checklists.get(toComplete[0].id)?.blocking[0] ?? null) : null },
      },
      page,
      pageSize,
      total,
      items: rows.map((s) => {
        const sf = byStructure.get(s.id) ?? [];
        return {
          id: s.id,
          name: s.name,
          city: s.city,
          address: [s.street, s.streetNumber].filter(Boolean).join(" ") || null,
          status: s.status,
          serviceState: s.serviceState,
          fieldCount: sf.length,
          footballTypes: [...new Set(sf.map((f) => f.footballType))].sort((a, b) => a - b),
          incomplete: checklists.get(s.id) ? !checklists.get(s.id)!.canActivate : null,
          updatedAt: s.updatedAt.toISOString(),
        };
      }),
    });
  });

  /* ───────── Creazione, scheda, modifica ───────── */

  r.post("/structures", async (req, res) => {
    const b = parse(AdminStructureCreateSchema, req.body);
    const { fields: initialFields, ...rest } = b;
    const cols = toColumns({ ...rest } as never);
    try {
      const created = await db.transaction(async (tx) => {
        const [s] = await tx.insert(structures).values({ ...cols, name: b.name, status: "draft", serviceState: "setup" }).returning();
        if (initialFields?.length) await tx.insert(fields).values(initialFields.map((f) => ({ ...f, structureId: s!.id })));
        return s!;
      });
      await audit(req, "structure.created", created.id, "structure", created.id, { after: { name: created.name, status: "draft", fields: initialFields?.length ?? 0 } });
      res.status(201).json({ structure: structureJson(created), checklist: await activationChecklist(created.id) });
    } catch (e) {
      if (isUniqueViolation(e)) throw adminError(409, "name_taken", "Esiste già una struttura con questo nome.");
      throw e;
    }
  });

  r.get("/structures/:id", async (req, res) => {
    const id = idParam(req);
    const s = await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const fs = await db.select().from(fields).where(eq(fields.structureId, id)).orderBy(asc(fields.name));
    const [manager] = s.managerUserId
      ? await db.select({ id: users.id, name: users.name, email: users.email, phoneVerified: users.phoneVerifiedAt }).from(users).where(eq(users.id, s.managerUserId))
      : [];
    res.json({
      structure: structureJson(s),
      fields: fs.map(fieldJson),
      manager: manager ? { id: manager.id, name: manager.name, email: manager.email, phoneVerified: Boolean(manager.phoneVerified) } : null,
      callWindows: await readCallWindows(id, true),
      checklist: await activationChecklist(id),
    });
  });

  r.patch("/structures/:id", async (req, res) => {
    const id = idParam(req);
    const b = parse(AdminStructurePatchSchema, req.body);
    const u = await updateStructure(req, id, toColumns(b), b.version, "structure.updated");
    res.json({ structure: structureJson(u), checklist: await activationChecklist(id) });
  });

  r.put("/structures/:id/cancellation-window", async (req, res) => {
    const id = idParam(req);
    const b = parse(AdminCancellationWindowSchema, req.body);
    const u = await updateStructure(req, id, { cancellationFreeWindowMinutes: b.hours * 60 }, b.version, "structure.cancellation_window");
    res.json({ structure: structureJson(u) });
  });

  /* ───────── Stato amministrativo e di servizio ───────── */

  const transition = (to: "active" | "suspended" | "archived", from: Array<"draft" | "active" | "suspended" | "archived">) => async (req: Request, res: import("express").Response) => {
    const id = idParam(req);
    const s = await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    if (!from.includes(s.status)) throw adminError(409, "invalid_transition", `Transizione non consentita: ${s.status} → ${to}`);
    if (to === "active") {
      const cl = await activationChecklist(id);
      if (!cl.canActivate) throw adminError(422, "activation_blocked", "Requisiti di attivazione mancanti.", cl.blocking);
    }
    const u = await updateStructure(req, id, { status: to }, undefined, "structure.status", { transition: [s.status, to] });
    res.json({ structure: structureJson(u), checklist: await activationChecklist(id) });
  };
  r.post("/structures/:id/activate", transition("active", ["draft", "suspended"]));
  r.post("/structures/:id/suspend", transition("suspended", ["active"]));
  r.post("/structures/:id/archive", transition("archived", ["active", "suspended"]));

  /**
   * Elimina struttura, campi, gestore (1:1) e tutto cio' che ne dipende, storico compreso, in una transazione.
   * Rifiutata se restano prenotazioni future attive. Nessuna migrazione: le FK non-cascade si risolvono
   * cancellando prima i figli o azzerando i riferimenti nullable (operations resta: i costi restano nel report).
   */
  r.delete("/structures/:id", async (req, res) => {
    const id = idParam(req);
    const before = await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const managerUserId = before.managerUserId;
    const counts = await db.transaction(async (tx) => {
      // stessa serializzazione dei commit di prenotazione: nessuna prenotazione nasce tra il controllo e la cancellazione
      const lockedFields = await tx.select({ id: fields.id }).from(fields).where(eq(fields.structureId, id));
      await lockFields(tx, lockedFields.map((f) => f.id));
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(bookings)
        .where(and(eq(bookings.structureId, id), inArray(bookings.status, ["BOOKED", "CONFLICT_REPORTED"]), gt(bookings.endAt, new Date())));
      if (n > 0) throw new HttpError(409, { error: { code: "future_bookings", message: "La struttura ha prenotazioni future attive.", count: n } });

      const structureBookings = tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.structureId, id));
      const structureFields = tx.select({ id: fields.id }).from(fields).where(eq(fields.structureId, id));
      const structureDelegations = tx.select({ id: delegations.id }).from(delegations).where(eq(delegations.structureId, id));

      // le sostituzioni sono tra strutture diverse: un conflitto altrui che punta a una prenotazione di questa perde solo il riferimento
      await tx.update(conflicts).set({ replacementBookingId: null }).where(inArray(conflicts.replacementBookingId, structureBookings));
      await tx.delete(conflicts).where(inArray(conflicts.bookingId, structureBookings));
      await tx.delete(notificationsOutbox).where(or(inArray(notificationsOutbox.bookingId, structureBookings), eq(notificationsOutbox.structureId, id)));
      const removedBookings = await tx.delete(bookings).where(eq(bookings.structureId, id)).returning({ id: bookings.id });
      await tx.delete(searchOptions).where(eq(searchOptions.structureId, id));
      await tx.delete(availabilityChecks).where(eq(availabilityChecks.structureId, id));
      // la ricerca e' del giocatore e resta: perde solo il riferimento al campo
      await tx.update(searches).set({ effectiveFirstChoiceFieldId: null }).where(inArray(searches.effectiveFirstChoiceFieldId, structureFields));
      await tx.delete(slotStates).where(inArray(slotStates.fieldId, structureFields));
      await tx.delete(delegationSlots).where(or(inArray(delegationSlots.delegationId, structureDelegations), inArray(delegationSlots.fieldId, structureFields)));
      await tx.delete(externalEvents).where(eq(externalEvents.structureId, id));
      await tx.delete(delegations).where(eq(delegations.structureId, id));
      await tx.update(operations).set({ structureId: null }).where(eq(operations.structureId, id));
      // gli inviti pendenti stanno in idempotency_keys (vedi manager-invites)
      await tx.delete(idempotencyKeys).where(and(eq(idempotencyKeys.scope, "manager_invite"), sql`${idempotencyKeys.response}->>'structureId' = ${id}`));
      const removedFields = await tx.delete(fields).where(eq(fields.structureId, id)).returning({ id: fields.id });
      await tx.delete(structures).where(eq(structures.id, id)); // a cascata: structure_members, call_windows

      let managerDeleted = false;
      if (managerUserId) {
        const [m] = await tx.select({ role: users.role }).from(users).where(eq(users.id, managerUserId));
        // l'account si cancella solo se non serve a nessun'altra struttura (gestore o staff): altrimenti basta scollegarlo
        const [otherManaged] = await tx.select({ id: structures.id }).from(structures).where(eq(structures.managerUserId, managerUserId)).limit(1);
        const [otherMember] = await tx.select({ id: structureMembers.structureId }).from(structureMembers).where(eq(structureMembers.userId, managerUserId)).limit(1);
        if (m?.role === "gestore" && !otherManaged && !otherMember) {
          await tx.update(externalEvents).set({ createdByUserId: null }).where(eq(externalEvents.createdByUserId, managerUserId));
          await tx.update(delegations).set({ createdByUserId: null }).where(eq(delegations.createdByUserId, managerUserId));
          await tx.update(conflicts).set({ reportedByUserId: null }).where(eq(conflicts.reportedByUserId, managerUserId));
          await tx.update(operations).set({ userId: null }).where(eq(operations.userId, managerUserId));
          await tx.update(bookings).set({ userId: null }).where(eq(bookings.userId, managerUserId));
          await tx.delete(notificationsOutbox).where(eq(notificationsOutbox.userId, managerUserId));
          // eventuali ricerche fatte col profilo del gestore: le prenotazioni collegate restano senza ricerca
          const ownSearches = tx.select({ id: searches.id }).from(searches).where(eq(searches.userId, managerUserId));
          await tx.update(bookings).set({ searchId: null }).where(inArray(bookings.searchId, ownSearches));
          await tx.delete(searches).where(eq(searches.userId, managerUserId)); // search_options a cascata
          await tx.delete(conversations).where(eq(conversations.userId, managerUserId)); // chat_messages a cascata
          await tx.delete(users).where(eq(users.id, managerUserId)); // a cascata: metodi di accesso, sessioni, canali, push, preferenze
          managerDeleted = true;
        }
      }
      return { fields: removedFields.length, bookings: removedBookings.length, managerDeleted };
    });
    await audit(req, "structure.deleted", id, "structure", id, { before: structureJson(before), managerUserId, counts });
    res.status(204).end();
  });

  r.put("/structures/:id/service-state", async (req, res) => {
    const id = idParam(req);
    const b = parse(ServiceStateSchema.pick({ serviceState: true }), req.body);
    const before = await loadStructure(id);
    const u = await updateStructure(
      req,
      id,
      { serviceState: b.serviceState, serviceStateChangedAt: new Date(), ...(b.serviceState === "trial" && !before.trialStartedAt ? { trialStartedAt: new Date() } : {}) },
      undefined,
      "structure.service_state",
    );
    res.json({ structure: structureJson(u) });
  });

  /* ───────── Gestore assegnato ───────── */

  r.put("/structures/:id/manager", async (req, res) => {
    const id = idParam(req);
    const b = parse(AdminManagerSchema, req.body);
    const before = await loadStructure(id);
    if (b.userId) {
      const [u] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, b.userId));
      if (!u || u.role !== "gestore") throw adminError(422, "not_a_gestore", "L'utente deve avere il ruolo gestore.");
    }
    await db.transaction(async (tx) => {
      await tx.update(structures).set({ managerUserId: b.userId, updatedAt: new Date(), version: before.version + 1 }).where(eq(structures.id, id));
      // rimuovere il gestore non elimina calendario, deleghe o prenotazioni (docs/06 §10)
      if (before.managerUserId && before.managerUserId !== b.userId) {
        await tx.delete(structureMembers).where(and(eq(structureMembers.structureId, id), eq(structureMembers.userId, before.managerUserId)));
      }
      if (b.userId) {
        await tx.insert(structureMembers).values({ structureId: id, userId: b.userId }).onConflictDoNothing();
        // con un gestore assegnato gli inviti pendenti della struttura non servono piu'
        await tx.delete(idempotencyKeys).where(and(eq(idempotencyKeys.scope, "manager_invite"), sql`${idempotencyKeys.response}->>'structureId' = ${id}`));
      }
    });
    await audit(req, "structure.manager", id, "structure", id, { changes: { managerUserId: [before.managerUserId, b.userId] } });
    res.json({ structure: structureJson(await loadStructure(id)) });
  });

  r.post("/structures/:id/manager-invites", async (req, res) => {
    const id = idParam(req);
    const b = parse(AdminManagerInviteSchema, req.body);
    const s = await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    // l'invito vale solo per una struttura senza gestore (la registrazione non sostituisce un gestore esistente)
    if (s.managerUserId) throw adminError(409, "structure_has_manager", "La struttura ha già un gestore: rimuovilo prima di invitarne un altro.");
    const token = randomBytes(32).toString("base64url");
    await db.insert(idempotencyKeys).values({
      key: `manager_invite:${sha256(token)}`,
      scope: "manager_invite",
      response: { structureId: id, email: b.email },
      expiresAt: new Date(Date.now() + 14 * 86400_000),
    });
    const link = `${env.WEB_BASE_URL.replace(/\/$/, "")}/gestore/registrazione?invite=${token}`;
    const subject = `${brand.serviceName} - Invito gestore`;
    await sendEmail({ to: b.email, subject, html: `<p>Completa la registrazione come gestore:</p><p><a href="${link}">${link}</a></p>` });
    await audit(req, "structure.manager_invited", id, "structure", id, { email: b.email });
    res.status(201).json({ ok: true, inviteUrl: link });
  });

  /* ───────── Campi ───────── */

  r.get("/structures/:id/fields", async (req, res) => {
    const fs = await db.select().from(fields).where(eq(fields.structureId, idParam(req))).orderBy(asc(fields.name));
    res.json({ fields: fs.map(fieldJson) });
  });

  r.post("/structures/:id/fields", async (req, res) => {
    const id = idParam(req);
    await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const b = parse(FieldInputSchema, req.body);
    try {
      const [f] = await db.insert(fields).values({ ...b, structureId: id }).returning();
      await audit(req, "field.created", id, "field", f!.id, { after: fieldJson(f!) });
      res.status(201).json({ field: fieldJson(f!) });
    } catch (e) {
      if (isUniqueViolation(e)) throw adminError(409, "field_name_taken", "Esiste già un campo con questo nome.");
      throw e;
    }
  });

  async function changeField(req: Request, fieldId: string, patch: Partial<typeof fields.$inferInsert>, type: string) {
    const [before] = await db.select().from(fields).where(eq(fields.id, fieldId));
    if (!before) throw adminError(404, "not_found");
    const changes = diff(before as unknown as Record<string, unknown>, patch as Record<string, unknown>);
    // il structureId di un campo non e' modificabile
    delete (patch as Record<string, unknown>).structureId;
    let after;
    try {
      [after] = await db.update(fields).set({ ...patch, updatedAt: new Date() }).where(eq(fields.id, fieldId)).returning();
    } catch (e) {
      if (isUniqueViolation(e)) throw adminError(409, "field_name_taken");
      throw e;
    }
    await audit(req, type, before.structureId, "field", fieldId, { changes });
    return after!;
  }
  r.patch("/fields/:fieldId", async (req, res) => {
    const f = await changeField(req, idParam(req, "fieldId"), parse(FieldPatchSchema, req.body), "field.updated");
    res.json({ field: fieldJson(f) });
  });
  r.post("/fields/:fieldId/deactivate", async (req, res) => {
    const f = await changeField(req, idParam(req, "fieldId"), { status: "disabled" }, "field.deactivated");
    res.json({ field: fieldJson(f) });
  });

  /* ───────── Contatti e reperibilita' ───────── */

  r.get("/structures/:id/contacts", async (req, res) => {
    const id = idParam(req);
    const s = await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const managers = await managerUserIds(id);
    const us = managers.length ? await db.select().from(users).where(inArray(users.id, managers)) : [];
    const links = managers.length ? await db.select().from(channelLinks).where(and(inArray(channelLinks.userId, managers), eq(channelLinks.status, "active"))) : [];
    const manager = us.find((u) => u.id === s.managerUserId) ?? us[0];
    const resolved = await resolvePreferredChannel({ structureId: id });
    const channel = (provider: "whatsapp" | "telegram" | "email") => {
      const l = links.find((x) => x.provider === provider);
      const verified = provider === "email" ? Boolean(l && manager?.emailVerifiedAt) : Boolean(l);
      return {
        provider,
        linked: Boolean(l),
        verified,
        isPreferred: Boolean(l?.isPrimary),
        address: provider === "email" ? (manager ? `${manager.email.slice(0, 2)}•••@${manager.email.split("@")[1] ?? ""}` : null) : l?.chatId ? `••• ${l.chatId.slice(-4)}` : null,
      };
    };
    res.json({
      managerUserId: manager?.id ?? null,
      channels: [channel("whatsapp"), channel("telegram"), channel("email")],
      phone: { verified: Boolean(manager?.phoneVerifiedAt), number: maskPhone(manager?.phoneE164 ?? s.contactPhoneE164), role: "fallback" },
      preferred: resolved.channel,
      callWindows: await readCallWindows(id),
    });
  });

  r.put("/structures/:id/contacts/preferred", async (req, res) => {
    const id = idParam(req);
    const b = parse(AdminPreferredSchema, req.body);
    const s = await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const managerId = s.managerUserId ?? (await managerUserIds(id))[0];
    if (!managerId) throw adminError(409, "no_manager", "Nessun gestore assegnato.");
    const [mu] = await db.select().from(users).where(eq(users.id, managerId));
    const linked = await findActiveLink(managerId, b.channel);
    const verified = b.channel === "email" ? Boolean(linked && mu?.emailVerifiedAt) : Boolean(linked);
    if (!verified) throw adminError(409, "channel_not_verified", "Il canale deve essere collegato e verificato dal gestore.");
    await setPrimaryLink(managerId, b.channel);
    const u = await updateStructure(req, id, { preferredChannel: b.channel }, undefined, "structure.preferred_channel");
    res.json({ structure: structureJson(u) });
  });

  /** Avvia il collegamento: la verifica la completa il gestore, l'admin non verifica per conto suo (docs/06 §6.3). */
  r.post("/structures/:id/contacts/:channel/link", async (req, res) => {
    const id = idParam(req);
    const channel = String(req.params.channel);
    const s = await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const managerId = s.managerUserId;
    if (!managerId) throw adminError(409, "no_manager", "Nessun gestore assegnato.");
    try {
      if (channel === "telegram") res.status(201).json({ channel, ...(await createTelegramLinkRequest(managerId)) });
      else if (channel === "whatsapp") {
        const out = await createWhatsAppLinkRequest(managerId);
        res.status(201).json({ channel, code: out.code, linkUrl: out.linkUrl, expiresAt: out.expiresAt.toISOString() });
      } else if (channel === "email") {
        const [mu] = await db.select().from(users).where(eq(users.id, managerId));
        if (!mu?.emailVerifiedAt) throw adminError(409, "email_not_verified", "L'email del gestore non è verificata.");
        if (!(await findActiveLink(managerId, "email"))) await insertActiveLink(db, { userId: managerId, provider: "email", externalUserId: mu.email });
        res.status(201).json({ channel, linked: true });
      } else throw adminError(404, "unknown_channel");
    } catch (e) {
      if (e instanceof LinkError) throw adminError(409, e.reason);
      throw e;
    }
    await audit(req, "structure.contact_link_started", id, "structure", id, { channel });
  });

  r.put("/structures/:id/call-windows", async (req, res) => {
    const id = idParam(req);
    await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const b = parse(CallWindowsSchema, req.body);
    const before = await readCallWindows(id);
    const after = await writeCallWindows(id, b, true);
    await audit(req, "structure.call_windows", id, "structure", id, { before: { windows: before.windows.length, exceptions: before.exceptions.length }, after: { windows: after.windows.length, exceptions: after.exceptions.length } });
    res.json(after);
  });

  /* ───────── Disponibilita' (sola lettura) ───────── */

  async function availability(req: Request, structureId: string, fieldIds: string[]) {
    const s = await loadStructure(structureId);
    const date = q(req, "date") ?? new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw adminError(400, "invalid_date");
    const { year, month, day } = parseYMD(date);
    const from = localToUtc(year, month, day, 0, 0, s.timezone);
    const next = addDays({ year, month, day }, 1);
    const to = localToUtc(next.year, next.month, next.day, 0, 0, s.timezone);
    const out = [];
    for (const fieldId of fieldIds) {
      const [f] = await db.select().from(fields).where(eq(fields.id, fieldId));
      if (!f) continue;
      const cal = await getCalendar(structureId, fieldId, from, to);
      const rows = await db.select().from(slotStates).where(and(eq(slotStates.fieldId, fieldId), sql`${slotStates.startAt} < ${to}`, sql`${slotStates.endAt} > ${from}`));
      out.push({
        fieldId,
        fieldName: f.name,
        footballType: f.footballType,
        slots: cal.slots.map((sl) => {
          const row = rows.find((x) => x.startAt.getTime() === sl.startAt.getTime());
          return {
            startAt: sl.startAt.toISOString(),
            endAt: sl.endAt.toISOString(),
            state: sl.state,
            checking: sl.checking,
            symbol: sl.symbol,
            source: row?.source ?? (sl.bookingId ? "booking" : sl.externalEventIds.length ? "external_event" : null),
            declaredAt: row?.declaredAt?.toISOString() ?? null,
            version: row?.version ?? null,
            bookingCode: sl.bookingCode ?? null,
          };
        }),
      });
    }
    const latest = await db
      .select({ s: slotStates, fieldName: fields.name })
      .from(slotStates)
      .innerJoin(fields, eq(fields.id, slotStates.fieldId))
      .where(inArray(slotStates.fieldId, fieldIds.length ? fieldIds : ["00000000-0000-0000-0000-000000000000"]))
      .orderBy(desc(slotStates.updatedAt))
      .limit(20);
    return {
      date,
      timezone: s.timezone,
      fields: out,
      latestObservations: latest.map((x) => ({ fieldName: x.fieldName, state: x.s.state, source: x.s.source, startAt: x.s.startAt.toISOString(), endAt: x.s.endAt.toISOString(), at: (x.s.declaredAt ?? x.s.updatedAt).toISOString() })),
    };
  }
  r.get("/structures/:id/availability", async (req, res) => {
    const id = idParam(req);
    const fs = await db.select({ id: fields.id }).from(fields).where(eq(fields.structureId, id)).orderBy(asc(fields.name));
    res.json(await availability(req, id, fs.map((f) => f.id)));
  });
  r.get("/fields/:fieldId/availability", async (req, res) => {
    const fieldId = idParam(req, "fieldId");
    const [f] = await db.select({ s: fields.structureId }).from(fields).where(eq(fields.id, fieldId));
    if (!f) throw adminError(404, "not_found");
    res.json(await availability(req, f.s, [fieldId]));
  });

  /* ───────── Storico ───────── */

  r.get("/structures/:id/audit", async (req, res) => {
    const id = idParam(req);
    const page = Math.max(1, Number(q(req, "page") ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(q(req, "pageSize") ?? 25)));
    const where = or(and(eq(eventsAudit.entityType, "structure"), eq(eventsAudit.entityId, id)), sql`${eventsAudit.payload}->>'structureId' = ${id}`);
    const rows = await db.select().from(eventsAudit).where(where).orderBy(desc(eventsAudit.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
    const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(eventsAudit).where(where);
    res.json({
      page,
      pageSize,
      total: n,
      items: rows.map((a) => {
        const p = (a.payload ?? {}) as Record<string, unknown>;
        return { id: a.id, type: a.type, at: a.createdAt.toISOString(), operator: (p.operator as string | null) ?? null, entityType: a.entityType, entityId: a.entityId, changes: p.changes ?? null, before: p.before ?? null, after: p.after ?? null };
      }),
    });
  });

  void ilike;
  return r;
}
