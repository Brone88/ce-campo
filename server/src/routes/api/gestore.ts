/** /api/gestore/* — docs/03 §10. Il gestore agisce solo sulle proprie strutture (403 sulle altre). */
import { createHash } from "node:crypto";
import { hash } from "@node-rs/argon2";
import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { Router, type Request } from "express";
import {
  AlertAckQuerySchema,
  BookingNoteSchema,
  BookingsSeenSchema,
  ClosurePreviewSchema,
  ClosureReopenSchema,
  ClosureSchema,
  NoticeCreateSchema,
  CallWindowsSchema,
  CheckAnswerSchema,
  ConflictReportSchema,
  DelegationSpecSchema,
  ExternalEventPatchSchema,
  ExternalEventSchema,
  ExternalEventsBatchSchema,
  FieldInputSchema,
  FieldPatchSchema,
  GestoreChannelsUpdateSchema,
  GestoreRegisterSchema,
  PhoneOtpRequestSchema,
  PhoneOtpVerifySchema,
  StructureUpdateSchema,
  GestoreMoveRequestSchema,
  RecurringEventsSpecSchema,
  type GestoreCheck,
} from "@cecampo/shared";
import { db, schema } from "../../db/client";
import { bus } from "../../domain/ports";
import { markAlertAcked } from "../../channels/push-ack";
import { bookingNoticeFor } from "../../channels/booking-notice";
import { findOwnerOfExternal, insertActiveLink } from "../../channels/linking/links";
import { requestPhoneOtp, verifyPhoneOtp } from "../../channels/verify/otp";
import { afterPhoneVerified, assertPhoneChangeAllowed } from "./auth";
import { domainConfig } from "../../domain/config";
import {
  activeNotesOf,
  activeStructureNotices,
  addStructureNotice,
  removeStructureNotice,
  addBookingNote,
  addDays,
  closeStructure,
  eventFlags,
  openSlots,
  domainCommands,
  getCalendar,
  localToUtc,
  pendingMoveRequestOf,
  previewClosure,
  previewOpenSlots,
  previewRecurringEvents,
  createRecurringEvents,
  recordExternalEvent,
  recordExternalEvents,
  removeBookingNote,
  requestMove,
  updateExternalEvent,
  removeExternalEvent,
  reopenClosure,
  revokeDelegation,
  utcToLocal,
  type Actor,
  type DelegationSpec,
  type DelegationPreview,
  type OpenPreview,
} from "../../domain";
import { createField, patchField } from "../../domain/field-write";
import { freeIsFull, resolveFreeInterval } from "../../domain/checkAlternative";
import { cleanEventNote } from "../../domain/external";
import { pendingPlayerMoveRequestsFor } from "../../domain/change-requests";
import { photoUrlOf } from "../../storage/field-photos";
import { liveCandidates, wantedCandidates } from "../../domain/slots";
import { requireRole } from "../../http/auth";
import { buildChannels, buildMe, setPrimaryChannel } from "../../http/me";
import type { AppOptions } from "../../http/options";
import { limiter } from "../../http/ratelimit";
import { FIELD_NAME_UQ, isUniqueViolationOn } from "../../db/errors";
import { createSession, structureIdsOf } from "../../http/session";
import { activateReadyDrafts, loadStructure, readCallWindows, writeCallWindows } from "../../http/structures";
import { deleteFieldPhoto, putFieldPhoto } from "../../http/field-photo";
import { httpError, parse, requireUserId, uuidParam } from "../../http/util";
import { assertNotInMaintenance } from "../../http/maintenance";
import { TERMS_VERSION } from "./auth";
import { cancellationOf, closureCancelledIds } from "./player";
import { moveFailure } from "./changes";
import { startStructureTrialIfSetup, structureServiceView } from "../../domain/plans";

const { users, authMethods, structures, structureMembers, fields, availabilityChecks, availabilityCheckFields, externalEvents, delegations, delegationSlots, bookings, conflicts, notices, eventsAudit, idempotencyKeys } = schema;

const actorOf = (req: Request): Actor => ({ userId: requireUserId(req), role: "gestore", channel: "pwa" });
const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

/** Struttura di default o esplicita; 403 se non gestita dall'utente. */
export function ownedStructure(req: Request, explicit?: string | null): string {
  const ids = req.user?.structureIds ?? [];
  if (explicit) {
    if (!ids.includes(explicit)) throw httpError(403, "forbidden");
    return explicit;
  }
  if (!ids[0]) throw httpError(404, "no_structure");
  return ids[0];
}
const assertOwned = (req: Request, structureId: string) => ownedStructure(req, structureId);

/** Invito gestore ancora valido (non scaduto, non consumato): `{ structureId, email }` oppure null. */
async function findManagerInvite(token: string): Promise<{ structureId: string; email: string } | null> {
  const [row] = await db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.key, `manager_invite:${sha256(token)}`), eq(idempotencyKeys.scope, "manager_invite"), gt(idempotencyKeys.expiresAt, new Date())));
  const data = row?.response as { structureId?: string; email?: string } | null | undefined;
  return data?.structureId && data.email ? { structureId: data.structureId, email: data.email } : null;
}

const queryStr = (req: Request, k: string): string | undefined => (typeof req.query[k] === "string" && req.query[k] ? (req.query[k] as string) : undefined);

/** `YYYY-MM-DD` (giorno locale) oppure istante ISO. `endOfDay`: il solo giorno vale fino a fine giornata. */
function parseWhen(v: string, tz: string, endOfDay: boolean): Date | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split("-").map(Number) as [number, number, number];
    const day = endOfDay ? addDays({ year: y, month: m, day: d }, 1) : { year: y, month: m, day: d };
    return localToUtc(day.year, day.month, day.day, 0, 0, tz);
  }
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : t;
}

async function fieldStructure(fieldId: string): Promise<string> {
  const [f] = await db.select({ s: fields.structureId }).from(fields).where(eq(fields.id, fieldId));
  if (!f) throw httpError(404, "not_found");
  return f.s;
}

const FREE_API_CODE = { unclear: "free_invalid", past: "free_past", half_hour: "free_not_half_hour", overlaps_busy: "free_overlaps_busy", covers_slot: "free_covers_slot" } as const;

function domainResult(res: import("express").Response, r: { status: string; reason?: string }, extra: Record<string, unknown> = {}) {
  if (r.status === "applied" || r.status === "duplicate") return res.status(200).json({ ...extra, status: r.status });
  if (r.status === "stale") return res.status(409).json({ error: "stale", ...extra });
  const reason = r.reason ?? "rejected";
  const code = reason === "forbidden" ? 403 : reason === "not_found" || reason === "field_not_found" ? 404 : reason === "booking_not_active" || reason === "held_by_move_request" || reason === "preview_changed" || reason === "preview_required" || reason === "slot_booked" || reason === "not_supported" || reason === "key_reused" ? 409 : 422;
  return res.status(code).json({ error: reason });
}

