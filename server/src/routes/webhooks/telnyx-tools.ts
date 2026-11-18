/**
 * Tool webhook del Telnyx AI Assistant (D17), sotto /webhooks/telnyx/assistant/tools/:
 *  - report-conflict: il gestore dice che lo slot prenotato non e' piu libero (UC35/UC21, booking.notice).
 *  - record-external-event: il gestore detta un'occupazione esterna (UC16, qualunque chiamata gestore).
 * Auth come record-structure-response: Bearer TELNYX_TOOLS_SECRET + header x-call-token. Ogni tool gira
 * nell'operazione della chiamata e chiama lo stesso comando di dominio delle API.
 */
import express, { type Request, type Response, type Router } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { brand, env } from "../../config/env";
import { db, schema } from "../../db/client";
import { ensureOperationFor } from "../../channels/call-ops";
import { bearerMatches } from "../../channels/secrets";
import { formatSlot } from "../../channels/templates";
import { extendHangupGrace, HANGUP_GRACE_MS, scheduleHangup } from "../../channels/voice-hangup";
import { getCallToken, getVoiceContext, setVoiceContext, type CallToken } from "../../channels/voice-context";
import { domainCommands, type Actor } from "../../domain/commands";
import { recordExternalEvent } from "../../domain/external";
import { liveCandidates, wantedCandidates } from "../../domain/slots";
import { addDays, localToUtc, parseHHMM, parseYMD } from "../../domain/time";
import { runInOperation, type OperationContext } from "../../metering";

type Obj = Record<string, unknown>;

export interface ToolCall {
  callControlId: string;
  /** Tipo di notifica della chiamata (booking.notice, check.fallback_call) se in uscita. */
  kind: string | null;
  bookingId: string | null;
  userId: string | null;
  structureIds: string[];
  operation: OperationContext;
}

const raw = express.raw({ type: "application/json", limit: "64kb" });

/** Contesto della chiamata: outbox (chiamate in uscita) oppure identita del chiamante (in ingresso). */
async function resolveCall(call: CallToken): Promise<ToolCall> {
  const ctx = (await getVoiceContext(call.callControlId)) ?? {};
  const outboxId = ctx.outboxId ?? call.outboxId;
  let kind: string | null = ctx.kind ?? null;
  let bookingId: string | null = null;
  let userId: string | null = ctx.gestoreUserId ?? null;
  let structureIds: string[] = ctx.structureIds ?? [];

  if (outboxId) {
    const [row] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, outboxId)).limit(1);
    if (row) {
      kind = row.kind;
      const payloadBooking = (row.payload as { bookingId?: unknown } | null)?.bookingId;
      bookingId = row.bookingId ?? (typeof payloadBooking === "string" ? payloadBooking : null);
      userId = row.userId ?? userId;
      if (row.structureId) structureIds = [row.structureId];
    }
  }

  let operation: OperationContext;
  if (ctx.operationId && ctx.operationType) {
    operation = { operationId: ctx.operationId, type: ctx.operationType as OperationContext["type"] };
  } else {
    operation = await ensureOperationFor({ outboxId, channel: "voice", actorRole: "gestore" });
    await setVoiceContext(call.callControlId, { operationId: operation.operationId, operationType: operation.type });
  }
  return { callControlId: call.callControlId, kind, bookingId, userId, structureIds, operation };
}

/** Auth + token + corpo JSON. Risponde da solo in caso di errore e ritorna null. */
async function begin(req: Request, res: Response): Promise<{ call: ToolCall; input: Obj } | null> {
  if (!bearerMatches(req.get("authorization"), env.TELNYX_TOOLS_SECRET)) {
    res.sendStatus(401);
    return null;
  }
  const token = req.get("x-call-token");
  if (!token) {
    res.sendStatus(400);
    return null;
  }
  const stored = await getCallToken(token);
  if (!stored) {
    res.status(404).json({ ok: false, error: "CALL_NOT_FOUND" });
    return null;
  }
  let input: unknown;
  try {
    input = JSON.parse((req.body as Buffer).toString("utf8") || "{}");
  } catch {
    res.status(400).json({ ok: false, error: "INVALID_JSON" });
    return null;
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    res.status(422).json({ ok: false, error: "INVALID_PARAMETERS" });
    return null;
  }
  // un tool dopo l'esito (es. un'occupazione dettata a fine chiamata) rinvia il riaggancio di sicurezza
  await extendHangupGrace(stored.callControlId);
  return { call: await resolveCall(stored), input: input as Obj };
}

const invalid = (res: Response) => res.status(422).json({ ok: false, error: "INVALID_PARAMETERS" });
const speak = (res: Response, ok: boolean, message: string, extra: Obj = {}) => res.json({ ok, message, ...extra });
const actorOf = (c: ToolCall): Actor => ({ userId: c.userId, role: "gestore", channel: "voice" });

async function auditTool(c: ToolCall, type: string, entityType: string, entityId: string | null, payload: Obj): Promise<void> {
  await db.insert(schema.eventsAudit).values({
    type,
    entityType,
    entityId,
    actorUserId: c.userId,
    actorRole: "gestore",
    payload: { callControlId: c.callControlId, ...payload },
    operationId: c.operation.operationId,
  });
}

