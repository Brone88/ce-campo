/**
 * Risposta della struttura a una verifica di disponibilita' al telefono (Trello #99, #103, #106): il nucleo di `record-structure-response`
 * (la verifica della chiamata) e di `answer-pending-check` (un'altra verifica in attesa, Trello #136). Le chiavi e la domanda di conferma
 * pendente sono parametri: ogni verifica ha le sue, la logica e' la stessa.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { bookingNoticeFor } from "../../channels/booking-notice";
import { requestBookingNotice } from "../../domain/arbitration";
import { CONFIRM_GRACE_MS, extendHangupGrace } from "../../channels/voice-hangup";
import { flagOf, pendingOverwriteFor, VOICE_OVERWRITE, type PendingSlot } from "../../channels/voice-overwrite";
import { getVoiceContext, setVoiceContext } from "../../channels/voice-context";
import { checkPoolOf } from "../../channels/voice-variables";
import { domainCommands } from "../../domain/commands";
import { previewCheckNo } from "../../domain/answer";
import { freeIsFull, resolveFreeInterval, type AlternativeResult } from "../../domain/checkAlternative";
import { liveCandidates } from "../../domain/slots";
import { matchByName } from "../../domain/names";
import { HHMM, intervalOf, pad } from "../../domain/time";
import { formatLabel } from "../../channels/templates";
import { runInOperation, type OperationContext } from "../../metering";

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

export const AVAILABILITY = ["available", "unavailable", "unknown"] as const;

/* ───────────── «No» con un altro orario libero (Trello #99) ───────────── */

const FREE_COPY = {
  field: (options: string[], from: string, to: string) => `Su quale campo è libero dalle ${from} alle ${to}? ${options.join(", ")}, oppure tutti?`,
  halfHour: "Gli orari vanno all'ora esatta o alla mezza. Da che ora a che ora è libero?",
  unclear: "Non ho capito l'orario. Da che ora a che ora è libero?",
  overlapBusy: "L'orario libero si sovrappone a quello occupato. Da che ora a che ora è libero?",
  covers: (from: string, to: string, reqFrom: string, reqTo: string) => `Dalle ${from} alle ${to} comprende l'orario che ti ho chiesto. Allora dalle ${reqFrom} alle ${reqTo} è libero, sì o no?`,
};
export const ask = (message: string, options?: string[]) => ({ ok: false, needs_clarification: true, message, ...(options ? { options } : {}) });
export const UNCLEAR_FREE = FREE_COPY.unclear;

export interface FreeResolved {
  fieldIds: string[];
  /** The names said back to the gestore; "all" for every field of the format. */
  fields: string[] | "all";
  from: Date;
  to: Date;
  fromText: string;
  toText: string;
  footballType: number;
}

/**
 * Whether the call carries a free interval. A field name or «tutti i campi» WITHOUT the times is ignored (treated as no free
 * slot: the field name goes nowhere), never answered with a request for times the gestore did not give.
 */
export const hasFreeParams = (i: Record<string, unknown>) => [i.free_from, i.free_to].some((v) => v != null && v !== "");

/**
 * The free interval of a «no» (Trello #99) turned into what `answerCheck` needs, or the clarification to read out.
 * The interval is on the check's day in the structure's timezone and must not touch the busy interval or cover the requested slot.
 */