export function gestoreRouter(opts: AppOptions): Router {
  const r = Router();
  const strict = limiter(opts.rateLimit, 10 * 60_000, 30);
  const photoLimit = limiter(opts.rateLimit, 10 * 60_000, 30);

  /* ───────── Registrazione (UC27) ───────── */

  /** Dati dell'invito per precompilare la registrazione (anonimo). */
  r.get("/invites/:token", strict, async (req, res) => {
    const token = String(req.params.token);
    if (token.length < 20 || token.length > 200) throw httpError(404, "invalid_invite");
    const data = await findManagerInvite(token);
    const [st] = data ? await db.select({ name: structures.name, managerUserId: structures.managerUserId, street: structures.street, streetNumber: structures.streetNumber, postalCode: structures.postalCode, city: structures.city, province: structures.province, lat: structures.lat, lng: structures.lng }).from(structures).where(eq(structures.id, data.structureId)) : [];
    if (!data || !st || st.managerUserId) throw httpError(404, "invalid_invite");
    res.json({ email: data.email, structureName: st.name, street: st.street, streetNumber: st.streetNumber, postalCode: st.postalCode, city: st.city, province: st.province, lat: st.lat, lng: st.lng });
  });

  r.post("/register", strict, async (req, res) => {
    assertNotInMaintenance("gestore");
    const b = parse(GestoreRegisterSchema, req.body);
    const [dup] = await db.select({ id: users.id }).from(users).where(eq(users.email, b.email));
    if (dup) throw httpError(409, "email_in_use");

    let invite: { structureId: string } | null = null;
    if (b.inviteToken) {
      const data = await findManagerInvite(b.inviteToken);
      if (!data || data.email !== b.email) throw httpError(400, "invalid_invite");
      invite = { structureId: data.structureId };
    } else if (!b.structure) {
      throw httpError(400, "structure_required");
    }

    const passwordHash = await hash(b.password);
    const now = new Date();
    try {
      const userId = await db.transaction(async (tx) => {
        const [u] = await tx
          .insert(users)
          .values({ role: "gestore", name: b.name ?? "", email: b.email, termsAcceptedAt: now, termsVersion: TERMS_VERSION, ...(invite ? { emailVerifiedAt: now } : {}) })
          .returning({ id: users.id });
        await tx.insert(authMethods).values({ userId: u!.id, type: "password", passwordHash });
        if (invite) {
          // Solo una struttura ancora senza gestore: un invito non sostituisce un gestore gia' assegnato.
          const [linked] = await tx
            .update(structures)
            .set({ ...(b.address ? { street: b.address.street, streetNumber: b.address.streetNumber ?? null, postalCode: b.address.postalCode, city: b.address.city, province: b.address.province ?? null, lat: b.address.lat, lng: b.address.lng, coordinatesVerified: sql`case when ${structures.lat} is not distinct from ${b.address.lat} and ${structures.lng} is not distinct from ${b.address.lng} then ${structures.coordinatesVerified} else false end` } : {}), managerUserId: u!.id, preferredChannel: null, contactName: b.name || null, updatedAt: now, version: sql`${structures.version} + 1` })
            .where(and(eq(structures.id, invite.structureId), isNull(structures.managerUserId)))
            .returning({ id: structures.id });
          if (!linked) throw httpError(409, "structure_has_manager");
          await tx.insert(structureMembers).values({ structureId: invite.structureId, userId: u!.id }).onConflictDoNothing();
          await startStructureTrialIfSetup(tx, invite.structureId); // struttura gia' attiva: con il gestore registrato parte la prova (D61)
          // L'email dell'invito e' gia' verificata: canale collegato, ma non primario (il primario resta il telefono).
          // Se un vecchio link attivo con questa email e' rimasto a un altro utente (email cambiata), non lo si duplica.
          const owner = await findOwnerOfExternal("email", b.email, tx);
          if (!owner || owner === u!.id) await insertActiveLink(tx, { userId: u!.id, provider: "email", externalUserId: b.email, primary: false });
          // L'invito usato chiude anche gli altri inviti pendenti della stessa struttura.
          await tx.delete(idempotencyKeys).where(and(eq(idempotencyKeys.scope, "manager_invite"), sql`${idempotencyKeys.response}->>'structureId' = ${invite.structureId}`));
          await tx.insert(eventsAudit).values({
            type: "structure.manager",
            actorUserId: u!.id,
            actorRole: "gestore",
            entityType: "structure",
            entityId: invite.structureId,
            payload: { structureId: invite.structureId, via: "invite", changes: { managerUserId: [null, u!.id] } },
          });
        } else {
          const s = b.structure!;
          const [st] = await tx
            .insert(structures)
            .values({ ...s, province: s.province ?? null, coordinatesVerified: false, name: s.name, status: "draft", serviceState: "setup", managerUserId: u!.id, contactName: b.name || null })
            .returning({ id: structures.id });
          await tx.insert(structureMembers).values({ structureId: st!.id, userId: u!.id });
        }
        return u!.id;
      });
      await createSession(req, res, userId);
      res.status(201).json(await buildMe(userId));
    } catch (e) {
      const code = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
      // Con l'invito non si inserisce alcuna struttura: l'unico vincolo violabile e' l'email (gara col controllo iniziale).
      if (code === "23505") throw httpError(409, invite ? "email_in_use" : "structure_name_taken");
      throw e;
    }
  });

  r.use(requireRole("gestore"));

  /** Telefono del gestore: verificato via OTP; diventa il telefono di contatto della struttura (fallback). */
  r.post("/phone/otp/request", limiter(opts.rateLimit, 10 * 60_000, 20), async (req, res) => {
    const b = parse(PhoneOtpRequestSchema, req.body);
    await assertPhoneChangeAllowed(req, b.phone);
    const out = await requestPhoneOtp(requireUserId(req), b.phone);
    if (out.ok) return void res.json({ ok: true, expiresAt: out.expiresAt.toISOString() });
    const status = out.reason === "cooldown" ? 429 : out.reason === "phone_in_use" ? 409 : out.reason === "send_failed" ? 502 : 400;
    res.status(status).json({ error: out.reason, retryAfterSeconds: out.retryAfterSeconds });
  });
  r.post("/phone/otp/verify", limiter(opts.rateLimit, 10 * 60_000, 20), async (req, res) => {
    const userId = requireUserId(req);
    const b = parse(PhoneOtpVerifySchema, req.body);
    const out = await verifyPhoneOtp(userId, b.phone, b.code);
    if (!out.ok) return void res.status(out.reason === "locked" ? 429 : out.reason === "expired" ? 410 : out.reason === "not_found" ? 404 : out.reason === "phone_in_use" ? 409 : 400).json({ error: out.reason });
    const [u] = await db.select({ p: users.phoneE164 }).from(users).where(eq(users.id, userId));
    const ids = await structureIdsOf(userId);
    if (ids.length && u?.p) await db.update(structures).set({ contactPhoneE164: u.p, updatedAt: new Date() }).where(inArray(structures.id, ids));
    // Con il telefono verificato una bozza completa si attiva da sola; un errore qui non fa fallire la verifica.
    await activateReadyDrafts(userId).catch((e) => console.error("[gestore] auto-attivazione fallita:", (e as Error).message));
    await afterPhoneVerified(userId, b.phone, out);
    res.json({ ok: true });
  });

  /* ───────── Struttura e campi ───────── */

  r.get("/structure", async (req, res) => {
    const id = ownedStructure(req, queryStr(req, "structureId"));
    const s = await loadStructure(id);
    const fs = await db.select().from(fields).where(eq(fields.structureId, id)).orderBy(asc(fields.name));
    res.json({ structure: structureJson(s), fields: fs.map(fieldJson), callWindows: await readCallWindows(id) });
  });

  r.put("/structure", async (req, res) => {
    const id = ownedStructure(req, queryStr(req, "structureId"));
    const b = parse(StructureUpdateSchema, req.body);
    // Indirizzo e coordinate si scrivono insieme (lo schema li vuole insieme). Coordinate cambiate = non piu' "verificate" dall'admin.
    const patch: Partial<typeof structures.$inferInsert> = { ...b, updatedAt: new Date() };
    const before = await loadStructure(id);
    // la chiusura deve essere dopo l'apertura, salvo "00:00" (mezzanotte di fine giornata)
    const opening = b.openingTime ?? before.openingTime;
    const closing = b.closingTime ?? before.closingTime;
    if ((b.openingTime !== undefined || b.closingTime !== undefined) && !(closing > opening || closing === "00:00")) throw httpError(400, "closing_not_after_opening");
    if ((b.lat !== undefined && b.lat !== before.lat) || (b.lng !== undefined && b.lng !== before.lng)) patch.coordinatesVerified = false;
    try {
      await db.update(structures).set(patch).where(eq(structures.id, id));
    } catch (e) {
      if (((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === "23505") throw httpError(409, "structure_name_taken");
      throw e;
    }
    res.json({ structure: structureJson(await loadStructure(id)) });
  });

  r.get("/fields", async (req, res) => {
    const id = ownedStructure(req, queryStr(req, "structureId"));
    const fs = await db.select().from(fields).where(eq(fields.structureId, id)).orderBy(asc(fields.name));
    res.json({ fields: fs.map(fieldJson) });
  });

  r.post("/fields", async (req, res) => {
    const id = ownedStructure(req, queryStr(req, "structureId"));
    const b = parse(FieldInputSchema, req.body);
    try {
      const f = await createField({ ...b, structureId: id });
      res.status(201).json({ field: fieldJson(f) });
    } catch (e) {
      if (isUniqueViolationOn(e, FIELD_NAME_UQ)) throw httpError(409, "field_name_taken");
      throw e;
    }
  });

  r.put("/fields/:id", async (req, res) => {
    const fieldId = uuidParam(req, "id");
    assertOwned(req, await fieldStructure(fieldId));
    const b = parse(FieldPatchSchema, req.body);
    // Le ricerche gia' inviate conservano il proprio snapshot: la modifica vale per le nuove.
    let f;
    try {
      f = await patchField(fieldId, b);
    } catch (e) {
      if (isUniqueViolationOn(e, FIELD_NAME_UQ)) throw httpError(409, "field_name_taken");
      throw e;
    }
    if (!f) throw httpError(404, "not_found");
    res.json({ field: fieldJson(f) });
  });

  /** Foto del campo (multipart, campo `photo`): sostituisce la precedente. */
  r.put("/fields/:id/photo", photoLimit, async (req, res) => {
    const fieldId = uuidParam(req, "id");
    assertOwned(req, await fieldStructure(fieldId));
    res.json({ field: fieldJson(await putFieldPhoto(req, fieldId, httpError)) });
  });
  r.delete("/fields/:id/photo", async (req, res) => {
    const fieldId = uuidParam(req, "id");
    assertOwned(req, await fieldStructure(fieldId));
    res.json({ field: fieldJson(await deleteFieldPhoto(fieldId, httpError)) });
  });

  /* ───────── Verifiche di disponibilita' ───────── */

  /** La pagina visibile conferma la ricezione di una verifica o di una richiesta di spostamento: WhatsApp/Telegram non serve (Trello #113). */
  r.post("/alerts/ack", async (req, res) => {
    const q = parse(AlertAckQuerySchema, req.query);
    const [row] =
      q.kind === "check"
        ? await db.select({ s: availabilityChecks.structureId }).from(availabilityChecks).where(eq(availabilityChecks.id, q.id))
        : await db.select({ s: schema.changeRequests.structureId }).from(schema.changeRequests).where(eq(schema.changeRequests.id, q.id));
    if (!row || !req.user!.structureIds.includes(row.s)) throw httpError(403, "forbidden");
    await markAlertAcked(q.kind, q.id, "page");
    res.status(204).end();
  });

  r.get("/checks", async (req, res) => {
    const ids = req.user!.structureIds;
    const status = queryStr(req, "status") ?? "pending";
    const pending = status !== "all" && status !== "answered";
    if (!ids.length) return void res.json({ checks: [], ...(pending ? { total: 0 } : {}) });
    const where = and(
      inArray(availabilityChecks.structureId, ids),
      status === "all" ? undefined : status === "answered" ? eq(availabilityChecks.status, "ANSWERED") : and(eq(availabilityChecks.status, "CHECKING"), gt(availabilityChecks.startAt, new Date())),
    );
    const rows = await db
      .select({ c: availabilityChecks, structureName: structures.name })
      .from(availabilityChecks)
      .innerJoin(structures, eq(structures.id, availabilityChecks.structureId))
      .where(where)
      .orderBy(asc(availabilityChecks.startAt))
      .limit(100);
    // the list stops at 100: the bell shows the real count
    const [{ total } = { total: 0 }] = pending ? await db.select({ total: sql<number>`count(*)::int` }).from(availabilityChecks).where(where) : [];
    res.json({ checks: await checkViews(rows), ...(pending ? { total } : {}) });
  });

  /** Richieste di spostamento del giocatore in attesa di risposta (Trello #108): dialog dal vivo, campanella ed elenco notifiche. */
  r.get("/move-requests", async (req, res) => {
    if (!domainConfig.moveRequests) return void res.json({ moveRequests: [], total: 0 });
    const { moveRequests, total } = await pendingPlayerMoveRequestsFor(req.user!.structureIds, 100);
    res.json({
      moveRequests: moveRequests.map((m) => ({
        ...m,
        fromStartAt: m.fromStartAt.toISOString(),
        fromEndAt: m.fromEndAt.toISOString(),
        toStartAt: m.toStartAt.toISOString(),
        toEndAt: m.toEndAt.toISOString(),
        expiresAt: m.expiresAt.toISOString(),
      })),
      total,
    });
  });

  r.get("/checks/:id", async (req, res) => {
    const checkId = uuidParam(req, "id");
    const [row] = await db
      .select({ c: availabilityChecks, structureName: structures.name })
      .from(availabilityChecks)
      .innerJoin(structures, eq(structures.id, availabilityChecks.structureId))
      .where(eq(availabilityChecks.id, checkId));
    if (!row) throw httpError(404, "not_found");
    assertOwned(req, row.c.structureId);
    const [check] = await checkViews([row]);
    res.json({ check });
  });

  /** Anonymous check rows with their candidates and the fields somebody still wants (list and single read). */
  async function checkViews(rows: Array<{ c: typeof availabilityChecks.$inferSelect; structureName: string }>): Promise<GestoreCheck[]> {
    const cands = rows.length
      ? await db
          .select({ checkId: availabilityCheckFields.checkId, fieldId: availabilityCheckFields.fieldId, name: fields.name, ord: availabilityCheckFields.ord, droppedAt: availabilityCheckFields.droppedAt })
          .from(availabilityCheckFields)
          .innerJoin(fields, eq(fields.id, availabilityCheckFields.fieldId))
          .where(inArray(availabilityCheckFields.checkId, rows.map((x) => x.c.id)))
          .orderBy(asc(availabilityCheckFields.ord))
      : [];
    // «yes» received, field to choose: the candidates somebody still wants (else the live ones, like answerCheck)
    const poolOf = new Map<string, Set<string>>();
    for (const x of rows.filter((r) => r.c.status === "CHECKING" && r.c.yesAt)) {
      const pool = await db.transaction(async (tx) => {
        const live = await liveCandidates(tx, x.c);
        const wanted = await wantedCandidates(tx, x.c, live);
        return wanted.length > 0 ? wanted : live;
      });
      poolOf.set(x.c.id, new Set(pool.map((p) => p.fieldId)));
    }
    // Domanda anonima: nessun dato del giocatore (docs/03 §2).
    return rows.map((x) => ({
        id: x.c.id,
        status: x.c.status,
        structureId: x.c.structureId,
        structureName: x.structureName,
        fieldId: x.c.fieldId,
        fieldName: cands.find((k) => k.checkId === x.c.id && k.fieldId === x.c.fieldId)?.name ?? `calcio a ${x.c.footballType}`,
        footballType: x.c.footballType,
        candidates: cands.filter((k) => k.checkId === x.c.id).map((k) => ({ fieldId: k.fieldId, name: k.name, ord: k.ord, dropped: k.droppedAt != null, wanted: poolOf.get(x.c.id)?.has(k.fieldId) ?? k.droppedAt == null })),
        yesAt: x.c.yesAt ? x.c.yesAt.toISOString() : null,
        startAt: x.c.startAt.toISOString(),
        endAt: x.c.endAt.toISOString(),
        requestedAt: x.c.requestedAt.toISOString(),
        answer: x.c.answer,
        answeredVia: x.c.yesAt || x.c.answer ? x.c.channel : null,
      }));
  }

  r.post("/checks/:id/answer", async (req, res) => {
    const checkId = uuidParam(req, "id");
    const [c] = await db.select({ s: availabilityChecks.structureId }).from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
    if (!c) throw httpError(404, "not_found");
    assertOwned(req, c.s);
    const b = parse(CheckAnswerSchema, req.body);
    // «no» with another free interval (Trello #126, D52): the day is resolved here like the voice does, then the fields are checked
    let freeSlot: { fieldIds: string[]; from: Date; to: Date } | undefined;
    if (b.freeSlot) {
      const [chk] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
      const [st] = chk ? await db.select({ tz: structures.timezone }).from(structures).where(eq(structures.id, chk.structureId)) : [];
      if (!chk || !st) throw httpError(404, "not_found");
      // a check that is no longer waiting (a replay, an answer already given) is left to answerCheck: duplicate or stale, never a 422 about the interval
      if (chk.status === "CHECKING") {
        // the «propose another time» path busies exactly the requested slot: the proposal may overlap it (the domain never busies the free part), only covering it is refused
        const busy = { from: new Date(b.busyFrom!), to: new Date(b.busyTo!) };
        const busyIsRequested = +busy.from === +chk.startAt && +busy.to === +chk.endAt;
        const iv = resolveFreeInterval({ check: chk, tz: st.tz, fromText: b.freeSlot.fromTime, toText: b.freeSlot.toTime, busy: busyIsRequested ? undefined : busy });
        if (!iv.ok) throw httpError(422, FREE_API_CODE[iv.code]);
        const ids = [...new Set(b.freeSlot.fieldIds)];
        const ok = await db
          .select({ id: fields.id })
          .from(fields)
          .where(and(inArray(fields.id, ids), eq(fields.structureId, chk.structureId), eq(fields.status, "active"), eq(fields.footballType, chk.footballType)));
        if (ok.length !== ids.length) throw httpError(422, "free_field_invalid");
        freeSlot = { fieldIds: ids, from: iv.from, to: iv.to };
      }
    }
    const out = await domainCommands.answerCheck({
      checkId,
      answer: b.answer,
      busyFrom: b.busyFrom ? new Date(b.busyFrom) : undefined,
      busyTo: b.busyTo ? new Date(b.busyTo) : undefined,
      reason: b.reason,
      note: b.note,
      fieldId: b.fieldId,
      ifUnanswered: b.ifUnanswered,
      ifUnbooked: b.ifUnbooked,
      freeSlot,
      actor: actorOf(req),
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
    });
    const alt = out.alternative && freeSlot ? { opened: out.alternative.opened.length > 0, full: out.alternative.opened.length > 0 && (await freeIsFull(freeSlot.fieldIds, freeSlot.from, freeSlot.to, out.alternative.opened)), offered: out.alternative.offeredSearchIds.length } : undefined;
    // the «sì» booked the slot: the reply carries the notice text (no notice goes out to the gestore)
    const notice = out.booked ? await bookingNoticeFor(out.booked.bookingId) : null;
    domainResult(res, out, {
      ...(out.needsField ? { needsField: out.needsField } : {}),
      ...(notice ? { booked: { bookingId: notice.bookingId, title: notice.title, text: notice.text } } : {}),
      ...(alt ? { alternative: alt } : {}),
    });
  });

  /* ───────── Occupazioni esterne ───────── */

  r.post("/external-events", async (req, res) => {
    const b = parse(ExternalEventSchema, req.body);
    const sid = assertOwned(req, await fieldStructure(b.fieldId));
    const out = await recordExternalEvent({
      structureId: sid,
      fieldId: b.fieldId,
      from: new Date(b.from),
      to: new Date(b.to),
      kind: b.kind,
      note: b.note,
      ifUnbooked: b.ifUnbooked,
      actor: actorOf(req),
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
    });
    if (out.status === "applied" || out.status === "duplicate") {
      return void res.status(201).json({ status: out.status, eventId: out.eventId, conflictBookingIds: out.conflictBookingIds ?? [] });
    }
    domainResult(res, out);
  });

  /** Piu intervalli di un campo in una sola operazione (selezione del calendario): tutti o nessuno. */
  r.post("/external-events/batch", async (req, res) => {
    const b = parse(ExternalEventsBatchSchema, req.body);
    const sid = assertOwned(req, await fieldStructure(b.fieldId));
    const out = await recordExternalEvents({
      structureId: sid,
      fieldId: b.fieldId,
      ranges: b.ranges.map((x) => ({ from: new Date(x.from), to: new Date(x.to) })),
      note: b.note,
      ifUnbooked: b.ifUnbooked,
      actor: actorOf(req),
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
    });
    if (out.status === "applied" || out.status === "duplicate") {
      return void res.status(201).json({ status: out.status, eventIds: out.eventIds ?? [], conflictBookingIds: out.conflictBookingIds ?? [] });
    }
    domainResult(res, out);
  });

  async function ownEvent(req: Request) {
    const [ev] = await db.select().from(externalEvents).where(eq(externalEvents.id, uuidParam(req, "id")));
    if (!ev) throw httpError(404, "not_found");
    assertOwned(req, ev.structureId);
    return ev;
  }

  /** Modifica atomica: il nuovo evento viene registrato e il vecchio liberato nella stessa transazione. */
  r.patch("/external-events/:id", async (req, res) => {
    const ev = await ownEvent(req);
    if (ev.releasedAt) throw httpError(409, "already_released");
    const b = parse(ExternalEventPatchSchema, req.body);
    const actor = actorOf(req);
    const next = {
      eventId: ev.id,
      from: b.from ? new Date(b.from) : ev.startAt,
      to: b.to ? new Date(b.to) : ev.endAt,
      kind: b.kind ?? ev.kind,
      note: b.note ?? cleanEventNote(ev.source, ev.note) ?? undefined,
      ifUnbooked: b.ifUnbooked,
      open: b.open,
      actor,
    };
    if (!(next.from < next.to)) throw httpError(422, "invalid_interval");
    const out = await updateExternalEvent(next);
    if (out.status !== "applied") return void domainResult(res, out);
    res.json({ status: "applied", eventId: out.eventId, replacedEventId: ev.id, conflictBookingIds: out.conflictBookingIds ?? [], ...(out.openedSlots !== undefined ? { openedSlots: out.openedSlots } : {}) });
  });

  r.delete("/external-events/:id", async (req, res) => {
    const ev = await ownEvent(req);
    const out = await removeExternalEvent(ev.id, actorOf(req), { open: queryStr(req, "open") === "1", series: queryStr(req, "series") === "from" ? "from" : undefined });
    domainResult(res, out, { ...(out.openedSlots !== undefined ? { openedSlots: out.openedSlots } : {}), ...(out.released !== undefined ? { released: out.released } : {}) });
  });

  /* ───────── Chiusura di tutta la struttura (D39) ───────── */

  const rangesOf = (b: { ranges: Array<{ from: string; to: string }> }) => b.ranges.map((x) => ({ from: new Date(x.from), to: new Date(x.to) }));

  r.post("/closures", async (req, res) => {
    const b = parse(ClosureSchema, req.body);
    const sid = assertOwned(req, b.structureId);
    const out = await closeStructure({
      structureId: sid,
      ranges: rangesOf(b),
      note: b.note,
      previewToken: b.previewToken,
      fieldId: b.fieldId,
      actor: actorOf(req),
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
    });
    if (out.status === "applied" || out.status === "duplicate") {
      return void res.status(201).json({ status: out.status, conflictBookingIds: out.conflictBookingIds ?? [] });
    }
    domainResult(res, out);
  });

  /** Anteprima: le prenotazioni che la chiusura annullerebbe (nessun nome di giocatore). */
  r.post("/closures/preview", async (req, res) => {
    const b = parse(ClosurePreviewSchema, req.body);
    const sid = assertOwned(req, b.structureId);
    const out = await previewClosure({ structureId: sid, ranges: rangesOf(b), fieldId: b.fieldId, actor: actorOf(req) });
    if (out.status !== "applied") return void domainResult(res, out);
    res.json({
      bookings: (out.bookings ?? []).map(({ fieldId: _fieldId, ...x }) => ({ ...x, startAt: x.startAt.toISOString(), endAt: x.endAt.toISOString() })),
      previewToken: out.previewToken,
    });
  });

  r.post("/closures/reopen", async (req, res) => {
    const b = parse(ClosureReopenSchema, req.body);
    const sid = assertOwned(req, b.structureId);
    const out = await reopenClosure({ structureId: sid, ranges: rangesOf(b), actor: actorOf(req), open: b.open, series: b.series, seriesId: b.seriesId });
    domainResult(res, out, out.released !== undefined ? { released: out.released } : {});
  });

  /* ───────── Calendario ───────── */

  r.get("/calendar", async (req, res) => {
    const sid = ownedStructure(req, queryStr(req, "structureId"));
    const s = await loadStructure(sid);
    let fieldId = queryStr(req, "fieldId");
    if (fieldId) {
      assertOwned(req, await fieldStructure(fieldId));
    } else {
      const [f] = await db.select({ id: fields.id }).from(fields).where(eq(fields.structureId, sid)).orderBy(asc(fields.name)).limit(1);
      if (!f) throw httpError(404, "no_fields");
      fieldId = f.id;
    }
    const fieldStruct = await fieldStructure(fieldId);
    const tz = s.timezone;
    const today = utcToLocal(new Date(), tz);
    const from = parseWhen(queryStr(req, "from") ?? `${today.year}-${String(today.month).padStart(2, "0")}-${String(today.day).padStart(2, "0")}`, tz, false);
    const to = parseWhen(queryStr(req, "to") ?? new Date((from?.getTime() ?? Date.now()) + 7 * 86400_000).toISOString(), tz, true);
    if (!from || !to || !(from < to) || to.getTime() - from.getTime() > 62 * 86400_000) throw httpError(400, "invalid_range");
    const v = await getCalendar(fieldStruct, fieldId, from, to);
    const flags = await eventFlags(fieldStruct, v.externalEvents);
    res.json({
      fieldId: v.fieldId,
      structureId: v.structureId,
      timezone: v.timezone,
      openingTime: v.openingTime,
      closingTime: v.closingTime,
      slots: v.slots.map((x) => ({ ...x, startAt: x.startAt.toISOString(), endAt: x.endAt.toISOString() })),
      externalEvents: v.externalEvents.map((e) => ({ id: e.id, fieldId: e.fieldId, startAt: e.startAt.toISOString(), endAt: e.endAt.toISOString(), kind: e.kind, note: cleanEventNote(e.source, e.note), source: e.source, seriesId: e.seriesId ?? null, ...(v.moveHolds[e.id] ? { bookingId: v.moveHolds[e.id]!.bookingId } : {}), structureWide: flags.get(e.id)?.structureWide ?? false, wholeDay: flags.get(e.id)?.wholeDay ?? false })),
    });
  });

  /* ───────── Deleghe ───────── */

  function toSpec(b: ReturnType<typeof DelegationSpecSchema.parse>): { spec: DelegationSpec; fieldId?: string } {
    if (b.kind === "single") return { spec: { kind: "single", fieldId: b.fieldId, startAt: new Date(b.startAt), ...(b.endAt ? { endAt: new Date(b.endAt) } : {}) }, fieldId: b.fieldId };
    if (b.kind === "multi") {
      return {
        spec: {
          kind: "multi",
          slots: b.slots?.map((s) => ({ fieldId: s.fieldId, startAt: new Date(s.startAt), ...(s.endAt ? { endAt: new Date(s.endAt) } : {}) })),
          fieldId: b.fieldId,
          from: b.from ? new Date(b.from) : undefined,
          to: b.to ? new Date(b.to) : undefined,
        },
        fieldId: b.fieldId ?? b.slots?.[0]?.fieldId,
      };
    }
    return { spec: { kind: "recurring", fieldId: b.fieldId, weekdays: b.weekdays, fromTime: b.fromTime, toTime: b.toTime, periodFrom: b.periodFrom, periodTo: b.periodTo, exceptions: b.exceptions }, fieldId: b.fieldId };
  }
  async function delegationTarget(req: Request) {
    const b = parse(DelegationSpecSchema, req.body);
    const { spec, fieldId } = toSpec(b);
    const sid = b.structureId ? assertOwned(req, b.structureId) : fieldId ? assertOwned(req, await fieldStructure(fieldId)) : ownedStructure(req);
    // ogni campo citato deve appartenere alla struttura
    const ids = [spec.kind === "multi" ? (spec.slots?.map((s) => s.fieldId) ?? []) : [], fieldId ? [fieldId] : []].flat();
    if (ids.length) {
      const found = await db.select({ id: fields.id }).from(fields).where(and(inArray(fields.id, [...new Set(ids)]), eq(fields.structureId, sid)));
      if (found.length !== new Set(ids).size) throw httpError(403, "forbidden");
    }
    return { sid, spec, overwrite: b.overwrite, previewToken: b.previewToken };
  }
  const slotsJson = (slots: DelegationPreview["slots"]) => slots.map((s) => ({ ...s, startAt: s.startAt.toISOString(), endAt: s.endAt.toISOString() }));
  const previewJson = (p: OpenPreview | { error: string }) => {
    if ("error" in p) throw httpError(422, p.error);
    return { ...p, slots: slotsJson(p.slots) };
  };

  r.post("/delegations/preview", async (req, res) => {
    const { sid, spec, overwrite } = await delegationTarget(req);
    res.json(previewJson(await previewOpenSlots(sid, spec, { overwrite })));
  });

  /** «Segna aperto»: 201 anche per una ripetizione con la stessa chiave (stessa risposta, `status: "duplicate"`). */
  r.post("/delegations", async (req, res) => {
    const { sid, spec, overwrite, previewToken } = await delegationTarget(req);
    const out = await openSlots(sid, spec, actorOf(req), {
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
      overwrite,
      previewToken,
    });
    if (out.status !== "rejected") {
      return void res.status(201).json({ status: out.status, delegationId: out.openingId, preview: { ...out.preview, slots: slotsJson(out.preview.slots) }, cancelledBookingIds: out.cancelledBookingIds });
    }
    const code = out.reason === "forbidden" ? 403 : out.reason === "preview_required" || out.reason === "preview_changed" || out.reason === "key_reused" ? 409 : 422;
    res.status(code).json({ error: out.reason, preview: out.preview ? { ...out.preview, slots: slotsJson(out.preview.slots) } : undefined });
  });

  /* ───────── Ricorrenze di occupazione e di chiusura (Trello #112) ───────── */

  /** Struttura e campo della ricorrenza: il campo deve essere della struttura del gestore. */
  async function recurringTarget(req: Request) {
    const b = parse(RecurringEventsSpecSchema, req.body);
    const sid = b.structureId ? assertOwned(req, b.structureId) : assertOwned(req, await fieldStructure(b.fieldId));
    const [found] = await db.select({ id: fields.id }).from(fields).where(and(eq(fields.id, b.fieldId), eq(fields.structureId, sid)));
    if (!found) throw httpError(403, "forbidden");
    const { structureId: _s, overwrite, previewToken, ...spec } = b;
    return { sid, spec, overwrite, previewToken };
  }

  r.post("/recurring-events/preview", async (req, res) => {
    const { sid, spec, overwrite } = await recurringTarget(req);
    const out = await previewRecurringEvents(sid, spec, { overwrite });
    if ("error" in out) throw httpError(422, out.error);
    res.json(out);
  });

  r.post("/recurring-events", async (req, res) => {
    const { sid, spec, overwrite, previewToken } = await recurringTarget(req);
    const out = await createRecurringEvents(sid, spec, actorOf(req), {
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
      overwrite,
      previewToken,
    });
    if (out.status !== "rejected") {
      return void res.status(201).json({ status: out.status, seriesId: out.seriesId, created: out.created, cancelledBookingIds: out.cancelledBookingIds, preview: out.preview });
    }
    const code = out.reason === "forbidden" ? 403 : out.reason === "preview_required" || out.reason === "preview_changed" || out.reason === "key_reused" ? 409 : 422;
    res.status(code).json({ error: out.reason, preview: out.preview });
  });

  /** Le deleghe non esistono piu' (Trello #103): resta l'elenco vuoto per le vecchie PWA. */
  r.get("/delegations", async (_req, res) => {
    res.json({ delegations: [] });
  });

  r.post("/delegations/:id/revoke", async (req, res) => {
    const id = uuidParam(req, "id");
    const [d] = await db.select().from(delegations).where(eq(delegations.id, id));
    if (!d) throw httpError(404, "not_found");
    assertOwned(req, d.structureId);
    const out = await revokeDelegation(id, actorOf(req));
    domainResult(res, out);
  });

  /* ───────── Prenotazioni della struttura ───────── */

  r.get("/bookings", async (req, res) => {
    const ids = req.user!.structureIds;
    if (!ids.length) return void res.json({ bookings: [] });
    // istante del DB (è lui a scrivere `created_at`), preso prima della query: le prenotazioni create dopo non rientrano in «lette» (Trello #119)
    const [clock] = (await db.execute(sql`select now() as t`)).rows as Array<{ t: Date | string }>;
    const asOf = new Date(clock!.t);
    const from = queryStr(req, "from") ? new Date(queryStr(req, "from")!) : new Date(Date.now() - 86400_000);
    const rows = await db
      .select({ b: bookings, fName: fields.name, sName: structures.name, uName: users.name })
      .from(bookings)
      .innerJoin(fields, eq(fields.id, bookings.fieldId))
      .innerJoin(structures, eq(structures.id, bookings.structureId))
      .leftJoin(users, eq(users.id, bookings.userId))
      .where(and(inArray(bookings.structureId, ids), gt(bookings.endAt, from)))
      // prima le prenotazioni nuove della campanella, così nessuna resta fuori dal limite (e il POST «seen» parte); il web le riordina da sé (Trello #119)
      .orderBy(desc(sql`(${bookings.origin} = 'cecampo' and ${bookings.status} <> 'CANCELLED' and ${bookings.gestoreSeenAt} is null and ${bookings.endAt} > now())`), asc(bookings.startAt))
      .limit(200);
    res.json({
      asOf: asOf.toISOString(),
      bookings: rows.map((x) => ({
        id: x.b.id,
        code: x.b.code,
        status: x.b.status,
        origin: x.b.origin,
        structureId: x.b.structureId,
        structureName: x.sName,
        fieldId: x.b.fieldId,
        fieldName: x.fName,
        startAt: x.b.startAt.toISOString(),
        endAt: x.b.endAt.toISOString(),
        priceCents: x.b.priceCents,
        // campanella (Trello #119): solo le prenotazioni CeCampo si leggono lì
        seen: x.b.origin !== "cecampo" || x.b.gestoreSeenAt !== null,
        // nome del giocatore (Trello #141): solo per le prenotazioni CeCampo
        playerName: x.b.origin === "cecampo" ? (x.uName?.trim() || null) : null,
      })),
    });
  });

  // Prenotazioni CeCampo nuove (non annullate, non finite) che nessun gestore della struttura ha ancora letto nella campanella (Trello #119)
  r.get("/bookings/unseen", async (req, res) => {
    const ids = req.user!.structureIds;
    if (!ids.length) return void res.json({ total: 0 });
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(bookings)
      .where(and(inArray(bookings.structureId, ids), eq(bookings.origin, "cecampo"), sql`${bookings.status} <> 'CANCELLED'`, gt(bookings.endAt, new Date()), isNull(bookings.gestoreSeenAt)));
    res.json({ total: row?.n ?? 0 });
  });

  // Il gestore ha aperto la campanella: lette per tutta la struttura le prenotazioni nuove create fino a `before` (l'`asOf` dell'elenco che ha visto),
  // con lo stesso filtro del conteggio; quelle arrivate dopo restano da leggere. Idempotente (tocca solo le righe ancora non lette).
  r.post("/bookings/seen", async (req, res) => {
    const body = parse(BookingsSeenSchema, req.body);
    const ids = req.user!.structureIds;
    if (!ids.length) return void res.json({ seen: 0 });
    const rows = await db
      .update(bookings)
      .set({ gestoreSeenAt: new Date() })
      .where(and(inArray(bookings.structureId, ids), eq(bookings.origin, "cecampo"), sql`${bookings.status} <> 'CANCELLED'`, gt(bookings.endAt, new Date()), isNull(bookings.gestoreSeenAt), lte(bookings.createdAt, sql`least(${new Date(body.before)}, now())`)))
      .returning({ id: bookings.id, structureId: bookings.structureId });
    for (const sId of new Set(rows.map((x) => x.structureId))) bus.publish({ type: "bookings.seen", structureId: sId });
    res.json({ seen: rows.length });
  });

  r.get("/bookings/:id", async (req, res) => {
    const id = uuidParam(req, "id");
    const [row] = await db
      .select({ b: bookings, fName: fields.name, s: structures })
      .from(bookings)
      .innerJoin(fields, eq(fields.id, bookings.fieldId))
      .innerJoin(structures, eq(structures.id, bookings.structureId))
      .where(eq(bookings.id, id));
    if (!row) throw httpError(404, "not_found");
    assertOwned(req, row.b.structureId); // 403 sulla struttura altrui
    // Nome, cognome e telefono del giocatore: dati autorizzati, solo dopo il commit (docs/03 §4).
    const [p] = row.b.userId ? await db.select({ name: users.name, phone: users.phoneE164 }).from(users).where(eq(users.id, row.b.userId)) : [];
    const cfs = await db.select().from(conflicts).where(eq(conflicts.bookingId, id)).orderBy(desc(conflicts.reportedAt));
    const timeline = await db
      .select({ type: eventsAudit.type, at: eventsAudit.createdAt })
      .from(eventsAudit)
      .where(and(eq(eventsAudit.entityType, "booking"), eq(eventsAudit.entityId, id)))
      .orderBy(asc(eventsAudit.createdAt));
    res.json({
      booking: {
        id: row.b.id,
        code: row.b.code,
        status: row.b.status,
        origin: row.b.origin,
        structureId: row.b.structureId,
        structureName: row.s.name,
        structureAddress: { street: row.s.street, streetNumber: row.s.streetNumber, postalCode: row.s.postalCode, city: row.s.city, province: row.s.province, entranceNotes: row.s.entranceNotes },
        fieldId: row.b.fieldId,
        fieldName: row.fName,
        startAt: row.b.startAt.toISOString(),
        endAt: row.b.endAt.toISOString(),
        priceCents: row.b.priceCents,
        createdAt: row.b.createdAt.toISOString(),
        player: p ? { name: p.name, phone: p.phone } : null,
        conflicts: cfs.map((c) => ({ id: c.id, status: c.status, reason: c.reason, reasonCode: c.reasonCode, details: c.details, reportedAt: c.reportedAt.toISOString() })),
        cancellation: cancellationOf(row.b, cfs[0] ?? null, (await closureCancelledIds([id])).has(id)),
        notes: await activeNotesOf(id),
        moveRequest: await pendingMoveRequestOf(id),
        timeline: timeline.map((t) => ({ type: t.type, at: t.at.toISOString() })),
      },
    });
  });

  r.post("/bookings/:id/conflict", conflictHandler);

  // Avviso sulla prenotazione (Trello #79): non la annulla, il giocatore riceve il messaggio
  r.post("/bookings/:id/notes", async (req, res) => {
    const id = uuidParam(req, "id");
    const [b] = await db.select({ s: bookings.structureId }).from(bookings).where(eq(bookings.id, id));
    if (!b) throw httpError(404, "not_found");
    assertOwned(req, b.s);
    const body = parse(BookingNoteSchema, req.body);
    const out = await addBookingNote({
      bookingId: id,
      text: body.text,
      actor: actorOf(req),
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
    });
    domainResult(res, out, { noteId: out.noteId });
  });

  // «Proponi un altro orario»: il gestore chiede al giocatore di spostare la partita (anche su un altro campo); risponde il giocatore
  r.post("/bookings/:id/move-requests", async (req, res) => {
    const id = uuidParam(req, "id");
    const [b] = await db.select({ s: bookings.structureId }).from(bookings).where(eq(bookings.id, id));
    if (!b) throw httpError(404, "not_found");
    assertOwned(req, b.s);
    const body = parse(GestoreMoveRequestSchema, req.body);
    const out = await requestMove({
      bookingId: id,
      startAt: new Date(body.startAt),
      fieldId: body.fieldId,
      note: body.note,
      oldSlot: body.oldSlot,
      onDecline: body.onDecline,
      actor: actorOf(req),
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
    });
    if (out.status === "requested") return void res.json({ status: "requested", requestId: out.requestId });
    if (out.status === "duplicate") return void res.json({ status: "duplicate" });
    throw moveFailure(out.status);
  });

  r.delete("/bookings/:id/notes/:noteId", async (req, res) => {
    const id = uuidParam(req, "id");
    const noteId = uuidParam(req, "noteId");
    const [n] = await db.select({ s: notices.structureId, bookingId: notices.bookingId }).from(notices).where(eq(notices.id, noteId));
    if (!n || n.bookingId !== id) throw httpError(404, "not_found");
    assertOwned(req, n.s);
    domainResult(res, await removeBookingNote({ noteId, actor: actorOf(req) }));
  });

  /* ───────── Avvisi di struttura e di campo (Trello #63) ───────── */

  r.get("/notices", async (req, res) => {
    const sid = ownedStructure(req, queryStr(req, "structureId"));
    res.json({ notices: [...((await activeStructureNotices([sid])).get(sid) ?? [])].reverse(), alertDays: domainConfig.noticeAlertDays });
  });

  r.post("/notices", async (req, res) => {
    const sid = ownedStructure(req, queryStr(req, "structureId"));
    const body = parse(NoticeCreateSchema, req.body);
    const out = await addStructureNotice({
      structureId: sid,
      fieldId: body.fieldId,
      text: body.text,
      startsAt: body.startsAt ? new Date(body.startsAt) : null,
      endsAt: body.endsAt ? new Date(body.endsAt) : null,
      actor: actorOf(req),
      idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
    });
    domainResult(res, out, { noticeId: out.noticeId });
  });

  r.delete("/notices/:id", async (req, res) => {
    const id = uuidParam(req, "id");
    const [n] = await db.select({ s: notices.structureId, bookingId: notices.bookingId }).from(notices).where(eq(notices.id, id));
    if (!n || n.bookingId) throw httpError(404, "not_found");
    assertOwned(req, n.s);
    domainResult(res, await removeStructureNotice({ noticeId: id, actor: actorOf(req) }));
  });

  /* ───────── Canali e fasce (UC34) ───────── */

  r.get("/channels", async (req, res) => {
    const userId = requireUserId(req);
    const sid = ownedStructure(req, queryStr(req, "structureId"));
    const [s] = await db.select({ phone: structures.contactPhoneE164 }).from(structures).where(eq(structures.id, sid));
    res.json({ ...(await buildChannels(userId)), contactPhone: s?.phone ?? null, callWindows: await readCallWindows(sid) });
  });

  r.put("/channels", async (req, res) => {
    const userId = requireUserId(req);
    const b = parse(GestoreChannelsUpdateSchema, req.body);
    const sid = ownedStructure(req, b.structureId);
    await setPrimaryChannel(userId, b.primary);
    // specchio informativo della colonna (la fonte e' channel_links.is_primary). Il primario e' dell'utente,
    // non della struttura: scegliendo il telefono lo specchio va tolto su tutte le sue strutture, altrimenti
    // senza link primario uno specchio rimasto altrove vincerebbe sul telefono (pickChannel).
    await db
      .update(structures)
      .set({ preferredChannel: b.primary === "phone" ? null : b.primary, updatedAt: new Date() })
      .where(b.primary === "phone" ? or(eq(structures.id, sid), eq(structures.managerUserId, userId)) : eq(structures.id, sid));
    res.json(await buildChannels(userId));
  });

  r.put("/call-windows", async (req, res) => {
    const b = parse(CallWindowsSchema, req.body);
    const sid = ownedStructure(req, b.structureId);
    res.json(await writeCallWindows(sid, b));
  });

  /* ───────── Abbonamento e consumi ───────── */

  const serviceStateJson = async (sid: string) => {
    const s = await loadStructure(sid);
    return structureServiceView({ id: sid, serviceState: s.serviceState, serviceStateChangedAt: s.serviceStateChangedAt, trialStartedAt: s.trialStartedAt, trialEndsAt: s.trialEndsAt });
  };
  r.get("/service-state", async (req, res) => {
    res.json(await serviceStateJson(ownedStructure(req, queryStr(req, "structureId"))));
  });
  // Lo stato dell'abbonamento lo cambia solo l'admin (PUT /admin/api/structures/:id/service-state, UC22).

  // Nessun contatore consumi per il gestore (D19): i costi si vedono solo nel report admin.

  return r;
}

/** POST /api/bookings/:id/conflict e /api/gestore/bookings/:id/conflict (UC17). */
export async function conflictHandler(req: Request, res: import("express").Response) {
  if (req.user?.role !== "gestore") throw httpError(req.user ? 403 : 401, req.user ? "forbidden" : "unauthenticated");
  const id = uuidParam(req, "id");
  const [b] = await db.select({ s: bookings.structureId }).from(bookings).where(eq(bookings.id, id));
  if (!b) throw httpError(404, "not_found");
  assertOwnedExport(req, b.s);
  // «Altro» senza motivo: 422 con codice stabile (il web mostra l'errore inline), non il 400 generico dello schema
  const checked = ConflictReportSchema.safeParse(req.body);
  if (!checked.success && checked.error.issues.every((i) => i.message === "details_required")) throw httpError(422, "details_required");
  const body = parse(ConflictReportSchema, req.body);
  const out = await domainCommands.reportConflict({
    bookingId: id,
    reason: body.reason,
    details: body.details,
    actor: actorOf(req),
    idempotencyKey: req.get("idempotency-key") ? `${requireUserId(req)}:${req.get("idempotency-key")}` : undefined,
  });
  domainResult(res, out, { conflictId: out.conflictId });
}
const assertOwnedExport = (req: Request, id: string) => ownedStructure(req, id);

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
    entranceNotes: s.entranceNotes,
    lat: s.lat,
    lng: s.lng,
    coordinatesVerified: s.coordinatesVerified,
    contactName: s.contactName,
    contactPhone: s.contactPhoneE164,
    openingTime: s.openingTime,
    closingTime: s.closingTime,
    timezone: s.timezone,
    cancellationFreeWindowMinutes: s.cancellationFreeWindowMinutes,
    playerCalendarVisible: s.playerCalendarVisible,
    geocoded: s.lat != null && s.lng != null,
  };
}
function fieldJson(f: typeof fields.$inferSelect) {
  return { id: f.id, structureId: f.structureId, name: f.name, footballType: f.footballType, environment: f.environment, surface: f.surface, price90Cents: f.price90Cents, status: f.status, photoUrl: photoUrlOf(f), preferred: f.preferred };
}

void lt;