/* ───────────────────────── Variabili dinamiche ───────────────────────── */

export const norm = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Nome detto a voce -> elementi della lista: prima il nome uguale (senza maiuscole, accenti e punteggiatura), poi quelli
 * che contengono quanto detto. Mai il verso opposto: «Campo 10» non è «Campo 1». Più di un risultato = ambiguo.
 */
export function matchByName<T extends { name: string }>(list: T[], spoken: string): T[] {
  const wanted = norm(spoken);
  if (!wanted) return [];
  const exact = list.filter((f) => norm(f.name) === wanted);
  if (exact.length > 0) return exact;
  return list.filter((f) => ` ${norm(f.name)} `.includes(` ${wanted} `));
}

/**
 * ONE resolution for a field named by voice or typed: the name is looked up among ALL the active fields of the
 * structure first; it counts only if the unique hit is inside `pool` (the fields somebody still wants). A unique hit
 * outside the pool is an `outsider`: a real field nobody asked about, never to be recorded as free.
 */
export async function resolveNamedField<T extends { fieldId: string }>(
  structureId: string,
  pool: T[],
  spoken: string | undefined,
): Promise<{ named: Array<{ id: string; name: string }>; hit?: T; outsider: boolean }> {
  if (!spoken?.trim()) return { named: [], outsider: false };
  const active = await db
    .select({ id: schema.fields.id, name: schema.fields.name })
    .from(schema.fields)
    .where(and(eq(schema.fields.structureId, structureId), eq(schema.fields.status, "active")));
  const named = matchByName(active, spoken);
  const hit = named.length === 1 ? pool.find((p) => p.fieldId === named[0]!.id) : undefined;
  return { named, hit, outsider: named.length === 1 && !hit };
}

/**
 * The fields a check call is about: the wanted candidates, or the live ones when nobody wants any (the same pool
 * `answerCheck` uses). Null when the check is not open.
 */
export async function checkPoolOf(checkId: string) {
  const [check] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId)).limit(1);
  if (!check || check.status !== "CHECKING") return null;
  return db.transaction(async (tx) => {
    const live = await liveCandidates(tx, check);
    const wanted = await wantedCandidates(tx, check, live);
    return { check, live, pool: wanted.length > 0 ? wanted : live };
  });
}

/** Campi (solo nomi) della struttura della chiamata, per il match dei nomi. Nessun dato di giocatori. */
export async function structureVariables(callControlId: string, existing: Record<string, string>): Promise<Record<string, string>> {
  const ctx = await getVoiceContext(callControlId);
  let ids = ctx?.structureIds ?? [];
  if (ctx?.outboxId) {
    const [row] = await db.select({ s: schema.notificationsOutbox.structureId }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, ctx.outboxId)).limit(1);
    if (row?.s) ids = [row.s];
  }
  if (ids.length === 0) return {};
  const structures = await db.select({ id: schema.structures.id, name: schema.structures.name }).from(schema.structures).where(inArray(schema.structures.id, ids));
  const fields = await db
    .select({ name: schema.fields.name })
    .from(schema.fields)
    .where(and(inArray(schema.fields.structureId, ids), eq(schema.fields.status, "active")));
  // a check call lists the wanted candidates of its check only (wanted, else live): never every field of every format
  let checkPool: string[] | undefined;
  if (ctx?.outboxId) {
    const [ob] = await db.select({ p: schema.notificationsOutbox.payload }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, ctx.outboxId)).limit(1);
    const checkId = (ob?.p as { checkId?: string } | null)?.checkId;
    if (checkId) checkPool = (await checkPoolOf(checkId))?.pool.map((c) => c.name) ?? [];
  }
  const out: Record<string, string> = { fields_list: (checkPool ?? fields.map((f) => f.name)).join(", ") };
  if (!existing.structure_name && structures.length === 1) out.structure_name = structures[0]!.name;
  return out;
}

/* ───────────────────────── report-conflict ───────────────────────── */

const REASONS = ["already_busy", "closure", "other"] as const;

