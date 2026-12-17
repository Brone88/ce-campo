/**
 * Tool vocali del gestore aggiunti dal Trello #136 (D63), in qualsiasi chiamata con un gestore:
 *  - release-events: libera un'occupazione o riapre una chiusura (anche «da questa in poi»), come `remove_external_event` in chat;
 *  - structure-notice: pubblica o toglie un avviso della struttura o di un campo;
 *  - request-move: chiede al giocatore di spostare una prenotazione;
 *  - answer-pending-check: risponde a un'altra verifica in attesa.
 * La prima chiamata non scrive mai: risponde `needs_confirmation` e tiene la proposta nel contesto della chiamata (10 minuti);
 * `confirm: true` vale solo con gli stessi dati. Mai nomi, codici o telefoni dei giocatori nei messaggi.
 */
import { createHash } from "node:crypto";
import type { Request, RequestHandler, Response, Router } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { CONFIRM_GRACE_MS, extendHangupGrace } from "../../channels/voice-hangup";
import { flagOf, spokenBooking, spokenDayOf, spokenPeriod, spokenSlot, VOICE_MOVE, VOICE_NOTICE, VOICE_OVERWRITE, VOICE_PENDING_CHECK, VOICE_RELEASE } from "../../channels/voice-overwrite";
import { getVoiceContext, setVoiceContext, type VoiceContext } from "../../channels/voice-context";
import { formatPendingCheck } from "../../channels/voice-variables";
import { spoken as spokenTime } from "../../channels/voice-calendar";
import { type Actor } from "../../domain/commands";
import { MOVE_NOTE_MAX, requestMove } from "../../domain/change-requests";
import { NOTE_MAX, NOTE_MIN, activeStructureNotices, addStructureNotice, removeStructureNotice } from "../../domain/notes";
import { reopenClosure } from "../../domain/closure";
import { removeExternalEvent } from "../../domain/external";
import { matchByName } from "../../domain/names";
import { HHMM, intervalOf, localToUtc, pad, parseHHMM, parseYMD } from "../../domain/time";
import { findReleaseItems, type ReleaseItem } from "../../agent/release-items";
import { checkMoveRequest } from "../../agent/move-check";
import { moveTargetsOf, pendingChecks } from "../../agent/queries";
import { relevantNotices } from "../../agent/notices";
import { parseLocalIso } from "../../agent/format";
import { runInOperation } from "../../metering";
import type { ToolCall } from "./telnyx-tools";
import { answerCheckCore, AVAILABILITY } from "./voice-check-answer";

type Obj = Record<string, unknown>;

/** Gli aiuti di `telnyx-tools.ts` (passati, non importati: niente import circolare). */
export interface ToolKit {
  begin: (req: Request, res: Response) => Promise<{ call: ToolCall; input: Obj } | null>;
  speak: (res: Response, ok: boolean, message: string, extra?: Obj) => unknown;
  invalid: (res: Response) => unknown;
  actorOf: (c: ToolCall) => Actor;
  auditTool: (c: ToolCall, type: string, entityType: string, entityId: string | null, payload: Obj) => Promise<void>;
  resolveWriteField: (call: ToolCall, res: Response, field_name: unknown, field_id: unknown) => Promise<{ id: string; name: string; structureId: string; tz: string } | null>;
  freshWithin: (at: string | null | undefined, ms: number) => boolean;
  ttlMs: number;
  /** La prenotazione scelta con find-booking, se fresca. */
  selectedBookingOf: (vc: VoiceContext | null) => string | null;
}

const hash = (text: string) => createHash("sha1").update(text.trim().toLowerCase().replace(/\s+/g, " ")).digest("hex").slice(0, 10);
const optStr = (v: unknown, max: number) => v == null || (typeof v === "string" && v.length <= max);
const optTime = (v: unknown) => v == null || v === "" || (typeof v === "string" && HHMM.test(v));
const isYmd = (v: unknown): v is string => typeof v === "string" && !!intervalOf(v, "00:00", "23:59", "Europe/Rome");
const weekdayOf = (d: Date, tz: string) => new Intl.DateTimeFormat("it-IT", { timeZone: tz, weekday: "long" }).format(d);
const rangeOf = (start: Date, end: Date, tz: string) => `dalle ${spokenTime(start, tz)} alle ${spokenTime(end, tz, true)}`;