export async function resolveFree(checkId: string, input: Record<string, unknown>, busy?: { from: Date; to: Date }): Promise<{ free: FreeResolved } | { reply: Record<string, unknown> }> {
  const [chk] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId));
  const [st] = chk ? await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, chk.structureId)) : [];
  if (!chk || !st) return { reply: ask(FREE_COPY.unclear) };
  const { free_from: ff, free_to: ft } = input;
  const given = (v: unknown): v is string => typeof v === "string" && v !== "";
  if (!given(ff) || !given(ft) || !HHMM.test(ff) || !HHMM.test(ft)) return { reply: ask(FREE_COPY.unclear) };
  const iv = resolveFreeInterval({ check: chk, tz: st.tz, fromText: ff, toText: ft, busy });
  if (!iv.ok) {
    if (iv.code === "half_hour") return { reply: ask(FREE_COPY.halfHour) };
    if (iv.code === "overlaps_busy") return { reply: ask(FREE_COPY.overlapBusy) };
    if (iv.code === "covers_slot") {
      const hm = new Intl.DateTimeFormat("it-IT", { timeZone: st.tz, hour: "2-digit", minute: "2-digit" });
      return { reply: ask(FREE_COPY.covers(pad(ff), pad(ft), hm.format(chk.startAt), hm.format(chk.endAt))) };
    }
    return { reply: ask(FREE_COPY.unclear) };
  }
  const { fromText, toText } = iv;
  const active = await db
    .select({ id: schema.fields.id, name: schema.fields.name, footballType: schema.fields.footballType })
    .from(schema.fields)
    .where(and(eq(schema.fields.structureId, chk.structureId), eq(schema.fields.status, "active")));
  const sameFormat = active.filter((f) => f.footballType === chk.footballType);
  const common = { from: iv.from, to: iv.to, fromText, toText, footballType: chk.footballType };
  if (flagOf(input.free_all_fields) === true) {
    if (sameFormat.length > 0) return { free: { ...common, fieldIds: sameFormat.map((f) => f.id), fields: "all" } };
  } else if (given(input.free_field_name)) {
    const r = await resolveNamedField(chk.structureId, active.map((f) => ({ fieldId: f.id, name: f.name })), input.free_field_name);
    if (r.hit) return { free: { ...common, fieldIds: [r.hit.fieldId], fields: [r.hit.name] } };
  } else if (sameFormat.length === 1) {
    return { free: { ...common, fieldIds: [sameFormat[0]!.id], fields: [sameFormat[0]!.name] } };
  }
  const options = [...sameFormat.map((f) => f.name), "tutti"];
  return { reply: ask(FREE_COPY.field(options.slice(0, -1), fromText, toText), options) };
}

/** What the gestore hears about the interval (without «Risposta registrata.»), and what is kept in the call result. */
export async function freeSentence(free: FreeResolved, alt: AlternativeResult | undefined): Promise<{ sentence: string; stored: { fields: string[] | "all"; from: string; to: string; opened: boolean } }> {
  const opened = alt?.opened ?? [];
  const stored = { fields: free.fields, from: free.fromText, to: free.toText, opened: opened.length > 0 };
  const what = free.fields === "all" ? "disponibili tutti i campi da " + (formatLabel({ footballType: free.footballType }) ?? "calcio") : "disponibile il " + free.fields[0];
  if (opened.length === 0) return { sentence: `Dalle ${free.fromText} alle ${free.toText} non c'era nulla da segnare disponibile.`, stored };
  // «tranne gli orari già occupati» only when bookings, busy times or closures cut the interval: what the opening hours and the clock leave out is not
  const full = await freeIsFull(free.fieldIds, free.from, free.to, opened);
  return { sentence: `Ho segnato ${what} dalle ${free.fromText} alle ${free.toText}${full ? "" : ", tranne gli orari già occupati"}.`, stored };
}

export const clarifyFieldReply = (options: string[]) => ({ ok: false, needs_clarification: true, message: `Quale campo è libero? ${options.join(", ")}.`, options });

/* ───────────── Il nucleo ───────────── */

export interface CheckAnswerParams {
  callControlId: string;
  checkId: string;
  op: OperationContext;
  /** Prefisso delle chiavi di idempotenza: `voice:<id>` (verifica della chiamata) o `voice:<id>:check:<checkId>` (un'altra verifica). */
  keyBase: string;
  /** Dove si tiene la domanda di conferma aperta: ogni tool ha la sua. */
  pendingSlot: PendingSlot;
  availability: "available" | "unavailable";
  input: Record<string, unknown>;
  confirmFlag: boolean;
  skipFlag: boolean;
  voiceReason?: "closure" | "other" | "maintenance";
  voiceNote: string;
}

export interface CheckAnswerDone {
  recordedField?: string;
  /** La frase che dice cosa e' successo alle prenotazioni coperte dalla «no». */
  answerTail?: string;
  intervalIgnored: boolean;
  freeStored?: Awaited<ReturnType<typeof freeSentence>>["stored"];
  freeMessage?: string;
  /** Il «si'» ha prenotato: la frase che lo dice. */
  bookedMessage?: string;
}