async function reportConflictTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { reason, details } = input;
  if (!REASONS.includes(reason as (typeof REASONS)[number]) || (details != null && (typeof details !== "string" || details.length > 1000))) return invalid(res);

  if (call.kind !== "booking.notice" || !call.bookingId) {
    return res.status(409).json({ ok: false, error: "NOT_A_BOOKING_NOTICE_CALL", message: "Questa chiamata non riguarda una prenotazione da segnalare." });
  }
  const [booking] = await db.select({ id: schema.bookings.id, code: schema.bookings.code, structureId: schema.bookings.structureId }).from(schema.bookings).where(eq(schema.bookings.id, call.bookingId)).limit(1);
  if (!booking || (call.structureIds.length > 0 && !call.structureIds.includes(booking.structureId))) {
    return res.status(404).json({ ok: false, error: "BOOKING_NOT_FOUND", message: "Non trovo la prenotazione." });
  }

  const result = await runInOperation(call.operation, async () => {
    const r = await domainCommands.reportConflict({
      bookingId: booking.id,
      reason: reason as (typeof REASONS)[number],
      details: typeof details === "string" && details.trim() ? details.trim() : undefined,
      actor: actorOf(call),
      idempotencyKey: `voice:${call.callControlId}:conflict`,
    });
    await auditTool(call, "voice.tool.report_conflict", "booking", booking.id, { reason, status: r.status });
    return r;
  });

  if (result.status === "applied") await scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
  if (result.status === "applied" || result.status === "duplicate") {
    return speak(res, true, `Segnalazione ricevuta. ${brand.agentName} avvisa il giocatore.`, { duplicate: result.status === "duplicate" });
  }
  return speak(res, false, "Non riesco a registrare la segnalazione per questa prenotazione.", { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
}

/* ───────────────────────── record-external-event ───────────────────────── */

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const pad = (s: string) => (s.length === 4 ? `0${s}` : s);

function intervalOf(date: string, from: string, to: string, tz: string): { start: Date; end: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !HHMM.test(from) || !HHMM.test(to)) return null;
  const d = parseYMD(date);
  const probe = new Date(Date.UTC(d.year, d.month - 1, d.day));
  if (probe.getUTCFullYear() !== d.year || probe.getUTCMonth() + 1 !== d.month || probe.getUTCDate() !== d.day) return null;
  const f = parseHHMM(from);
  const t = parseHHMM(to);
  const fm = f.hour * 60 + f.minute;
  const tm = t.hour * 60 + t.minute;
  if (fm === tm) return null;
  const endDay = tm < fm ? addDays(d, 1) : d; // 23:00-01:00 attraversa la mezzanotte
  return {
    start: localToUtc(d.year, d.month, d.day, f.hour, f.minute, tz),
    end: localToUtc(endDay.year, endDay.month, endDay.day, t.hour, t.minute, tz),
  };
}

async function recordExternalEventTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { field_name, field_id, date, from, to, note } = input;
  const optStr = (v: unknown, max: number) => v == null || (typeof v === "string" && v.length <= max);
  if (typeof date !== "string" || typeof from !== "string" || typeof to !== "string" || !optStr(field_name, 200) || !optStr(field_id, 64) || !optStr(note, 1000)) return invalid(res);
  if (call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }

  const fields = await db
    .select({ id: schema.fields.id, name: schema.fields.name, structureId: schema.fields.structureId, tz: schema.structures.timezone })
    .from(schema.fields)
    .innerJoin(schema.structures, eq(schema.structures.id, schema.fields.structureId))
    .where(and(inArray(schema.fields.structureId, call.structureIds), eq(schema.fields.status, "active")));

  let match: (typeof fields)[number] | undefined;
  if (typeof field_id === "string" && field_id) {
    match = fields.find((f) => f.id === field_id);
  } else if (typeof field_name === "string" && field_name.trim()) {
    const hits = matchByName(fields, field_name);
    if (hits.length > 1) {
      return speak(res, false, `Quale campo intendi? ${hits.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: hits.map((f) => f.name) });
    }
    match = hits[0];
  } else if (fields.length === 1) {
    match = fields[0];
  } else {
    return speak(res, false, `Quale campo intendi? ${fields.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: fields.map((f) => f.name) });
  }
  if (!match) {
    return speak(res, false, `Non trovo quel campo. I campi sono: ${fields.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: fields.map((f) => f.name) });
  }

  const iv = intervalOf(date, pad(from), pad(to), match.tz);
  if (!iv) return invalid(res);

  const result = await runInOperation(call.operation, async () => {
    const r = await recordExternalEvent({
      structureId: match.structureId,
      fieldId: match.id,
      from: iv.start,
      to: iv.end,
      note: typeof note === "string" && note.trim() ? note.trim() : undefined,
      actor: actorOf(call),
      idempotencyKey: `voice:${call.callControlId}:ext:${date}T${pad(from)}-${pad(to)}:${match.id}`,
    });
    await auditTool(call, "voice.tool.record_external_event", "field", match.id, { date, from, to, status: r.status });
    return r;
  });

  if (result.status === "applied" || result.status === "duplicate") {
    const base = `Perfetto, ho segnato ${match.name} occupato ${formatSlot(iv.start, iv.end)}.`;
    const conflicts = result.conflictBookingIds?.length ? ` In quell'orario c'era una prenotazione: ${brand.agentName} avvisa il giocatore.` : "";
    return speak(res, true, base + conflicts, { duplicate: result.status === "duplicate", conflicts: result.conflictBookingIds?.length ?? 0 });
  }
  return speak(res, false, "Non riesco a registrare questa occupazione.", { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
}

export function registerAssistantTools(router: Router): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      console.error("[assistant] tool failed:", (e as Error).message);
      if (!res.headersSent) res.status(500).json({ ok: false, error: "COMMAND_FAILED" });
    });
  };
  router.post("/tools/report-conflict", raw, wrap(reportConflictTool));
  router.post("/tools/record-external-event", raw, wrap(recordExternalEventTool));
}