export function registerGestoreTools(router: Router, kit: ToolKit, raw: RequestHandler, wrap: (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => void): void {
  const { speak, invalid } = kit;
  const clarify = (res: Response, message: string, extra: Obj = {}) => speak(res, false, message, { needs_clarification: true, ...extra });

  /** Auth, corpo, chiamata del gestore e struttura riconosciuta (409 / 403 come gli altri tool). */
  async function gate(req: Request, res: Response) {
    const ctx = await kit.begin(req, res);
    if (!ctx) return null;
    if (ctx.call.recipientRole === "player") {
      res.status(409).json({ ok: false, error: "NOT_A_GESTORE_CALL", message: "Questa chiamata non riguarda la struttura." });
      return null;
    }
    if (ctx.call.structureIds.length === 0) {
      res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
      return null;
    }
    return ctx;
  }
  const structuresOf = (call: ToolCall) =>
    db.select({ id: schema.structures.id, name: schema.structures.name, tz: schema.structures.timezone }).from(schema.structures).where(inArray(schema.structures.id, call.structureIds));
  const activeFieldsOf = (call: ToolCall) =>
    db
      .select({ id: schema.fields.id, name: schema.fields.name, structureId: schema.fields.structureId, footballType: schema.fields.footballType })
      .from(schema.fields)
      .where(and(inArray(schema.fields.structureId, call.structureIds), eq(schema.fields.status, "active")));
  const fresh = (p: { key: string; at: string } | null | undefined, key: string) => !!p && p.key === key && kit.freshWithin(p.at, kit.ttlMs);
  /** La domanda e' aperta: il riaggancio di sicurezza (se armato) si allunga. */
  const asked = async (call: ToolCall, vc: VoiceContext | null) => {
    if (vc?.hangupNotBefore) await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
  };

  /* ───────────────────────── release-events ───────────────────────── */

  wrap0("release-events", async (req, res) => {
    const ctx = await gate(req, res);
    if (!ctx) return;
    const { call, input } = ctx;
    const { date, from_time, field_name, series } = input;
    const confirmFlag = flagOf(input.confirm);
    if (confirmFlag === undefined || !isYmd(date) || !optTime(from_time) || !optStr(field_name, 200) || !(series == null || series === "" || series === "one" || series === "from")) return invalid(res);
    const wantSeries = series === "from" ? "from" : series === "one" ? "one" : undefined;

    let fieldId: string | undefined;
    if (typeof field_name === "string" && field_name.trim()) {
      const hits = matchByName(await activeFieldsOf(call), field_name);
      if (hits.length !== 1) {
        const names = (hits.length > 1 ? hits : await activeFieldsOf(call)).map((f) => f.name);
        return clarify(res, hits.length > 1 ? `Quale campo intendi? ${names.join(", ")}.` : `Non trovo quel campo. I campi sono: ${names.join(", ")}.`, { options: names });
      }
      fieldId = hits[0]!.id;
    }
    const tzOf = new Map((await structuresOf(call)).map((s) => [s.id, s.tz]));
    let items = await findReleaseItems({ structureIds: call.structureIds, now: new Date(), date, fieldId, series: wantSeries });
    if (typeof from_time === "string" && from_time) {
      const hm = parseHHMM(from_time);
      const d = parseYMD(date);
      items = items.filter((it) => {
        const at = localToUtc(d.year, d.month, d.day, hm.hour, hm.minute, tzOf.get(it.ev.structureId) ?? "Europe/Rome").getTime();
        return it.ev.startAt.getTime() <= at && at < it.ev.endAt.getTime();
      });
    }
    if (items.length === 0) return speak(res, false, VOICE_RELEASE.none, { error: "NONE_FOUND" });
    const tz = (it: ReleaseItem) => tzOf.get(it.ev.structureId) ?? "Europe/Rome";
    const label = (it: ReleaseItem) => (it.kind === "event" ? spokenBooking({ fieldName: it.ev.fieldName, startAt: it.ev.startAt, endAt: it.ev.endAt }, tz(it)) : `tutta la struttura, ${spokenSlot(it.ev.startAt, it.ev.endAt, tz(it))}`);
    if (items.length > 1) {
      if (items.length > 3) return clarify(res, VOICE_RELEASE.tooMany(items.length));
      return clarify(res, VOICE_RELEASE.which(items.map(label)), { options: items.map(label) });
    }
    const it = items[0]!;
    const seriesId = it.kind === "closure" ? it.seriesId : it.ev.seriesId;
    const zone = tz(it);
    if (seriesId && !wantSeries) return clarify(res, VOICE_RELEASE.oneOrSeries(spokenDayOf(it.ev.startAt, zone)));
    const fromSeries = wantSeries === "from" && !!seriesId;
    const closed = it.kind === "closure" || it.ev.kind === "closed";
    const key = `release:${it.kind === "event" ? it.ev.id : `${it.ev.structureId}:${it.ev.startAt.toISOString()}:${it.ev.endAt.toISOString()}`}:${fromSeries ? "from" : "one"}`;

    // frasi: un evento, una ricorrenza da una data in poi, una chiusura di tutta la struttura
    const fromDay = spokenDayOf(it.ev.startAt, zone);
    const slotText = rangeOf(it.ev.startAt, it.ev.endAt, zone);
    const whole = it.kind === "closure" && it.wholeDay;
    const when = whole ? fromDay : `${fromDay} ${slotText}`;
    const seriesWhat = `${it.kind === "event" ? it.ev.fieldName : "la struttura"}, ogni ${weekdayOf(it.ev.startAt, zone)} ${slotText}`;
    const oneWhat = label(it);
    const question = fromSeries ? VOICE_RELEASE.questionSeries(seriesWhat, fromDay, closed) : it.kind === "closure" ? VOICE_RELEASE.questionStructure(when) : VOICE_RELEASE.questionOne(oneWhat, closed);

    const vc = await getVoiceContext(call.callControlId);
    if (!(confirmFlag && fresh(vc?.pendingRelease, key))) {
      await setVoiceContext(call.callControlId, { pendingRelease: { key, at: new Date().toISOString() } });
      await asked(call, vc);
      return speak(res, false, question, { needs_confirmation: true });
    }

    const result = await runInOperation(call.operation, async () => {
      const actor = kit.actorOf(call);
      const r =
        it.kind === "event"
          ? await removeExternalEvent(it.ev.id, actor, { open: true, ...(fromSeries ? { series: "from" as const } : {}) })
          : await reopenClosure({ structureId: it.ev.structureId, ranges: [{ from: it.ev.startAt, to: it.ev.endAt }], actor, open: true, ...(fromSeries && seriesId ? { series: "from" as const, seriesId } : {}) });
      await kit.auditTool(call, "voice.tool.release_events", it.kind === "event" ? "field" : "structure", it.kind === "event" ? it.ev.fieldId : it.ev.structureId, { date, kind: it.kind, series: fromSeries ? "from" : "one", status: r.status });
      return r;
    });
    if (result.status !== "applied" && result.status !== "duplicate") return speak(res, false, VOICE_RELEASE.failed, { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
    await setVoiceContext(call.callControlId, { pendingRelease: null });
    await extendHangupGrace(call.callControlId);
    const message = fromSeries ? VOICE_RELEASE.doneSeries(seriesWhat, fromDay) : it.kind === "closure" ? VOICE_RELEASE.doneStructure(when) : VOICE_RELEASE.doneOne(oneWhat);
    return speak(res, true, message, { duplicate: result.status === "duplicate" });
  });

  /* ───────────────────────── structure-notice ───────────────────────── */

  wrap0("structure-notice", async (req, res) => {
    const ctx = await gate(req, res);
    if (!ctx) return;
    const { call, input } = ctx;
    const { action, text, field_name, starts_at, ends_at } = input;
    const confirmFlag = flagOf(input.confirm);
    const wholeFlag = flagOf(input.whole_structure);
    if (confirmFlag === undefined || wholeFlag === undefined || (action !== "add" && action !== "remove") || !optStr(text, 1000) || !optStr(field_name, 200) || !optStr(starts_at, 40) || !optStr(ends_at, 40)) return invalid(res);
    const vc = await getVoiceContext(call.callControlId);
    const structs = await structuresOf(call);
    const multi = structs.length > 1;
    const structName = new Map(structs.map((s) => [s.id, s.name]));
    const target = (structureId: string, fieldName: string | null) => `${multi ? `${structName.get(structureId) ?? ""} · ` : ""}${fieldName ?? "tutta la struttura"}`;

    if (action === "add") {
      const said = Array.from(typeof text === "string" ? text.trim() : "");
      if (said.length < NOTE_MIN) return clarify(res, VOICE_NOTICE.tooShort);
      if (said.length > NOTE_MAX) return clarify(res, VOICE_NOTICE.tooLong);
      const body = said.join("");
      // periodo del problema (facoltativo): entrambi o nessuno, fine dopo l'inizio e non passata (Trello #145)
      const hasFrom = typeof starts_at === "string" && starts_at.trim() !== "";
      const hasTo = typeof ends_at === "string" && ends_at.trim() !== "";
      const startsAt = hasFrom ? parseLocalIso(starts_at as string) : null;
      const endsAt = hasTo ? parseLocalIso(ends_at as string) : null;
      if (hasFrom !== hasTo || (hasFrom && !startsAt) || (hasTo && !endsAt) || (startsAt && endsAt && endsAt <= startsAt)) return clarify(res, VOICE_NOTICE.badPeriod);
      if (endsAt && endsAt.getTime() <= Date.now()) return clarify(res, VOICE_NOTICE.pastPeriod);
      const fields = await activeFieldsOf(call);
      let fieldId: string | null = null;
      let structureId: string;
      let fieldLabel: string | null = null;
      if (typeof field_name === "string" && field_name.trim()) {
        const f = await kit.resolveWriteField(call, res, field_name, undefined);
        if (!f) return;
        fieldId = f.id;
        structureId = f.structureId;
        fieldLabel = f.name;
      } else if (wholeFlag || fields.length <= 1) {
        // tutta la struttura: con una sola struttura e' chiaro, con piu' strutture si chiede quale
        if (structs.length !== 1) return clarify(res, `Per quale struttura? ${structs.map((s) => s.name).join(", ")}.`, { options: structs.map((s) => s.name) });
        structureId = structs[0]!.id;
      } else {
        return clarify(res, VOICE_NOTICE.whichTarget);
      }
      const spokenTarget = target(structureId, fieldLabel);
      const zone = structs.find((s) => s.id === structureId)?.tz ?? "Europe/Rome";
      const existing = (await activeStructureNotices([structureId])).get(structureId) ?? [];
      const sameTime = (n: { startsAt: string | null; endsAt: string | null }) => (n.startsAt ? new Date(n.startsAt).getTime() : null) === (startsAt?.getTime() ?? null) && (n.endsAt ? new Date(n.endsAt).getTime() : null) === (endsAt?.getTime() ?? null);
      if (existing.some((n) => n.fieldId === fieldId && n.text.trim().toLowerCase() === body.toLowerCase() && sameTime(n))) return speak(res, false, VOICE_NOTICE.duplicate, { error: "DUPLICATE_NOTICE" });
      const key = `notice-add:${structureId}:${fieldId ?? "-"}:${hash(body)}${startsAt && endsAt ? `:${startsAt.getTime()}-${endsAt.getTime()}` : ""}`;
      if (!(confirmFlag && fresh(vc?.pendingNotice, key))) {
        await setVoiceContext(call.callControlId, { pendingNotice: { key, at: new Date().toISOString() } });
        await asked(call, vc);
        return speak(res, false, VOICE_NOTICE.addQuestion(body, spokenTarget, startsAt && endsAt ? spokenPeriod(startsAt, endsAt, zone) : undefined), { needs_confirmation: true });
      }
      const result = await runInOperation(call.operation, async () => {
        const r = await addStructureNotice({ structureId, fieldId, text: body, startsAt, endsAt, actor: kit.actorOf(call), idempotencyKey: `voice:${call.callControlId}:notice:${hash(key + vc!.pendingNotice!.at)}` });
        await kit.auditTool(call, "voice.tool.structure_notice", "structure", structureId, { action, fieldId, status: r.status, startsAt: startsAt?.toISOString() ?? null, endsAt: endsAt?.toISOString() ?? null });
        return r;
      });
      if (result.status !== "applied" && result.status !== "duplicate") return speak(res, false, VOICE_NOTICE.failed, { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
      await setVoiceContext(call.callControlId, { pendingNotice: null });
      await extendHangupGrace(call.callControlId);
      return speak(res, true, VOICE_NOTICE.addDone(spokenTarget), { duplicate: result.status === "duplicate" });
    }

    // remove
    const byStructure = await activeStructureNotices(call.structureIds);
    const all = structs.flatMap((s) => relevantNotices(byStructure.get(s.id), null).map((n) => ({ ...n, structureId: s.id })));
    if (all.length === 0) return speak(res, false, VOICE_NOTICE.none, { error: "NO_NOTICES" });
    let found = all;
    if (typeof field_name === "string" && field_name.trim()) {
      const f = await kit.resolveWriteField(call, res, field_name, undefined);
      if (!f) return;
      found = found.filter((n) => n.fieldId === f.id);
    }
    const words = (typeof text === "string" ? text : "").toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    if (words.length > 0) found = found.filter((n) => words.every((w) => `${n.text} ${n.fieldName ?? ""}`.toLowerCase().includes(w)));
    const filtered = found.length !== all.length || words.length > 0 || (typeof field_name === "string" && !!field_name.trim());
    if (found.length !== 1 && !(!filtered && all.length === 1)) {
      const list = found.length > 1 ? found : all;
      const options = list.map((n) => `${target(n.structureId, n.fieldName)}: ${n.text}`);
      return clarify(res, VOICE_NOTICE.which(options), { options });
    }
    const n = found[0]!;
    const key = `notice-rm:${n.id}`;
    if (!(confirmFlag && fresh(vc?.pendingNotice, key))) {
      await setVoiceContext(call.callControlId, { pendingNotice: { key, at: new Date().toISOString(), noticeId: n.id } });
      await asked(call, vc);
      return speak(res, false, VOICE_NOTICE.removeQuestion(n.text, target(n.structureId, n.fieldName)), { needs_confirmation: true });
    }
    const result = await runInOperation(call.operation, async () => {
      const r = await removeStructureNotice({ noticeId: n.id, actor: kit.actorOf(call) });
      await kit.auditTool(call, "voice.tool.structure_notice", "structure", n.structureId, { action, fieldId: n.fieldId, status: r.status });
      return r;
    });
    if (result.status !== "applied" && result.status !== "duplicate") return speak(res, false, VOICE_NOTICE.failed, { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
    await setVoiceContext(call.callControlId, { pendingNotice: null });
    await extendHangupGrace(call.callControlId);
    return speak(res, true, VOICE_NOTICE.removeDone, { duplicate: result.status === "duplicate" });
  });

  /* ───────────────────────── request-move ───────────────────────── */

  wrap0("request-move", async (req, res) => {
    const ctx = await gate(req, res);
    if (!ctx) return;
    const { call, input } = ctx;
    const { date, from_time, field_name, on_decline, note } = input;
    const confirmFlag = flagOf(input.confirm);
    if (confirmFlag === undefined || !isYmd(date) || typeof from_time !== "string" || !HHMM.test(from_time) || !optStr(field_name, 200) || !(on_decline == null || on_decline === "" || on_decline === "keep" || on_decline === "cancel") || !(note == null || typeof note === "string")) {
      return invalid(res);
    }
    // la prenotazione: quella trovata da find-booking (vince), altrimenti quella dell'avviso; mai un id dal modello
    const vc = await getVoiceContext(call.callControlId);
    // l'avviso della chiamata vale solo se find-booking non e' mai stato usato: dopo, senza scelta valida si chiede
    const bookingId = kit.selectedBookingOf(vc) ?? (call.kind === "booking.notice" && !vc?.findBookingUsedAt ? call.bookingId : null);
    if (!bookingId) return clarify(res, VOICE_MOVE.needBooking, { error: "BOOKING_NOT_SELECTED" });
    const [b] = await db
      .select({ id: schema.bookings.id, structureId: schema.bookings.structureId, status: schema.bookings.status, startAt: schema.bookings.startAt, endAt: schema.bookings.endAt })
      .from(schema.bookings)
      .where(eq(schema.bookings.id, bookingId))
      .limit(1);
    if (!b || !call.structureIds.includes(b.structureId)) return res.status(404).json({ ok: false, error: "BOOKING_NOT_FOUND", message: "Non trovo la prenotazione." });
    const info = await moveTargetsOf(b.id);
    if (!info) return res.status(404).json({ ok: false, error: "BOOKING_NOT_FOUND", message: "Non trovo la prenotazione." });
    const targetNames = info.targets.map((f) => f.name);

    let fieldId: string | undefined;
    if (typeof field_name === "string" && field_name.trim()) {
      const hits = matchByName(info.targets, field_name);
      if (hits.length !== 1) return clarify(res, VOICE_MOVE.invalidField(targetNames), { options: targetNames });
      fieldId = hits[0]!.id;
    }
    const chk = await checkMoveRequest(b, { date, time: from_time, fieldId });
    switch (chk.status) {
      case "booking_not_active":
        return speak(res, false, VOICE_MOVE.notActive, { error: "BOOKING_NOT_ACTIVE" });
      case "no_player":
        return speak(res, false, VOICE_MOVE.noPlayer, { error: "NO_PLAYER" });
      case "request_pending":
        return speak(res, false, VOICE_MOVE.alreadyPending, { error: "REQUEST_PENDING" });
      case "invalid_date_time":
        return clarify(res, VOICE_MOVE.missingSlot);
      case "start_in_past":
        return clarify(res, VOICE_MOVE.inPast);
      case "start_not_aligned":
        return clarify(res, VOICE_MOVE.notHalfHour);
      case "outside_hours": {
        const say = (hhmm: string, end = false) => {
          const { hour, minute } = parseHHMM(hhmm);
          if (end && hour === 0 && minute === 0) return "24";
          return minute === 0 ? String(hour) : `${hour}:${String(minute).padStart(2, "0")}`;
        };
        return clarify(res, VOICE_MOVE.outsideHours(say(chk.times.openingTime), say(chk.times.closingTime, true)));
      }
      case "same_slot":
        return clarify(res, VOICE_MOVE.sameSlot);
      case "invalid_field":
        return clarify(res, VOICE_MOVE.invalidField(targetNames), { options: targetNames });
      case "not_found":
        return res.status(404).json({ ok: false, error: "BOOKING_NOT_FOUND", message: "Non trovo la prenotazione." });
    }
    // che cosa succede se il giocatore rifiuta lo dice il gestore, mai il modello
    if (on_decline !== "keep" && on_decline !== "cancel") return clarify(res, VOICE_MOVE.onDecline);
    const { start, toFieldId, target } = chk;
    const text = typeof note === "string" ? Array.from(note.trim()).slice(0, MOVE_NOTE_MAX).join("") : "";
    const [st] = await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, b.structureId));
    const tz = st?.tz ?? "Europe/Rome";
    const end = new Date(start.getTime() + (b.endAt.getTime() - b.startAt.getTime()));
    const newField = toFieldId !== info.fieldId ? target.name : null;
    const key = `move:${b.id}:${start.toISOString()}:${toFieldId}:${on_decline}:${hash(text)}`;
    if (!(confirmFlag && fresh(vc?.pendingMove, key))) {
      await setVoiceContext(call.callControlId, { pendingMove: { key, at: new Date().toISOString() } });
      await asked(call, vc);
      return speak(res, false, VOICE_MOVE.question(spokenBooking({ fieldName: info.fromFieldName, startAt: b.startAt, endAt: b.endAt }, tz), spokenSlot(start, end, tz), newField, on_decline), { needs_confirmation: true });
    }
    const result = await runInOperation(call.operation, async () => {
      const r = await requestMove({
        bookingId: b.id,
        startAt: start,
        ...(newField ? { fieldId: toFieldId } : {}),
        ...(text ? { note: text } : {}),
        onDecline: on_decline,
        actor: kit.actorOf(call),
        idempotencyKey: `voice:${call.callControlId}:move-req:${b.id}:${start.toISOString()}:${toFieldId}`,
      });
      await kit.auditTool(call, "voice.tool.request_move", "booking", b.id, { status: r.status, onDecline: on_decline, otherField: !!newField });
      return r;
    });
    if (result.status === "requested" || result.status === "duplicate") {
      await setVoiceContext(call.callControlId, { pendingMove: null });
      await extendHangupGrace(call.callControlId);
      return speak(res, true, VOICE_MOVE.sent, { duplicate: result.status === "duplicate" });
    }
    if (result.status === "slot_not_free") return clarify(res, VOICE_MOVE.slotTaken);
    if (result.status === "request_pending") return speak(res, false, VOICE_MOVE.alreadyPending, { error: "REQUEST_PENDING" });
    return speak(res, false, VOICE_MOVE.failed, { error: result.status.toUpperCase() });
  });

  /* ───────────────────────── answer-pending-check ───────────────────────── */

  wrap0("answer-pending-check", async (req, res) => {
    const ctx = await gate(req, res);
    if (!ctx) return;
    const { call, input } = ctx;
    const { date, from_time, availability, busy_from, busy_to, field_name, price_eur } = input;
    const confirmFlag = flagOf(input.confirm);
    const skipFlag = flagOf(input.skip_booked);
    const freeAll = flagOf(input.free_all_fields);
    const voiceReason = input.reason === "closure" || input.reason === "other" || input.reason === "maintenance" ? (input.reason as "closure" | "other" | "maintenance") : undefined;
    const voiceNote = typeof input.note === "string" ? input.note.trim().slice(0, 300).trim() : "";
    const ftRaw = input.football_type;
    const footballType = ftRaw == null || ftRaw === "" ? undefined : Number(typeof ftRaw === "string" ? ftRaw.trim() : ftRaw);
    const ftOk = footballType === undefined || (typeof ftRaw !== "boolean" && [5, 7, 8, 11].includes(footballType));
    const valid =
      confirmFlag !== undefined &&
      skipFlag !== undefined &&
      freeAll !== undefined &&
      ftOk &&
      isYmd(date) &&
      typeof from_time === "string" &&
      HHMM.test(from_time) &&
      AVAILABILITY.includes(availability as (typeof AVAILABILITY)[number]) &&
      optTime(busy_from) &&
      optTime(busy_to) &&
      !((busy_from == null || busy_from === "") !== (busy_to == null || busy_to === "")) &&
      optStr(field_name, 200) &&
      [input.free_from, input.free_to].every((v) => v == null || typeof v === "string") &&
      optStr(input.free_field_name, 200) &&
      price_eur == null;
    if (!valid) return invalid(res);

    // la verifica della chiamata (se c'e') non si risponde da qui
    let currentCheckId: string | undefined;
    if (call.outboxId) {
      const [row] = await db.select({ p: schema.notificationsOutbox.payload }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, call.outboxId)).limit(1);
      const cid = (row?.p as { checkId?: unknown } | null)?.checkId;
      currentCheckId = typeof cid === "string" ? cid : undefined;
    }
    const tzOf = new Map((await structuresOf(call)).map((s) => [s.id, s.tz]));
    const pending = await pendingChecks(call.structureIds);
    const hm = parseHHMM(from_time);
    const d = parseYMD(date);
    const atOf = (structureId: string) => localToUtc(d.year, d.month, d.day, hm.hour, hm.minute, tzOf.get(structureId) ?? "Europe/Rome").getTime();
    const there = pending.filter((c) => c.startAt.getTime() === atOf(c.structureId));
    const others = there.filter((c) => c.id !== currentCheckId);
    const rest = pending.filter((c) => c.id !== currentCheckId);
    if (others.length === 0) {
      if (there.length > 0) return speak(res, false, VOICE_PENDING_CHECK.sameAsCall, { error: "SAME_AS_CALL" });
      if (rest.length === 0) return speak(res, false, VOICE_PENDING_CHECK.none, { error: "NO_PENDING_CHECK" });
      return clarify(res, VOICE_PENDING_CHECK.noneThere(rest.slice(0, 3).map((c) => formatPendingCheck(c, tzOf.get(c.structureId)))));
    }
    let narrowed = others;
    if (others.length > 1) {
      const kindOf = (c: (typeof others)[number]) => `calcio a ${c.footballType}, ${c.structureName}`;
      const dayLabel = spokenDayOf(others[0]!.startAt, tzOf.get(others[0]!.structureId) ?? "Europe/Rome");
      if (footballType !== undefined) narrowed = narrowed.filter((c) => c.footballType === footballType);
      if (typeof field_name === "string" && field_name.trim() && narrowed.length > 0) {
        const fields = await activeFieldsOf(call);
        const keep = new Set<string>();
        for (const s of new Set(narrowed.map((c) => c.structureId))) {
          const hits = matchByName(fields.filter((f) => f.structureId === s), field_name);
          if (hits.length === 0) continue;
          const types = new Set(fields.filter((f) => hits.some((h) => h.id === f.id)).map((f) => f.footballType));
          for (const c of narrowed) if (c.structureId === s && types.has(c.footballType)) keep.add(c.id);
        }
        narrowed = narrowed.filter((c) => keep.has(c.id));
      }
      if (narrowed.length === 0) {
        const options = others.map(kindOf);
        return clarify(res, VOICE_PENDING_CHECK.noMatch(options), { options });
      }
      if (narrowed.length > 1) {
        const options = narrowed.map(kindOf);
        return clarify(res, VOICE_PENDING_CHECK.whichSame(dayLabel, options), { options });
      }
    }
    const check = narrowed[0]!;
    if (availability === "unknown") return speak(res, true, VOICE_OVERWRITE.declined);

    // la prima chiamata non scrive mai: si ripete cosa si risponde e si aspetta il sì (stessi dati, entro 10 minuti)
    const answerKey = `chkans:${check.id}:${availability}:${hash(JSON.stringify([busy_from ?? "", busy_to ?? "", field_name ?? "", input.free_from ?? "", input.free_to ?? "", input.free_field_name ?? "", freeAll, voiceReason ?? "", voiceNote]))}`;
    if (!((confirmFlag || skipFlag) && fresh((await getVoiceContext(call.callControlId))?.pendingCheckAnswer, answerKey))) {
      const tz = tzOf.get(check.structureId) ?? "Europe/Rome";
      const what = `calcio a ${check.footballType} ${spokenSlot(check.startAt, check.endAt, tz)}`;
      await setVoiceContext(call.callControlId, { pendingCheckAnswer: { key: answerKey, at: new Date().toISOString() } });
      await asked(call, await getVoiceContext(call.callControlId));
      return speak(res, false, availability === "available" ? VOICE_PENDING_CHECK.confirmAvailable(what) : VOICE_PENDING_CHECK.confirmUnavailable(what), { needs_confirmation: true });
    }

    const out = await answerCheckCore({
      callControlId: call.callControlId,
      checkId: check.id,
      op: call.operation,
      keyBase: `voice:${call.callControlId}:check:${check.id}`,
      pendingSlot: "pendingCheckOverwrite",
      availability: availability as "available" | "unavailable",
      input,
      confirmFlag,
      skipFlag,
      voiceReason,
      voiceNote,
    });
    if ("reply" in out) {
      // la verifica ha avuto risposta o e' scaduta nel frattempo
      if (out.reply.message === "Verifica non più attiva.") return speak(res, false, VOICE_PENDING_CHECK.notPending, { error: "NOT_PENDING" });
      return res.json(out.reply);
    }
    const done = out.done;
    await setVoiceContext(call.callControlId, { pendingCheckAnswer: null });
    let message = done.bookedMessage;
    if (done.answerTail) message = done.answerTail;
    if (done.freeMessage) message = message ? `${message} ${done.freeMessage}` : `Risposta registrata. ${done.freeMessage}`;
    await kit.auditTool(call, "voice.tool.answer_pending_check", "check", check.id, { availability, booked: !!done.bookedMessage });
    await extendHangupGrace(call.callControlId);
    return speak(res, true, message ?? "Risposta registrata. Nessuna prenotazione confermata.", { ...(done.intervalIgnored ? { interval_ignored: true } : {}) });
  });

  function wrap0(name: string, fn: (req: Request, res: Response) => Promise<unknown>) {
    router.post(`/tools/${name}`, raw, wrap(fn));
  }
}
