/** /admin/api/structures, fields, contacts, availability (docs/06 §12). Nessun endpoint scrive slot_states. */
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
  adminAddressSent,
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
import { completeAccountDeletion, deleteUserAccount, type DeletedAccount } from "../../domain/account";
import { createField, patchField } from "../../domain/field-write";
import { lockFields, runTx } from "../../domain/tx";
import { gestoreTrialEnd, startStructureTrialIfSetup, structureTrialView } from "../../domain/plans";
import { cancelStripeSubscriptions, liveSubscriptionIds } from "../../billing/cancel";
import { adminStructureBilling } from "../../billing/view";
import { deleteFieldPhoto, putFieldPhoto } from "../../http/field-photo";
import { photoUrlOf, removePhotos } from "../../storage/field-photos";
import { getCalendar, localToUtc, parseYMD, addDays } from "../../domain";
import { activationChecklist, activationChecklists, loadStructure, managerUserIds, readCallWindows, writeCallWindows } from "../../http/structures";
import { HttpError, parse } from "../../http/util";
import { FIELD_NAME_UQ, isUniqueViolationOn } from "../../db/errors";
import type { AppOptions } from "../../http/options";
import { limiter } from "../../http/ratelimit";
import { adminError } from "./auth";

const {
  structures,
  fields,
  users,
  channelLinks,
  structureMembers,
  slotStates,
  idempotencyKeys,
  bookings,
  conflicts,
  notices,
  changeRequests,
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
    playerCalendarVisible: s.playerCalendarVisible,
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
  photoUrl: photoUrlOf(f),
  preferred: f.preferred,
});