/**
 * Registra la risposta: `reply` = una risposta gia' pronta da leggere (chiarimento, domanda di conferma, verifica non piu' attiva),
 * altrimenti `done`. Puo' lanciare: il chiamante risponde 500.
 */
export async function answerCheckCore(p: CheckAnswerParams): Promise<{ reply: Record<string, unknown> } | { done: CheckAnswerDone }> {
  const { checkId, availability, input, callControlId } = p;
  const { field_name, busy_from, busy_to } = input;
  const done: CheckAnswerDone = { intervalIgnored: false };
  // a «sì» on a structure with several wanted fields of the format needs the field: resolved here, BEFORE
  // answerCheck. An unclear name still records the bare yes (the check waits for the field), then asks again
  // WITHOUT storing the call result, so the retry with the name is not blocked
  let fieldId: string | undefined;
  let clarify: string[] | undefined;
  if (availability === "available") {
    const open = await checkPoolOf(checkId);
    if (open) {
      const r = await resolveNamedField(open.check.structureId, open.pool, typeof field_name === "string" ? field_name : undefined);
      if (r.hit) done.recordedField = r.hit.name;
      if (open.pool.length >= 2) {
        // a real field nobody asked about: ask again BEFORE anything is recorded
        if (r.outsider) return { reply: clarifyFieldReply(open.pool.map((x) => x.name)) };
        if (r.hit) fieldId = r.hit.fieldId;
        else clarify = open.pool.map((x) => x.name);
      } else if (open.pool.length === 1) {
        // nothing is recorded as free for a wanted field the gestore did not name
        if (r.named.length > 0 && !r.hit) return { reply: clarifyFieldReply([open.pool[0]!.name]) };
        done.recordedField = open.pool[0]!.name;
        if (open.check.yesAt) fieldId = open.pool[0]!.fieldId;
      }
    }
  }
  const op = p.op;
  // «no, occupato» con l'intervallo (Trello #103): solo con `unavailable`, nel giorno della verifica e nel fuso della struttura
  let busy: { from: Date; to: Date } | undefined;
  if (availability === "unavailable" && typeof busy_from === "string" && busy_from && typeof busy_to === "string" && busy_to) {
    const [chk] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId));
    const [st] = chk ? await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, chk.structureId)) : [];
    const iv = chk && st ? intervalOf(new Intl.DateTimeFormat("en-CA", { timeZone: st.tz }).format(chk.startAt), pad(busy_from), pad(busy_to), st.tz) : null;
    if (!iv) return { reply: { ok: false, needs_clarification: true, message: VOICE_OVERWRITE.badInterval } };
    busy = { from: iv.start, to: iv.end };
    // piu di un campo ancora in gioco: vale solo lo slot della verifica (come in chat)
    if (chk && (await liveCandidates(db as never, chk)).length > 1) done.intervalIgnored = true;
  }
  // a free interval said with the «no» (Trello #99): resolved before anything is written
  let free: FreeResolved | undefined;
  if (availability === "unavailable" && hasFreeParams(input)) {
    const r = await resolveFree(checkId, input, busy);
    if ("reply" in r) return { reply: r.reply };
    free = r.free;
  }
  const noKey = `chk:${checkId}${busy ? `:${busy.from.toISOString()}:${busy.to.toISOString()}` : ""}${free ? `:free:${free.from.toISOString()}:${free.to.toISOString()}:${[...free.fieldIds].sort().join(",")}` : ""}`;
  const pending = availability === "unavailable" && (p.confirmFlag || p.skipFlag) ? pendingOverwriteFor(await getVoiceContext(callControlId), noKey, p.pendingSlot) : null;
  // la conferma («sì», confirm true) puo' non ripetere motivo e nota: valgono quelli della domanda
  const noReason = p.voiceReason ?? pending?.reason ?? (free ? ("other" as const) : undefined);
  const noNote = p.voiceReason ? p.voiceNote : (pending?.note ?? "");
  const actor = { userId: null, role: "system" as const, channel: "voice" as const };
  const answerNo = (token?: string, skip = false) =>
    runInOperation(op, () =>
      domainCommands.answerCheck({
        checkId,
        answer: availability === "available" ? "yes" : "no",
        ...(fieldId ? { fieldId } : {}),
        ...(busy ? { busyFrom: busy.from, busyTo: busy.to } : {}),
        ...(availability === "unavailable" && noReason ? { reason: noReason, ...(noNote ? { note: noNote } : {}) } : {}),
        ...(free ? { freeSlot: { fieldIds: free.fieldIds, from: free.from, to: free.to } } : {}),
        ...(availability === "unavailable" ? { requirePreview: true, ...(token ? { previewToken: token, skipBooked: skip } : {}) } : {}),
        actor,
        // a retraction after a bare «sì» in the same call is a different command than the «sì»
        idempotencyKey: availability === "available" ? p.keyBase : `${p.keyBase}:no`,
      }),
    );
  let result = await answerNo(pending?.token, p.skipFlag);
  // l'intervallo non tocca lo slot della verifica
  if (result.status === "rejected" && result.reason === "invalid_interval") return { reply: { ok: false, needs_clarification: true, message: VOICE_OVERWRITE.badInterval } };
  if (result.status === "rejected" && result.reason === "invalid_free_interval") return { reply: ask(FREE_COPY.unclear) };
  // l'intervallo copre prenotazioni: nulla e' scritto, il risultato della chiamata non e' registrato e non si aggancia; si elencano e si chiede
  if (result.status === "rejected" && (result.reason === "preview_required" || result.reason === "preview_changed")) {
    const pv = await previewCheckNo({ checkId, busyFrom: busy?.from, busyTo: busy?.to, actor });
    const list = pv.bookings ?? [];
    // le prenotazioni sono sparite nel frattempo: niente da annullare, si riprova con il codice dell'elenco vuoto
    if (pv.status === "applied" && list.length === 0) result = await answerNo(pv.previewToken, false);
    else if (pv.status === "applied") {
      const [chk] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId));
      const [st] = chk ? await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, chk.structureId)) : [];
      await setVoiceContext(callControlId, { [p.pendingSlot]: { key: noKey, token: pv.previewToken!, at: new Date().toISOString(), bookings: list.length, ...(noReason ? { reason: noReason } : {}), ...(noNote ? { note: noNote } : {}) } });
      if ((await getVoiceContext(callControlId))?.hangupNotBefore) await extendHangupGrace(callControlId, CONFIRM_GRACE_MS);
      return { reply: { ok: false, needs_confirmation: true, message: VOICE_OVERWRITE.question(list, st?.tz ?? "Europe/Rome", Boolean(pending)) } };
    }
    if (result.status === "rejected" && (result.reason === "preview_required" || result.reason === "preview_changed")) return { reply: { ok: false, message: "Verifica non più attiva." } };
  }
  if (result.status === "applied" && availability === "unavailable" && pending) {
    await setVoiceContext(callControlId, { [p.pendingSlot]: null });
    // la frase dice quello che e successo, non quello che la domanda elencava
    const kept = result.skippedBookingIds?.length ?? 0;
    const n = result.conflictBookingIds?.length ?? 0;
    if (kept > 0) done.answerTail = VOICE_OVERWRITE.partialCheck(kept);
    else if (n > 0) done.answerTail = `Risposta registrata.${VOICE_OVERWRITE.cancelledTail(n)}`;
  }
  // the yes waits for the field (also if the pool changed since the lookup): ask again with the choices
  if (free && result.status === "applied") {
    const f = await freeSentence(free, result.alternative);
    done.freeStored = f.stored;
    done.freeMessage = f.sentence;
  }
  if (result.needsField) return { reply: clarifyFieldReply(clarify ?? result.needsField.choices.map((c) => c.name)) };
  // expired, answered elsewhere or nobody left to choose among: never claim the answer was recorded
  if (result.status === "stale" || result.status === "rejected") return { reply: { ok: false, message: "Verifica non più attiva." } };
  if (result.booked) {
    // the booking is already committed: a failure here must not turn the call into an error; the regular notice goes out instead
    try {
      done.bookedMessage = (await bookingNoticeFor(result.booked.bookingId))?.voiceMessage;
      if (!done.bookedMessage) throw new Error("booking not found");
    } catch (e) {
      console.error("[assistant] booked message failed, queueing the notice:", (e as Error).message);
      await requestBookingNotice(result.booked.bookingId, "reply_failed").catch((e2) => console.error("[assistant] notice fallback failed:", (e2 as Error).message));
    }
  }
  return { done };
}