const isUniqueViolation = (e: unknown) => ((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === "23505";

type Update = Partial<typeof structures.$inferInsert>;

function toColumns(b: ReturnType<typeof AdminStructurePatchSchema.parse>): Update {
  const { operationalAuthorization, version: _v, fields: _f, contactPhoneE164, ...rest } = b as typeof b & { fields?: unknown };
  void _v;
  void _f;
  const out: Update = { ...rest };
  if (contactPhoneE164 !== undefined) out.contactPhoneE164 = contactPhoneE164;
  // L'indirizzo scelto dall'admin dall'autocompletamento porta con se' coordinate verificate.
  if (adminAddressSent(b)) out.coordinatesVerified = true;
  // indirizzo svuotato (tutti e cinque i campi nulli): via le coordinate e il loro bollino di verifica
  else if ([b.street, b.streetNumber, b.postalCode, b.city, b.province].every((v) => v === null)) Object.assign(out, { lat: null, lng: null, coordinatesVerified: false });
  if (operationalAuthorization !== undefined) out.operationalAuthorizationAt = operationalAuthorization ? new Date() : null;
  return out;
}

/** Aggiornamento con concorrenza ottimistica: `version` obsoleta => 409. */
async function updateStructure(id: string, patch: Update, version?: number) {
  const before = await loadStructure(id);
  if (version !== undefined && version !== before.version) throw adminError(409, "version_conflict", "La struttura è stata modificata da qualcun altro.");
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
  return updated;
}

export function adminStructuresRouter(opts: AppOptions): Router {
  const r = Router();
  const photoLimit = limiter(opts.rateLimit, 10 * 60_000, 30);

  /* ───────── Elenco e statistiche ───────── */

  r.get("/structures", async (req, res) => {
    const search = q(req, "q");
    const status = q(req, "status");
    const footballType = q(req, "footballType") ? Number(q(req, "footballType")) : undefined;
    const incomplete = q(req, "incomplete") === "1" || q(req, "incomplete") === "true";
    const sort = q(req, "sort") ?? "name";
    const page = Math.max(1, Number(q(req, "page") ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(q(req, "pageSize") ?? 25)));

    // Ordine fisso (nome, poi id, come l'elenco per nome): il primo motivo di «Da completare» e gli ex aequo
    // dell'elenco non cambiano da una richiesta all'altra.
    const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
      a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const all = (await db.select().from(structures)).sort(byName);
    const fs = await db.select().from(fields);
    const byStructure = new Map<string, (typeof fs)[number][]>();
    for (const f of fs) byStructure.set(f.structureId, [...(byStructure.get(f.structureId) ?? []), f]);

    const counts = { draft: 0, active: 0, suspended: 0, archived: 0 } as Record<string, number>;
    for (const s of all) counts[s.status] = (counts[s.status] ?? 0) + 1;
    const types = [...new Set(fs.map((f) => f.footballType))].sort((a, b) => a - b);

    // "Da completare": bozze (e sospese) con requisiti mancanti; il primo motivo alimenta la riga della statistica.
    const checklists = await activationChecklists(all.filter((x) => x.status === "draft" || x.status === "suspended" || incomplete));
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
        if (initialFields?.length) {
          // un solo preferito per formato: se il wizard ne segna piu' di uno vale il primo
          const seen = new Set<number>();
          await tx.insert(fields).values(
            initialFields.map((f) => {
              const preferred = Boolean(f.preferred) && !seen.has(f.footballType);
              if (preferred) seen.add(f.footballType);
              return { ...f, preferred, structureId: s!.id };
            }),
          );
        }
        return s!;
      });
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
    const trialEnd = structureTrialView({ id, serviceState: s.serviceState, serviceStateChangedAt: s.serviceStateChangedAt, trialStartedAt: s.trialStartedAt, trialEndsAt: s.trialEndsAt }).trialEndsAt;
    res.json({
      structure: structureJson(s),
      billing: await adminStructureBilling(id, s.managerUserId, trialEnd ? new Date(trialEnd) : null),
      fields: fs.map(fieldJson),
      manager: manager ? { id: manager.id, name: manager.name, email: manager.email, phoneVerified: Boolean(manager.phoneVerified) } : null,
      callWindows: await readCallWindows(id, true),
      checklist: await activationChecklist(id),
    });
  });

  r.patch("/structures/:id", async (req, res) => {
    const id = idParam(req);
    const b = parse(AdminStructurePatchSchema, req.body);
    const u = await updateStructure(id, toColumns(b), b.version);
    res.json({ structure: structureJson(u), checklist: await activationChecklist(id) });
  });

  r.put("/structures/:id/cancellation-window", async (req, res) => {
    const id = idParam(req);
    const b = parse(AdminCancellationWindowSchema, req.body);
    const u = await updateStructure(id, { cancellationFreeWindowMinutes: b.hours * 60 }, b.version);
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
    let u = await updateStructure(id, { status: to });
    // la prova del gestore parte con l'attivazione se c'e' gia' un gestore (D61)
    if (to === "active" && (await startStructureTrialIfSetup(db, id))) u = await loadStructure(id);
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
    // abbonamenti Stripe da chiudere a cancellazione riuscita: le righe spariscono a cascata, gli id si leggono prima
    const structureSubs = await liveSubscriptionIds({ structureId: id });
    const managerSubs = managerUserId ? await liveSubscriptionIds({ userId: managerUserId }) : [];
    let photoKeys: string[] = [];
    // runTx: deadlock retry; every field of the structure is locked (a request's target field is always in the same structure)
    const deletedManager = await runTx(async (c) => {
      const { tx } = c;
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
      await tx.delete(changeRequests).where(eq(changeRequests.structureId, id)); // prima di prenotazioni ed eventi (blocchi) che referenzia
      await tx.delete(notices).where(eq(notices.structureId, id));
      await tx.delete(bookings).where(eq(bookings.structureId, id));
      await tx.delete(searchOptions).where(eq(searchOptions.structureId, id));
      const deletedChecks = await tx
        .delete(availabilityChecks)
        .where(eq(availabilityChecks.structureId, id))
        .returning({ id: availabilityChecks.id, status: availabilityChecks.status });
      for (const ch of deletedChecks) if (ch.status === "CHECKING") c.events.push({ type: "check.updated", structureId: id, checkId: ch.id });
      // la ricerca e' del giocatore e resta: perde solo il riferimento alla struttura
      await tx.update(searches).set({ effectiveFirstChoiceStructureId: null }).where(eq(searches.effectiveFirstChoiceStructureId, id));
      await tx.delete(slotStates).where(inArray(slotStates.fieldId, structureFields));
      await tx.delete(delegationSlots).where(or(inArray(delegationSlots.delegationId, structureDelegations), inArray(delegationSlots.fieldId, structureFields)));
      await tx.delete(externalEvents).where(eq(externalEvents.structureId, id));
      await tx.delete(delegations).where(eq(delegations.structureId, id));
      await tx.update(operations).set({ structureId: null }).where(eq(operations.structureId, id));
      // gli inviti pendenti stanno in idempotency_keys (vedi manager-invites)
      await tx.delete(idempotencyKeys).where(and(eq(idempotencyKeys.scope, "manager_invite"), sql`${idempotencyKeys.response}->>'structureId' = ${id}`));
      // le foto si tolgono dal disco solo dopo il commit
      photoKeys = (await tx.select({ k: fields.photoKey }).from(fields).where(eq(fields.structureId, id))).flatMap((x) => (x.k ? [x.k] : []));
      await tx.delete(fields).where(eq(fields.structureId, id));
      await tx.delete(structures).where(eq(structures.id, id)); // a cascata: structure_members, call_windows

      let deletedManager: DeletedAccount | null = null;
      if (managerUserId) {
        const [m] = await tx.select({ role: users.role }).from(users).where(eq(users.id, managerUserId));
        // l'account si cancella solo se non serve a nessun'altra struttura (gestore o staff): altrimenti basta scollegarlo
        const [otherManaged] = await tx.select({ id: structures.id }).from(structures).where(eq(structures.managerUserId, managerUserId)).limit(1);
        const [otherMember] = await tx.select({ id: structureMembers.structureId }).from(structureMembers).where(eq(structureMembers.userId, managerUserId)).limit(1);
        if (m?.role === "gestore" && !otherManaged && !otherMember) {
          deletedManager = await deleteUserAccount(tx, managerUserId); // stesso helper dell'eliminazione account
        }
      }
      return deletedManager;
    });
    await removePhotos(photoKeys);
    // solo le chat OpenAI: l'email «Account eliminato» e il suo testo valgono per l'eliminazione chiesta dall'utente
    await cancelStripeSubscriptions(deletedManager ? [...new Set([...structureSubs, ...managerSubs])] : structureSubs);
    if (deletedManager) await completeAccountDeletion({ ...deletedManager, email: null });
    res.status(204).end();
  });

  r.put("/structures/:id/service-state", async (req, res) => {
    const id = idParam(req);
    const b = parse(ServiceStateSchema.pick({ serviceState: true }), req.body);
    const before = await loadStructure(id);
    const now = new Date();
    // la prova (ri)parte quando si entra in `trial` da un altro stato: durata fissata ora, altrimenti scadrebbe di nuovo al giro successivo
    const restart = b.serviceState === "trial" && (before.serviceState !== "trial" || !before.trialStartedAt);
    const u = await updateStructure(id, { serviceState: b.serviceState, serviceStateChangedAt: now, ...(restart ? { trialStartedAt: now, trialEndsAt: gestoreTrialEnd(now) } : {}) });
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
        await startStructureTrialIfSetup(tx, id); // struttura gia' attiva: con il gestore parte la prova (D61)
      }
    });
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
      const f = await createField({ ...b, structureId: id });
      res.status(201).json({ field: fieldJson(f) });
    } catch (e) {
      if (isUniqueViolationOn(e, FIELD_NAME_UQ)) throw adminError(409, "field_name_taken", "Esiste già un campo con questo nome.");
      throw e;
    }
  });

  async function changeField(fieldId: string, patch: Partial<typeof fields.$inferInsert>) {
    // il structureId di un campo non e' modificabile
    delete (patch as Record<string, unknown>).structureId;
    let after;
    try {
      after = await patchField(fieldId, patch);
    } catch (e) {
      if (isUniqueViolationOn(e, FIELD_NAME_UQ)) throw adminError(409, "field_name_taken");
      throw e;
    }
    if (!after) throw adminError(404, "not_found");
    return after;
  }
  r.patch("/fields/:fieldId", async (req, res) => {
    const f = await changeField(idParam(req, "fieldId"), parse(FieldPatchSchema, req.body));
    res.json({ field: fieldJson(f) });
  });
  /** Foto del campo (multipart, campo `photo`); il campo deve appartenere alla struttura dell'URL. */
  const photoField = async (req: Request) => {
    const structureId = idParam(req);
    const fieldId = idParam(req, "fieldId");
    const [f] = await db.select({ s: fields.structureId }).from(fields).where(eq(fields.id, fieldId));
    if (!f || f.s !== structureId) throw adminError(404, "not_found");
    return fieldId;
  };
  r.put("/structures/:id/fields/:fieldId/photo", photoLimit, async (req, res) => {
    const fieldId = await photoField(req);
    res.json({ field: fieldJson(await putFieldPhoto(req, fieldId, (status, code) => adminError(status, code))) });
  });
  r.delete("/structures/:id/fields/:fieldId/photo", async (req, res) => {
    const fieldId = await photoField(req);
    res.json({ field: fieldJson(await deleteFieldPhoto(fieldId, (status, code) => adminError(status, code))) });
  });
  r.post("/fields/:fieldId/deactivate", async (req, res) => {
    const f = await changeField(idParam(req, "fieldId"), { status: "disabled" });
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
    const u = await updateStructure(id, { preferredChannel: b.channel });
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
  });

  r.put("/structures/:id/call-windows", async (req, res) => {
    const id = idParam(req);
    await loadStructure(id).catch(() => {
      throw adminError(404, "not_found");
    });
    const b = parse(CallWindowsSchema, req.body);
    const after = await writeCallWindows(id, b, true);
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
          // la riga che copre la cella (le righe aperte sono intervalli di qualunque lunghezza), preferibilmente una aperta
          const covering = rows.filter((x) => x.startAt <= sl.startAt && x.endAt >= sl.endAt);
          const row = covering.find((x) => x.state === "VERIFIED_FREE" || x.state === "DELEGATED_FREE") ?? covering[0];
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
            ...(sl.moveHold ? { moveHold: sl.moveHold } : {}),
            ...(sl.movePending ? { movePending: sl.movePending } : {}),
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

  void ilike;
  return r;
}
