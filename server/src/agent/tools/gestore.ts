/** Strumenti del gestore. Ogni scrittura e preceduta da una proposta e da una conferma esplicita. */
import { z } from "zod";
import { brand } from "../../config/env";
import { otherDetailsMissing } from "../../domain/conflict";
import { activeNotesOf, activeStructureNotices, fieldsCalendar, NOTE_MAX, NOTE_MIN, pendingMoveRequestsOf, pendingRequestRow, dayRange, eventFlags, groupRuns } from "../../domain";
import { db, schema } from "../../db/client";
import { and, eq } from "drizzle-orm";
import { resolveFreeInterval, type FreeIntervalCode } from "../../domain/checkAlternative";
import { cleanEventNote } from "../../domain/external";
import { CLOSURE_COPY, OVERWRITE_COPY, moveCopy, openCopy } from "../copy";
import { addDays, intervalOf, isHalfHour, localToUtc, pad, parseHHMM, parseYMD } from "../../domain/time";
import { conflictConfirmText } from "../../channels/templates";
import { answerCheckCmd, answerMoveCmd, confirmCheckNo, confirmClosure, confirmExternal, confirmOpen, intervalPicker, overwriteAuth, previewAndProposeOpen, proposeClosure, proposeExternal, reproposeOldDelegation, requireAuth, sendConflict, sendMoveRequest, sendNote } from "../commands";
import { domainConfig, SLOT_MS } from "../../domain/config";
import { dayLabel, euro, hhmm, localEndInstant, localInstant, shortSlot, slotLabel } from "../format";
import { activeExternalEvents, gestoreFields, gestoreStructures, latestConflictOf, moveTargetsOf, pendingChecks, pendingMoveRequestsForStructures, resolveGestoreBooking, upcomingFromIds, upcomingStructureBookings, type GestoreBookingRow } from "../queries";
import { matchByName } from "../../domain/names";
import { relevantNotices } from "../notices";
import { newId } from "../state";
import type { TurnCtx } from "../turn";
import { bool, defineTool, obj, oneOf, str } from "./types";

const FREE_HINT = (code: FreeIntervalCode, from: string, to: string) =>
  ({
    unclear: "orario libero non chiaro: chiedi da che ora a che ora è libero",
    past: "l'orario libero è già passato: chiedi da che ora a che ora è libero",
    half_hour: "gli orari vanno all'ora esatta o alla mezza: chiedi da che ora a che ora è libero",
    overlaps_busy: "l'orario libero si sovrappone a quello occupato: chiedi da che ora a che ora è libero",
    covers_slot: `dalle ${from} alle ${to} comprende l'orario controllato: chiedi se allora l'orario controllato è libero (sì) o no`,
  })[code];

const YMD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const HM = z.string().regex(/^\d{1,2}:\d{2}$/);
const UUID = z.string().uuid();

async function ownField(t: TurnCtx, fieldId: string) {
  return (await gestoreFields(t.user.structureIds)).find((f) => f.id === fieldId);
}

/** Glifo e testo di ogni stato: la riga della scheda è `${glyph} ${text}`, al modello va solo il testo. */
const STATE_ROW = (t: TurnCtx) =>
  ({
    UNKNOWN: { glyph: "…", text: "Da verificare" },
    // un solo stato «Aperto»; DELEGATED_FREE sono righe di prima di #103, lette come aperte
    VERIFIED_FREE: { glyph: "✓", text: "Disponibile" },
    DELEGATED_FREE: { glyph: "✓", text: "Disponibile" },
    BOOKED: { glyph: "●", text: t.brand.serviceName },
    EXTERNAL_BUSY: { glyph: "↗", text: "Esterno" },
    CLOSED: { glyph: "×", text: "Chiuso" },
    CONFLICT_REPORTED: { glyph: "!", text: "Problema" },
  }) as Record<string, { glyph: string; text: string }>;

const openShape = {
  kind: oneOf(["single", "multiple", "recurring"], "single = una partita (90 minuti) dall'ora di inizio, o fino a to_time; multiple = una fascia o tutto il giorno di un giorno solo; recurring = ricorrenza settimanale. Gli orari sono alla mezz'ora (:00 o :30), di qualunque durata da 30 minuti"),
  field_id: str("Identificativo del campo"),
  date: str("Data YYYY-MM-DD (single/multiple)"),
  time: str("Ora di inizio HH:MM, alla mezz'ora (single)"),
  from_time: str("Inizio fascia HH:MM (multiple: se mancano entrambi vale tutto il giorno; recurring: obbligatori)"),
  to_time: str("Fine fascia HH:MM (single: facoltativa; multiple: se mancano entrambi vale tutto il giorno; recurring: obbligatori); «00:00» = mezzanotte a fine di quel giorno (mai 24:00 o 23:59)"),
  weekdays: { type: "array", items: { type: "integer" }, description: "Giorni ISO 1=lunedi..7=domenica (recurring)" },
  period_from: str("Inizio periodo YYYY-MM-DD (recurring)"),
  period_to: str("Fine periodo YYYY-MM-DD (recurring)"),
  exceptions: { type: "array", items: { type: "string" }, description: "Date escluse YYYY-MM-DD" },
};

/** Prenotazione su cui si può ancora agire (avviso, annullamento): effettuata e non finita. */
const bookable = (t: TurnCtx) => (b: { status: string; endAt: Date }) => b.status === "BOOKED" && b.endAt.getTime() > t.now.getTime();

const STATUS_LABEL: Record<GestoreBookingRow["status"], string> = { BOOKED: "prenotata", CONFLICT_REPORTED: "problema segnalato", CANCELLED: "annullata" };
const bookingBrief = (b: GestoreBookingRow) => ({ code: b.code, field: b.fieldName, slot: slotLabel(b.startAt, b.endAt), player: b.playerName, status: b.status });
/** Risposta del modello quando la prenotazione non e' chiara: le candidate, mai un codice inventato. */
const whichBooking = (t: TurnCtx, candidates: GestoreBookingRow[]) => {
  if (candidates.length) {
    t.widgets.push({ type: "rows", title: t.c.text.whichBooking, rows: candidates.map((b) => ({ indicator: b.code, title: `${b.fieldName} · ${slotLabel(b.startAt, b.endAt)}`, ...(b.playerName ? { subtitle: b.playerName } : {}) })) });
  }
  return { status: "which_booking", candidates: candidates.map(bookingBrief) };
};

/** Dove cade un avviso: «tutta la struttura» o il nome del campo; con piu strutture, prefissato dal nome della struttura. */
const noticeTarget = (t: TurnCtx, multi: boolean, structureName: string, fieldName: string | null) => `${multi ? `${structureName} · ` : ""}${fieldName ?? t.c.text.noticeWholeStructure}`;

const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

export const gestoreTools = [
  defineTool({
    name: "list_pending_checks",
    roles: ["gestore"],
    description: "Verifiche di disponibilità in attesa di risposta per le strutture del gestore (anonime).",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const rows = await pendingChecks(t.user.structureIds);
      for (const c of rows.slice(0, 5)) {
        t.widgets.push({
          type: "result_card",
          state: "pending",
          title: c.fieldName,
          subtitle: slotLabel(c.startAt, c.endAt),
          refs: { checkId: c.id },
          actions: [
            t.act(t.c.label.yesFree, "primary", "check_answer", { checkId: c.id, answer: "yes" }, { yes: rows.length === 1 }),
            t.act(t.c.label.noBusy, "secondary", "check_answer", { checkId: c.id, answer: "no" }, { no: rows.length === 1 }),
          ],
        });
      }
      return rows.map((c) => ({ check_id: c.id, field: c.fieldName, when: slotLabel(c.startAt, c.endAt) }));
    },
  }),

  defineTool({
    name: "answer_check",
    roles: ["gestore"],
    description:
      "Registra la risposta del gestore a una verifica (per struttura e formato): yes = c'è un campo libero, no = occupato. Se con 'yes' la struttura ha più campi di quel formato, il sistema chiede quale: mostra le scelte all'utente (non indovinare il campo). Per 'no' servono l'intervallo realmente occupato e il motivo; se mancano, mostra il selettore all'utente. Se l'intervallo copre prenotazioni, NON scrive: le elenca e chiede conferma; con proposal_id (e skip_booked true se il gestore chiede di lasciare le prenotazioni) la risposta del gestore la registra. Solo con 'no' e solo se il gestore dice da sé che un altro intervallo è libero: free_from_time e free_to_time (HH:MM, stesso giorno) più il campo (free_field_id, oppure free_all_fields per tutti i campi di quel formato; se la struttura ha un solo campo di quel formato non serve). Non chiedere tu un orario alternativo; non indovinare il campo.",
    parameters: obj(
      {
        check_id: str("Identificativo della verifica (da list_pending_checks)"),
        answer: oneOf(["yes", "no"], "Risposta del gestore"),
        busy_from_time: str("Inizio occupazione HH:MM (stesso giorno della verifica)"),
        busy_to_time: str("Fine occupazione HH:MM; «00:00» = mezzanotte a fine di quel giorno (mai 24:00 o 23:59)"),
        reason: oneOf(["external", "closure", "other"], "Motivo: external = occupato da altri (prenotazione esterna), closure = chiuso, other = qualsiasi altro motivo (anche lavori o manutenzione)"),
        note: str("Solo se il gestore dice il motivo, con le sue parole (es. 'Ferie'); altrimenti ometti. Solo con reason closure o other: lo leggono i giocatori che cercano quell'orario; mai nomi di persone"),
        field_id: str("Campo libero (id), solo con 'yes' quando la struttura ha più campi di quel formato e il gestore ha già indicato quale"),
        proposal_id: str("Solo per confermare una proposta già mostrata (un «no» che copre prenotazioni)"),
        skip_booked: bool(OVERWRITE_COPY.skipParam),
        free_from_time: str("Solo con 'no': inizio HH:MM di un altro intervallo che il gestore dice libero (stesso giorno della verifica)"),
        free_to_time: str("Solo con 'no': fine HH:MM dell'intervallo libero; «00:00» = mezzanotte a fine di quel giorno"),
        free_field_id: str("Campo libero (id) di quell'intervallo: uno solo, dello stesso formato della verifica"),
        free_all_fields: bool("true se l'intervallo è libero su tutti i campi di quel formato"),
      },
      ["check_id", "answer"],
    ),
    schema: z
      .object({
        check_id: UUID,
        answer: z.enum(["yes", "no"]),
        busy_from_time: HM.optional(),
        busy_to_time: HM.optional(),
        // il vecchio «maintenance» vale «Altro»
        reason: z.enum(["external", "closure", "other", "maintenance"]).transform((r) => (r === "maintenance" ? ("other" as const) : r)).optional(),
        note: z.string().max(300).optional(),
        field_id: UUID.optional(),
        proposal_id: z.string().optional(),
        skip_booked: z.boolean().optional(),
        free_from_time: HM.optional(),
        free_to_time: HM.optional(),
        free_field_id: UUID.optional(),
        free_all_fields: z.boolean().optional(),
      })
      .strict(),
    async run(t, a) {
      if (a.proposal_id) {
        const p = t.conv.scope.proposals[a.proposal_id];
        const denied = overwriteAuth(t, `checkno:${a.proposal_id}`, p?.kind === "check_no" ? p : undefined, a.skip_booked === true);
        if (denied) return { status: denied, hint: "mostra prima la proposta e attendi la risposta del gestore" };
        const r = await confirmCheckNo(t, a.proposal_id, { skipBooked: a.skip_booked === true });
        if (r.reproposed) return { ...r.reproposed, status: "preview_changed" };
        return { status: r.ok ? "done" : "refused", message: r.text, ...(r.free ? { free: r.free } : {}) };
      }
      const checks = await pendingChecks(t.user.structureIds);
      const c = checks.find((x) => x.id === a.check_id);
      if (!c) return { status: "not_found_or_not_pending" };
      const wantsFree = a.answer === "no" && Boolean(a.free_from_time || a.free_to_time || a.free_field_id || a.free_all_fields);
      // a free interval without the busy one: the busy interval is the checked slot (as in the picker's default), the picker is skipped
      const noBusy = !(a.busy_from_time && a.busy_to_time);
      if (a.answer === "no" && noBusy && !wantsFree) {
        t.widgets.push(intervalPicker(t, c, { retract: Boolean(c.yesAt) }));
        return { status: "interval_needed", hint: "chiedi all'utente l'intervallo occupato e il motivo (selettore mostrato)" };
      }
      let busyFrom: Date | undefined;
      let busyTo: Date | undefined;
      let chk: typeof schema.availabilityChecks.$inferSelect | undefined;
      let tz = "Europe/Rome";
      if (a.answer === "no") {
        [chk] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, c.id));
        const [st] = chk ? await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, chk.structureId)) : [];
        if (!chk || !st) return { status: "not_found_or_not_pending" };
        tz = st.tz;
        if (noBusy) {
          busyFrom = c.startAt;
          busyTo = c.endAt;
        } else {
          // like the voice: the day in the structure's timezone, a busy interval can cross midnight («00:00» = midnight)
          const iv = intervalOf(new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(chk.startAt), pad(a.busy_from_time!), pad(a.busy_to_time!), tz);
          if (!iv) return { status: "invalid_interval" };
          busyFrom = iv.start;
          busyTo = iv.end;
        }
      }
      // another interval the gestore said is free (Trello #126, D52): validated before anything is written
      let freeSlot: { fieldIds: string[]; from: Date; to: Date } | undefined;
      if (wantsFree && chk) {
        if (!a.free_from_time || !a.free_to_time) return { status: "free_unclear", hint: "chiedi da che ora a che ora è libero" };
        const iv = resolveFreeInterval({ check: chk, tz, fromText: a.free_from_time, toText: a.free_to_time, busy: noBusy || (+busyFrom! === +chk.startAt && +busyTo! === +chk.endAt) ? undefined : { from: busyFrom!, to: busyTo! } });
        if (!iv.ok) return { status: `free_${iv.code}`, hint: FREE_HINT(iv.code, a.free_from_time, a.free_to_time) };
        const active = await db
          .select({ id: schema.fields.id, name: schema.fields.name, footballType: schema.fields.footballType })
          .from(schema.fields)
          .where(and(eq(schema.fields.structureId, chk.structureId), eq(schema.fields.status, "active")));
        const sameFormat = active.filter((f) => f.footballType === chk.footballType);
        let fieldIds: string[] | undefined;
        if (a.free_all_fields === true) fieldIds = sameFormat.map((f) => f.id);
        else if (a.free_field_id) fieldIds = sameFormat.some((f) => f.id === a.free_field_id) ? [a.free_field_id] : undefined;
        else if (sameFormat.length === 1) fieldIds = [sameFormat[0]!.id];
        if (!fieldIds?.length) {
          if (a.free_field_id) return { status: "free_field_invalid", hint: "il campo non è un campo attivo di quel formato: chiedi su quale campo è libero", fields: sameFormat.map((f) => ({ field_id: f.id, name: f.name })) };
          return { status: "free_field_needed", hint: "chiedi su quale campo è libero l'intervallo (o tutti); non scrivere nulla finché non lo dice", fields: sameFormat.map((f) => ({ field_id: f.id, name: f.name })), all: "tutti" };
        }
        freeSlot = { fieldIds, from: iv.from, to: iv.to };
      }
      const r = await answerCheckCmd(t, { checkId: c.id, answer: a.answer, fieldId: a.answer === "yes" ? a.field_id : undefined, busyFrom, busyTo, reason: a.reason ?? (freeSlot ? "other" : "external"), note: a.note?.trim() || undefined, ...(freeSlot ? { freeSlot } : {}), ...(a.answer === "no" ? { requirePreview: true } : {}) });
      return r;
    },
  }),

  defineTool({
    name: "record_external_event",
    roles: ["gestore"],
    description:
      "Occupazione esterna comunicata dal gestore (es. 'domani dalle 19 alle 22 il campo 2 è occupato da Stefano'). Prima chiamata: PROPONE l'interpretazione e chiede conferma (non scrive nulla). Con proposal_id e conferma esplicita nel messaggio: la registra. Se l'intervallo copre prenotazioni, la proposta le elenca; con skip_booked true (il gestore ha chiesto di lasciarle) registra tutto tranne i loro orari.",
    parameters: obj({
      field_id: str("Identificativo del campo"),
      date: str("Data YYYY-MM-DD"),
      from_time: str("Inizio HH:MM"),
      to_time: str("Fine HH:MM (se assente: 90 minuti); «00:00» = mezzanotte a fine di quel giorno (mai 24:00 o 23:59)"),
      note: str("Chi/che cosa (es. 'Stefano')"),
      proposal_id: str("Solo per confermare una proposta già mostrata"),
      skip_booked: bool(OVERWRITE_COPY.skipParam),
    }),
    schema: z
      .object({ field_id: UUID.optional(), date: YMD.optional(), from_time: HM.optional(), to_time: HM.optional(), note: z.string().max(300).optional(), proposal_id: z.string().optional(), skip_booked: z.boolean().optional() })
      .strict(),
    async run(t, a) {
      if (a.proposal_id) {
        const p = t.conv.scope.proposals[a.proposal_id];
        const denied = overwriteAuth(t, `external:${a.proposal_id}`, p?.kind === "external" ? p : undefined, a.skip_booked === true);
        if (denied) return { status: denied };
        const r = await confirmExternal(t, a.proposal_id, { skipBooked: a.skip_booked === true });
        // le prenotazioni sono cambiate: nuova proposta (id nuovo, non autorizzato), il modello non conferma nello stesso turno
        if (r.reproposed) return { ...r.reproposed, status: "preview_changed" };
        if (r.nothingLeft) return { status: "nothing_left", message: r.text };
        return { status: r.ok ? "done" : "refused", message: r.text };
      }
      if (!a.field_id || !a.date || !a.from_time) return { status: "missing_details", missing: ["field_id", "date", "from_time"].filter((k) => !(a as Record<string, unknown>)[k]) };
      const f = await ownField(t, a.field_id);
      if (!f) return { status: "field_not_found" };
      const from = localInstant(a.date, a.from_time);
      const to = a.to_time ? localEndInstant(a.date, a.to_time) : from ? new Date(from.getTime() + 90 * 60_000) : null;
      if (!from || !to || !(from < to)) return { status: "invalid_interval" };
      return proposeExternal(t, { field: f, from, to, note: a.note });
    },
  }),

  defineTool({
    name: "close_structure",
    roles: ["gestore"],
    description: CLOSURE_COPY.toolDescription,
    parameters: obj(
      {
        days: {
          type: "array",
          description: "Giorni da chiudere, un elemento per giorno",
          items: obj({ date: str("Data YYYY-MM-DD"), from_time: str("Inizio HH:MM (solo con to_time)"), to_time: str("Fine HH:MM (solo con from_time); «00:00» = mezzanotte a fine di quel giorno (mai 24:00 o 23:59)") }, ["date"]),
        },
        note: str("Motivo breve per i giocatori (es. 'Ferie')"),
        structure: str("Nome o identificativo della struttura (solo con più strutture)"),
        field_id: str("Campo da chiudere (nome o identificativo), se la chiusura è di un campo solo"),
        scope: oneOf(["structure"], "structure = tutti i campi: quando il gestore parla della struttura o di tutti"),
        proposal_id: str("Solo per confermare una proposta già mostrata"),
        skip_booked: bool(OVERWRITE_COPY.skipParam),
      },
      [],
    ),
    schema: z
      .object({
        days: z.array(z.object({ date: YMD, from_time: HM.optional(), to_time: HM.optional() }).strict()).min(1).optional(),
        note: z.string().max(300).optional(),
        structure: z.string().max(200).optional(),
        field_id: z.string().max(200).optional(),
        scope: z.enum(["structure"]).optional(),
        proposal_id: z.string().optional(),
        skip_booked: z.boolean().optional(),
      })
      .strict(),
    async run(t, a) {
      if (a.proposal_id) {
        const p = t.conv.scope.proposals[a.proposal_id];
        const denied = overwriteAuth(t, `closure:${a.proposal_id}`, p?.kind === "closure" ? p : undefined, a.skip_booked === true);
        if (denied) return { status: denied, hint: "mostra prima la proposta e attendi la conferma" };
        const r = await confirmClosure(t, a.proposal_id, { skipBooked: a.skip_booked === true });
        // le prenotazioni sono cambiate: nuova proposta (id nuovo, non autorizzato), il modello non conferma nello stesso turno
        if (r.reproposed) {
          return {
            status: "preview_changed",
            proposal_id: r.reproposed.proposal_id,
            bookings_to_cancel: r.reproposed.bookings_to_cancel,
            can_skip_booked: r.reproposed.can_skip_booked,
            hint: `le prenotazioni sono cambiate. ${OVERWRITE_COPY.hint}`,
          };
        }
        if (r.nothingLeft) return { status: "nothing_left", message: r.text };
        return { status: r.nothingToClose ? "already_closed" : r.ok ? "done" : "refused", message: r.text };
      }
      if (!a.days?.length) return { status: "missing_details", missing: ["days"] };
      const structs = await gestoreStructures(t.user.structureIds);
      if (structs.length === 0) return { status: "no_structure" };
      let structure = structs.length === 1 ? structs[0] : undefined;
      if (a.structure) {
        const hits = isUuid(a.structure) ? structs.filter((s) => s.id === a.structure) : matchByName(structs, a.structure);
        if (hits.length !== 1) return { status: "which_structure", structures: structs.map((s) => s.name) };
        structure = hits[0];
      }
      if (!structure) return { status: "which_structure", structures: structs.map((s) => s.name) };
      const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, structure.id));
      if (!row) return { status: "no_structure" };
      const ranges: Array<{ from: Date; to: Date }> = [];
      for (const d of a.days) {
        if (!d.from_time !== !d.to_time) return { status: "invalid_interval", hint: "from_time e to_time vanno indicati insieme" };
        const range = d.from_time ? { from: localInstant(d.date, d.from_time), to: localEndInstant(d.date, d.to_time!) } : dayRange(d.date, row);
        if (!range?.from || !range.to || !(range.from < range.to)) return { status: "invalid_interval", date: d.date };
        if (range.to <= t.now) return { status: "past_day", date: d.date, hint: "il giorno è già passato: chiedi quale giorno intende" };
        ranges.push({ from: range.from, to: range.to });
      }
      ranges.sort((x, y) => x.from.getTime() - y.from.getTime());
      const note = a.note?.trim() || undefined;
      // un campo, tutta la struttura, o la domanda: mai scelto dal modello
      const active = (await gestoreFields(t.user.structureIds)).filter((f) => f.structureId === structure!.id);
      let field: { id: string; name: string } | undefined;
      if (a.field_id) {
        const hits = isUuid(a.field_id) ? active.filter((f) => f.id === a.field_id) : matchByName(active, a.field_id);
        if (hits.length !== 1) return { status: "invalid_field", hint: "il campo deve essere attivo e della struttura", fields: active.map((f) => ({ id: f.id, name: f.name })) };
        field = { id: hits[0]!.id, name: hits[0]!.name };
      } else if (a.scope !== "structure" && active.length > 1) {
        t.widgets.push({ type: "info", text: CLOSURE_COPY.scopeQuestion(active.map((f) => f.name)) });
        return { status: "scope_required", hint: "domanda già mostrata: non ripeterla. Alla risposta richiama close_structure con gli stessi dati e field_id oppure scope structure. Non sceglierlo tu." };
      }
      return proposeClosure(t, { structure: { id: structure.id, name: structure.name }, ...(field ? { field } : {}), showName: structs.length > 1, ranges, note });
    },
  }),

  defineTool({
    name: "remove_external_event",
    roles: ["gestore"],
    description:
      "Libera un'occupazione esterna o riapre una chiusura (di un campo o di tutta la struttura): gli slot liberati per intero diventano Disponibili, prenotabili subito. Es. disdetta o «riapriamo». Mostra gli eventi trovati con 'Libera questo evento' / 'Rendi disponibile il campo' / 'Rendi disponibile la struttura' e 'È un altro evento': l'utente conferma col pulsante. Una chiusura di tutta la struttura è UNA scheda sola. Se il gestore vuole liberare tutta la ricorrenza, «da … in poi» o «tutte le occorrenze», passa series \"from\" con date = il primo giorno da liberare (senza date, la prossima occorrenza): la scheda libera quella e le successive della stessa ricorrenza.",
    parameters: obj({
      field_id: str("Campo (opzionale)"),
      date: str("Data YYYY-MM-DD (opzionale, default prossimi 7 giorni)"),
      series: { type: "string", enum: ["one", "from"], description: "from = questa occorrenza e le successive della ricorrenza; one (default) = solo l'evento" },
    }),
    schema: z.object({ field_id: UUID.optional(), date: YMD.optional(), series: z.enum(["one", "from"]).optional() }).strict(),
    async run(t, a) {
      const from = a.date ? (localInstant(a.date, "00:00") ?? t.now) : t.now;
      // «da questa in poi» senza data: la prossima occorrenza di ogni ricorrenza puo' stare oltre i 7 giorni (fino a 400, come la ricorrenza)
      const wideSeries = a.series === "from" && !a.date;
      const weekEnd = new Date(t.now.getTime() + 7 * 24 * 3600_000);
      const to = a.date ? new Date(from.getTime() + 24 * 3600_000) : wideSeries ? new Date(t.now.getTime() + 400 * 24 * 3600_000) : weekEnd;
      const events = (await activeExternalEvents(t.user.structureIds, from, to, wideSeries ? 5000 : 40)).filter((e) => !a.field_id || e.fieldId === a.field_id);
      if (events.length === 0) return { status: "none_found" };
      // una chiusura di tutta la struttura (coperta su ogni campo attivo) e' una scheda sola per serie: gli eventi dei campi
      // si fondono (anche con estremi diversi dopo una somma o una riapertura parziale), i giorni interi consecutivi sono una serie
      type Ev = (typeof events)[number];
      type Item = { kind: "closure"; ev: { structureId: string; startAt: Date; endAt: Date }; wholeDay: boolean; note: string | null; seriesId: string | null } | { kind: "event"; ev: Ev };
      const wide = new Map<string, { structureWide: boolean; wholeDay: boolean }>();
      const rows = new Map<string, typeof schema.structures.$inferSelect>();
      for (const sid of new Set(events.map((e) => e.structureId))) {
        const flags = await eventFlags(sid, events.filter((e) => e.structureId === sid));
        for (const [id, f] of flags) wide.set(id, f);
        const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, sid));
        if (row) rows.set(sid, row);
      }
      const items: Item[] = [];
      for (const [sid, row] of rows) {
        const mine = events.filter((e) => e.structureId === sid && e.kind === "closed" && wide.get(e.id)?.structureWide);
        for (const run of groupRuns(mine.map((e) => ({ from: e.startAt, to: e.endAt })), row)) {
          const inRun = mine.filter((e) => e.startAt < run.to && e.endAt > run.from);
          const note = inRun.map((x) => cleanEventNote(x.source, x.note)).find(Boolean) ?? null;
          // con una data si propone di riaprire solo quel giorno (la serie ristretta alla data), senza data tutta la serie
          let range: { from: Date; to: Date } = { from: run.from, to: run.to };
          let whole = run.wholeDay;
          // una fascia sta dentro un solo giorno (invariante di closure.ts): si riapre com'e'; una serie di giorni interi si restringe al giorno
          if (a.date && run.wholeDay) {
            const day = dayRange(a.date, row);
            if (day) {
              const clamped = { from: new Date(Math.max(run.from.getTime(), day.from.getTime())), to: new Date(Math.min(run.to.getTime(), day.to.getTime())) };
              if (clamped.from < clamped.to) {
                range = clamped;
                whole = true;
              }
            }
          }
          const sids = new Set(inRun.map((x) => x.seriesId));
          const seriesId = sids.size === 1 ? ([...sids][0] ?? null) : null;
          items.push({ kind: "closure", ev: { structureId: sid, startAt: range.from, endAt: range.to }, wholeDay: whole, note, seriesId });
        }
      }
      for (const e of events) if (!(e.kind === "closed" && wide.get(e.id)?.structureWide)) items.push({ kind: "event", ev: e });
      items.sort((x, y) => x.ev.startAt.getTime() - y.ev.startAt.getTime());
      const fromHere = a.series === "from";
      const seriesOf = (it: Item) => (it.kind === "closure" ? it.seriesId : it.ev.seriesId);
      if (wideSeries) {
        // una scheda per ricorrenza (la prima occorrenza); le altre cose restano nei 7 giorni di sempre
        const seen = new Set<string>();
        for (let i = items.length - 1; i >= 0; i--) {
          const sid = seriesOf(items[i]!);
          if (!sid) {
            if (items[i]!.ev.startAt >= weekEnd) items.splice(i, 1);
            continue;
          }
        }
        for (let i = 0; i < items.length; i++) {
          const sid = seriesOf(items[i]!);
          if (!sid) continue;
          if (seen.has(sid)) {
            items.splice(i, 1);
            i--;
          } else seen.add(sid);
        }
        if (items.length === 0) return { status: "none_found" };
      }
      const shown = items.slice(0, 5);
      const single = items.length === 1;
      for (const it of shown) {
        if (it.kind === "closure") {
          const e = it.ev;
          t.widgets.push({
            type: "result_card",
            state: "external",
            statusLabel: t.c.label.statusClosed,
            title: CLOSURE_COPY.title,
            subtitle: CLOSURE_COPY.runLine({ from: e.startAt, to: e.endAt, wholeDay: it.wholeDay }),
            details: [...(it.seriesId ? [t.c.label.seriesBadge] : []), CLOSURE_COPY.allFields, CLOSURE_COPY.reasonLine(it.note ?? undefined)],
            actions: [
              t.act(
                fromHere && it.seriesId ? t.c.label.reopenFrom : CLOSURE_COPY.reopenButton,
                "primary",
                "closure_reopen",
                { structureId: e.structureId, from: e.startAt.toISOString(), to: e.endAt.toISOString(), open: true, ...(fromHere && it.seriesId ? { series: "from", seriesId: it.seriesId } : {}) },
                { yes: single },
              ),
              t.act(t.c.label.otherEvent, "ghost", "external_other", {}, { no: single }),
            ],
          });
          continue;
        }
        const e = it.ev;
        const closed = e.kind === "closed";
        const note = cleanEventNote(e.source, e.note);
        t.widgets.push({
          type: "result_card",
          state: "external",
          ...(closed ? { statusLabel: t.c.label.statusClosed } : {}),
          title: e.fieldName,
          subtitle: slotLabel(e.startAt, e.endAt),
          // «Chiuso» è l'etichetta di stato: nei dettagli resta solo la nota
          ...(note || e.seriesId ? { details: [...(e.seriesId ? [t.c.label.seriesBadge] : []), ...(note ? [note] : [])] } : {}),
          refs: { eventId: e.id, fieldId: e.fieldId },
          actions: [
            t.act(
              fromHere && e.seriesId ? (closed ? t.c.label.reopenFrom : t.c.label.releaseFrom) : closed ? t.c.label.reopenField : t.c.label.releaseEvent,
              "primary",
              "external_release",
              { eventId: e.id, open: true, ...(fromHere && e.seriesId ? { series: "from" } : {}) },
              { yes: single },
            ),
            t.act(t.c.label.otherEvent, "ghost", "external_other", {}, { no: single }),
          ],
        });
      }
      // gli slot liberati per intero diventano Aperti: lo dice un avviso sotto le schede
      if (shown.length > 0) t.widgets.push({ type: "info", text: openCopy(t.brand).releaseWarning });
      return {
        status: "choose",
        events: shown.map((it) =>
          it.kind === "closure"
            ? { scope: "struttura intera", when: slotLabel(it.ev.startAt, it.ev.endAt), note: it.note, ...(it.seriesId ? { series: true } : {}), from_here: fromHere && !!it.seriesId }
            : { field: it.ev.fieldName, when: slotLabel(it.ev.startAt, it.ev.endAt), closed: it.ev.kind === "closed", note: cleanEventNote(it.ev.source, it.ev.note), ...(it.ev.seriesId ? { series: true } : {}), from_here: fromHere && !!it.ev.seriesId },
        ),
      };
    },
  }),

  defineTool({
    name: "free_slots_query",
    roles: ["gestore"],
    description:
      `Stato del calendario in una data/fascia (lettura, non modifica nulla). Senza orari vale tutto il giorno, tutti i campi. Ogni fascia ha la stessa etichetta della scheda: «<nome del servizio>» = prenotato tramite il servizio; «Da verificare» = non ancora confermato dal gestore, né libero né occupato; «Disponibile» = libero e prenotabile subito da ${brand.agentNameMid}; «Esterno», «Chiuso», «Problema» = occupati.`,
    parameters: obj({ date: str("Data YYYY-MM-DD"), from_time: str("Inizio fascia HH:MM"), to_time: str("Fine fascia HH:MM; «00:00» = mezzanotte a fine di quel giorno (mai 24:00 o 23:59)"), field_id: str("Campo (opzionale)") }, ["date"]),
    schema: z.object({ date: YMD, from_time: HM.optional(), to_time: HM.optional(), field_id: UUID.optional() }).strict(),
    async run(t, a) {
      const from = localInstant(a.date, a.from_time ?? "00:00");
      const to = localEndInstant(a.date, a.to_time ?? "00:00");
      if (!from || !to || !(from < to)) return { status: "invalid_range" };
      const fs = (await gestoreFields(t.user.structureIds)).filter((f) => !a.field_id || f.id === a.field_id);
      const states = STATE_ROW(t);
      const out: unknown[] = [];
      for (const { field: f, slots } of await fieldsCalendar(fs, () => ({ from, to }))) {
        t.widgets.push({
          type: "rows",
          title: `${f.name} · ${a.date}`,
          rows: slots.map((s) => {
            const st = states[s.state];
            return { indicator: `${hhmm(s.startAt)}–${hhmm(s.endAt)}`, title: st ? `${st.glyph} ${st.text}` : s.state };
          }),
        });
        out.push({ field: f.name, slots: slots.map((s) => ({ time: `${hhmm(s.startAt)}-${hhmm(s.endAt)}`, label: states[s.state]?.text ?? s.state })) });
      }
      return out;
    },
  }),

  defineTool({
    name: "preview_open_slots",
    roles: ["gestore"],
    description:
      `«Segna disponibile»: propone di rendere Disponibili (prenotabili subito da ${brand.agentNameMid}, senza chiedere al gestore) gli orari di UN campo (alla mezz'ora, anche una sola mezz'ora). Non scrive nulla: mostra la proposta e chiede conferma. single e multiple (un giorno) SOVRASCRIVONO: tolgono chiusure e occupazioni da quegli orari e, se ci sono prenotazioni, le elencano (verranno annullate solo dopo la conferma). recurring (ricorrenza settimanale, al massimo 400 giorni) non sovrascrive mai: salta le mezz'ore chiuse, occupate o prenotate. Più campi o più giorni non ricorrenti: una chiamata per volta, dopo la conferma della precedente. Non usarlo per rispondere a una verifica in attesa (answer_check). Il gestore può chiederlo anche con «apri», «riapri», «è aperto», «è libero».`,
    parameters: obj(openShape, ["kind", "field_id"]),
    schema: z
      .object({
        kind: z.enum(["single", "multiple", "recurring"]),
        field_id: UUID,
        date: YMD.optional(),
        time: HM.optional(),
        from_time: HM.optional(),
        to_time: HM.optional(),
        weekdays: z.array(z.number().int().min(1).max(7)).optional(),
        period_from: YMD.optional(),
        period_to: YMD.optional(),
        exceptions: z.array(YMD).optional(),
      })
      .strict(),
    async run(t, a) {
      const f = await ownField(t, a.field_id);
      if (!f) return { status: "field_not_found" };
      return previewAndProposeOpen(t, f, { ...a } as Record<string, unknown>);
    },
  }),

  defineTool({
    name: "open_slots",
    roles: ["gestore"],
    description:
      "Esegue una proposta di preview_open_slots. Funziona solo se in questo messaggio il gestore ha confermato in modo esplicito (pulsante «Conferma disponibilità» o «sì»). Se la proposta elencava prenotazioni e il gestore conferma ma chiede di lasciarle, passa skip_booked true: si segnano disponibili gli altri orari e quelle prenotazioni restano valide.",
    parameters: obj({ proposal_id: str("Identificativo della proposta"), skip_booked: bool(OVERWRITE_COPY.skipParam) }, ["proposal_id"]),
    schema: z.object({ proposal_id: z.string().min(3), skip_booked: z.boolean().optional() }).strict(),
    async run(t, a) {
      const p = t.conv.scope.proposals[a.proposal_id];
      // una proposta salvata prima del rilascio non apre nulla da sola: se ne propone una nuova
      if (p?.kind === "delegation") return reproposeOldDelegation(t, p.id);
      if (overwriteAuth(t, `delegation:${a.proposal_id}`, p?.kind === "open" ? p : undefined, a.skip_booked === true)) {
        return { status: "authorization_required", hint: "mostra prima preview_open_slots e attendi la conferma" };
      }
      const r = await confirmOpen(t, a.proposal_id, { skipBooked: a.skip_booked === true });
      if (r.reproposed) return { ...r.reproposed, status: "preview_changed" };
      if (r.nothingLeft) return { status: "nothing_left", message: r.text };
      return { status: r.ok ? "done" : "refused", message: r.text };
    },
  }),

  defineTool({
    name: "list_bookings",
    roles: ["gestore"],
    description: "Elenca le prenotazioni delle strutture del gestore (lettura): senza date i prossimi 7 giorni, con date quel giorno. Massimo 15: codice, campo, orario, giocatore, stato.",
    parameters: obj({ date: str("Data YYYY-MM-DD (opzionale)") }),
    schema: z.object({ date: YMD.optional() }).strict(),
    async run(t, a) {
      let from = new Date();
      let to = new Date(from.getTime() + 7 * 24 * 3600_000);
      if (a.date) {
        const p = parseYMD(a.date);
        const n = addDays(p, 1);
        from = localToUtc(p.year, p.month, p.day, 0, 0);
        to = localToUtc(n.year, n.month, n.day, 0, 0);
      }
      const rows = await upcomingStructureBookings(t.user.structureIds, from, to, 15);
      if (rows.length) {
        t.widgets.push({
          type: "rows",
          title: a.date ? `Prenotazioni · ${dayLabel(from)}` : "Prenotazioni dei prossimi 7 giorni",
          rows: rows.map((b) => ({ indicator: b.code, title: `${b.fieldName} · ${slotLabel(b.startAt, b.endAt)}`, subtitle: [b.playerName, STATUS_LABEL[b.status]].filter(Boolean).join(" · ") })),
        });
      }
      return { bookings: rows.map(bookingBrief) };
    },
  }),

  defineTool({
    name: "booking_details",
    roles: ["gestore"],
    description: "Dettagli di una prenotazione (lettura): stato, giocatore, avvisi inviati e problema segnalato. Senza codice usa la prenotazione dell'ultimo avviso della chat o l'unica dei prossimi 7 giorni (nessuna: no_upcoming_bookings; più d'una: which_booking). Il codice raggiunge anche prenotazioni oltre i 7 giorni.",
    parameters: obj({ booking: str("Codice della prenotazione (CC-xxxx)") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional() }).strict(),
    async run(t, a) {
      // anche una prenotazione annullata: «com'è andata?» dopo un avviso
      const r = await resolveGestoreBooking(t, a.booking, { relevant: () => true });
      if (r.status === "not_found" || r.status === "no_upcoming_bookings") return { status: r.status };
      if (r.status === "which_booking") return whichBooking(t, r.candidates);
      const b = r.booking;
      const [notes, cf] = await Promise.all([activeNotesOf(b.id), latestConflictOf(b.id)]);
      return {
        ...bookingBrief(b),
        notes: notes.map((n) => ({ text: n.text, sent_at: n.createdAt })),
        conflict: cf ? { status: cf.status, reason: cf.reasonCode, details: cf.details } : null,
      };
    },
  }),

  defineTool({
    name: "add_booking_note",
    roles: ["gestore"],
    description:
      "Invia al giocatore un avviso su una prenotazione che NON la annulla (es. «le docce non funzionano»). Con text (e booking) propone l'avviso e chiede conferma 'Invia avviso'; con proposal_id e conferma esplicita nel messaggio lo invia. Senza booking usa la prenotazione dell'ultimo avviso della chat (meno di 48 ore) o l'unica dei prossimi 7 giorni (nessuna: no_upcoming_bookings; più d'una: which_booking). Il codice raggiunge anche prenotazioni oltre i 7 giorni. Testo 3-300 caratteri, riportato al giocatore così com'è.",
    parameters: obj({ booking: str("Codice della prenotazione (CC-xxxx)"), text: str("Testo dell'avviso per il giocatore"), proposal_id: str("Per confermare una proposta già mostrata") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional(), text: z.string().max(1000).optional(), proposal_id: z.string().optional() }).strict(),
    async run(t, a) {
      if (a.proposal_id) {
        if (requireAuth(t, `note:${a.proposal_id}`)) return { status: "authorization_required", hint: "mostra prima la proposta e attendi la conferma" };
        const r = await sendNote(t, a.proposal_id);
        return { status: r.ok ? "done" : "refused", message: r.text };
      }
      const text = (a.text ?? "").trim();
      if (text.length < NOTE_MIN) return { status: "text_required", hint: "chiedi al gestore che cosa scrivere al giocatore" };
      if (text.length > NOTE_MAX) return { status: "text_too_long", max: NOTE_MAX };
      const r = await resolveGestoreBooking(t, a.booking, { relevant: bookable(t) });
      if (r.status === "not_found" || r.status === "no_upcoming_bookings") return { status: r.status };
      if (r.status === "which_booking") return whichBooking(t, r.candidates);
      const b = r.booking;
      if (b.status !== "BOOKED" || b.endAt.getTime() <= Date.now()) return { status: "booking_not_active", booking: b.code };
      const id = newId();
      t.conv.scope.proposals[id] = { kind: "note", id, bookingId: b.id, text, createdAt: new Date().toISOString() };
      const where = r.resolvedBy === "code" ? "" : ` (${b.fieldName} · ${shortSlot(b.startAt)})`;
      t.widgets.push({ type: "info", text: `Avviso per il giocatore (#${b.code})${where}: «${text}»` });
      t.widgets.push({
        type: "actions",
        actions: [
          t.act("Invia avviso", "primary", "g_note_send", { proposalId: id }, { yes: true }),
          t.act(t.c.label.cancel, "ghost", "proposal_cancel", { proposalId: id }, { no: true }),
        ],
      });
      return { status: "confirmation_requested", proposal_id: id, booking: b.code, resolved_by: r.resolvedBy };
    },
  }),

  defineTool({
    name: "add_structure_notice",
    roles: ["gestore"],
    description:
      "Pubblica un avviso ATTIVO su un problema della struttura o di un campo (es. «3 luci su 4 spente», «parcheggio chiuso»): lo vede chiunque cerchi un campo lì o abbia già prenotato, finché non viene rimosso (remove_structure_notice). NON è un messaggio su una prenotazione precisa (quello è add_booking_note). Con text propone l'avviso e chiede conferma 'Pubblica avviso'; con proposal_id e conferma esplicita nel messaggio lo pubblica. field = nome o id del campo (omesso = tutta la struttura); structure = nome della struttura, solo se il gestore ne ha più d'una e non è chiaro (altrimenti which_structure). Testo 3-300 caratteri, riportato così com'è.",
    parameters: obj({ text: str("Testo dell'avviso"), field: str("Nome o identificativo del campo; omesso = tutta la struttura"), structure: str("Nome della struttura (solo con più strutture)"), proposal_id: str("Per confermare una proposta già mostrata") }),
    schema: z.object({ text: z.string().max(1000).optional(), field: z.string().max(200).optional(), structure: z.string().max(200).optional(), proposal_id: z.string().optional() }).strict(),
    async run(t, a) {
      if (a.proposal_id) {
        if (requireAuth(t, `note:${a.proposal_id}`)) return { status: "authorization_required", hint: "mostra prima la proposta e attendi la conferma" };
        const r = await sendNote(t, a.proposal_id);
        return { status: r.ok ? "done" : "refused", message: r.text };
      }
      const text = (a.text ?? "").trim();
      if (text.length < NOTE_MIN) return { status: "text_required", hint: "chiedi al gestore che cosa scrivere nell'avviso" };
      if (text.length > NOTE_MAX) return { status: "text_too_long", max: NOTE_MAX };
      const [structs, fs] = await Promise.all([gestoreStructures(t.user.structureIds), gestoreFields(t.user.structureIds)]);
      if (structs.length === 0) return { status: "no_structure" };
      // struttura: nome o id, altrimenti l'unica
      let structure = structs.length === 1 ? structs[0] : undefined;
      if (a.structure) {
        const hits = isUuid(a.structure) ? structs.filter((s) => s.id === a.structure) : matchByName(structs, a.structure);
        if (hits.length !== 1) return { status: "which_structure", structures: structs.map((s) => s.name) };
        structure = hits[0];
      }
      // campo: nome o id, dentro la struttura scelta (o tra tutte, se la struttura si deduce dal campo)
      let field: (typeof fs)[number] | undefined;
      if (a.field?.trim()) {
        const pool = structure ? fs.filter((f) => f.structureId === structure!.id) : fs;
        const hits = isUuid(a.field) ? pool.filter((f) => f.id === a.field) : matchByName(pool, a.field);
        if (hits.length === 0) return { status: "field_not_found", fields: pool.map((f) => ({ name: f.name, structure: f.structureName })) };
        if (hits.length > 1) return { status: "which_field", fields: hits.map((f) => ({ name: f.name, structure: f.structureName })), hint: "specifica la struttura" };
        field = hits[0];
        structure = structs.find((s) => s.id === field!.structureId);
      }
      if (!structure) return { status: "which_structure", structures: structs.map((s) => s.name) };
      const id = newId();
      t.conv.scope.proposals[id] = { kind: "notice_add", id, structureId: structure.id, fieldId: field?.id ?? null, text, createdAt: new Date().toISOString() };
      t.widgets.push({ type: "info", text: t.c.text.noticePublishInfo(noticeTarget(t, structs.length > 1, structure.name, field?.name ?? null), text, domainConfig.noticeAlertDays) });
      t.widgets.push({
        type: "actions",
        actions: [
          t.act(t.c.label.publishNotice, "primary", "g_note_send", { proposalId: id }, { yes: true }),
          t.act(t.c.label.cancel, "ghost", "proposal_cancel", { proposalId: id }, { no: true }),
        ],
      });
      return { status: "confirmation_requested", proposal_id: id, structure: structure.name, field: field?.name ?? null };
    },
  }),

  defineTool({
    name: "remove_structure_notice",
    roles: ["gestore"],
    description:
      "Rimuove un avviso attivo della struttura o di un campo (add_structure_notice), ad esempio quando il problema è risolto. notice_id = identificativo dall'elenco degli avvisi attivi nel contesto; in alternativa hint = parole del testo o nome del campo. Propone la rimozione e chiede conferma 'Rimuovi avviso'; con proposal_id e conferma esplicita nel messaggio la esegue. Nessun avviso attivo: no_notices; più candidati: which_notice (non inventare l'identificativo).",
    parameters: obj({ notice_id: str("Identificativo dell'avviso"), hint: str("Parole del testo o nome del campo dell'avviso da rimuovere"), proposal_id: str("Per confermare una proposta già mostrata") }),
    schema: z.object({ notice_id: z.string().max(100).optional(), hint: z.string().max(300).optional(), proposal_id: z.string().optional() }).strict(),
    async run(t, a) {
      if (a.proposal_id) {
        if (requireAuth(t, `note:${a.proposal_id}`)) return { status: "authorization_required", hint: "mostra prima la proposta e attendi la conferma" };
        const r = await sendNote(t, a.proposal_id);
        return { status: r.ok ? "done" : "refused", message: r.text };
      }
      const [structs, byStructure] = await Promise.all([gestoreStructures(t.user.structureIds), activeStructureNotices(t.user.structureIds)]);
      const multi = structs.length > 1;
      const all = structs.flatMap((s) => relevantNotices(byStructure.get(s.id), null).map((n) => ({ ...n, structureName: s.name })));
      if (all.length === 0) {
        t.widgets.push({ type: "info", text: t.c.text.noNotices });
        return { status: "no_notices" };
      }
      const which = (list: typeof all) => {
        t.widgets.push({ type: "rows", title: t.c.text.whichNotice, rows: list.map((n) => ({ title: noticeTarget(t, multi, n.structureName, n.fieldName), subtitle: n.text })) });
        return { status: "which_notice", candidates: list.map((n) => ({ notice_id: n.id, target: noticeTarget(t, multi, n.structureName, n.fieldName), text: n.text })) };
      };
      let found: typeof all;
      if (a.notice_id && all.some((n) => n.id === a.notice_id)) found = all.filter((n) => n.id === a.notice_id);
      else if (a.hint?.trim()) {
        const words = a.hint.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
        found = all.filter((n) => words.every((w) => `${n.text} ${n.fieldName ?? ""} ${n.structureName}`.toLowerCase().includes(w)));
      } else found = !a.notice_id && all.length === 1 ? all : [];
      if (found.length !== 1) return which(found.length > 1 ? found : all);
      const n = found[0]!;
      const id = newId();
      t.conv.scope.proposals[id] = { kind: "notice_remove", id, noticeId: n.id, createdAt: new Date().toISOString() };
      t.widgets.push({ type: "info", text: t.c.text.noticeRemoveInfo(noticeTarget(t, multi, n.structureName, n.fieldName), n.text) });
      t.widgets.push({
        type: "actions",
        actions: [
          t.act(t.c.label.removeNotice, "primary", "g_note_send", { proposalId: id }, { yes: true }),
          t.act(t.c.label.cancel, "ghost", "proposal_cancel", { proposalId: id }, { no: true }),
        ],
      });
      return { status: "confirmation_requested", proposal_id: id };
    },
  }),

  defineTool({
    name: "answer_move_request",
    roles: ["gestore"],
    enabled: () => domainConfig.moveRequests,
    description:
      "Risponde alla richiesta del giocatore di spostare la partita (avviso «Richiesta di spostamento»). answer 'accept' sposta la prenotazione al nuovo orario: mostra la conferma «Accetta lo spostamento» e accetta SOLO dopo la conferma esplicita del gestore in questo messaggio (un «sì» all'avviso). answer 'decline' rifiuta (reason facoltativo): la prenotazione resta com'è. Senza booking usa la prenotazione dell'ultimo avviso della chat o l'unica con una richiesta in attesa (nessuna: no_pending_request; più d'una: which_booking, non inventare il codice). Il giocatore viene avvisato dell'esito.",
    parameters: obj({ booking: str("Codice della prenotazione (CC-xxxx)"), answer: oneOf(["accept", "decline"], "accept = accetta lo spostamento, decline = rifiuta"), reason: str("Motivo del rifiuto (facoltativo)") }, ["answer"]),
    schema: z.object({ booking: z.string().min(3).max(64).optional(), answer: z.enum(["accept", "decline"]), reason: z.string().max(300).optional() }).strict(),
    async run(t, a) {
      const pending = await pendingMoveRequestsForStructures(t.user.structureIds);
      if (pending.size === 0) return { status: "no_pending_request" };
      // senza codice: l'ultimo avviso se e' una richiesta ancora in attesa, altrimenti l'unica richiesta in attesa (anche oltre i 7 giorni), altrimenti quale
      const fromNotice = !a.booking && t.conv.scope.lastNotice?.kind === "gestore.move_request" ? t.conv.scope.lastNotice.bookingId : undefined;
      const ref = a.booking ?? (fromNotice && pending.has(fromNotice) ? fromNotice : pending.size === 1 ? [...pending.keys()][0] : undefined);
      if (!ref) {
        return whichBooking(t, await upcomingFromIds([...pending.keys()]));
      }
      const r = await resolveGestoreBooking(t, ref, { relevant: () => true });
      if (r.status !== "ok") return { status: r.status === "not_found" ? "not_found" : "no_pending_request" };
      const b = r.booking;
      const req = pending.get(b.id);
      if (!req) return { status: "no_pending_request", booking: b.code };
      if (a.answer === "accept" && requireAuth(t, `moveans:${req.id}:accept`)) {
        const move = (await pendingMoveRequestsOf([b.id])).get(b.id);
        const to = move ? slotLabel(new Date(move.toStartAt), new Date(move.toEndAt)) : "";
        t.widgets.push({ type: "info", text: `Il giocatore chiede di spostare la prenotazione #${b.code} (${b.fieldName} · ${shortSlot(b.startAt)})${to ? ` a ${to}` : ""}.` });
        t.widgets.push({
          type: "actions",
          actions: [
            t.act(t.c.label.acceptMove, "primary", "g_move_answer", { requestId: req.id, bookingId: b.id, answer: "accept" }, { yes: true }),
            t.act(t.c.label.declineMove, "secondary", "g_move_answer", { requestId: req.id, bookingId: b.id, answer: "decline" }, { no: true }),
          ],
        });
        return { status: "confirmation_requested", booking: b.code, resolved_by: r.resolvedBy };
      }
      const done = await answerMoveCmd(t, req.id, a.answer, a.reason?.trim() || undefined);
      return { status: done.ok ? "done" : "refused", ...(done.status ? { result: done.status } : {}), message: done.text };
    },
  }),

  defineTool({
    name: "request_move",
    roles: ["gestore"],
    enabled: () => domainConfig.moveRequests,
    description:
      "Il gestore chiede al GIOCATORE di spostare la partita di una prenotazione a un altro giorno/ora, ed eventualmente a un altro campo della stessa struttura con lo stesso formato (field_id; default lo stesso campo). Con date e time propone la richiesta e chiede conferma «Invia richiesta»; con proposal_id e conferma esplicita nel messaggio la invia al giocatore. La prenotazione NON cambia finché il giocatore non risponde (l'esito arriva come avviso; se tace viene chiamato): non dire mai che è spostata. Se il giocatore rifiuta vale on_decline (keep: resta com'è; cancel: la prenotazione viene annullata): se il gestore non l'ha detto lo strumento glielo chiede. Non sceglierlo tu. Senza booking usa la prenotazione dell'ultimo avviso della chat o l'unica dei prossimi 7 giorni (più d'una: which_booking, non inventare il codice). L'esito dell'orario attuale è facoltativo: NON chiederlo mai; passa old_slot_outcome (busy occupato da terzi, closed chiuso con una nota obbligatoria, open torna disponibile) solo se il gestore lo dice da sé; senza, l'orario attuale torna «Da verificare». Risposte: confirmation_requested, on_decline_required, request_pending, same_slot, start_in_past, start_not_aligned, booking_not_active, invalid_field, no_player.",
    parameters: obj({
      booking: str("Codice della prenotazione (CC-xxxx)"),
      date: str("Nuova data YYYY-MM-DD (risolvi 'venerdi', 'domani' dalla data odierna)"),
      time: str("Nuova ora di inizio HH:MM (24h)"),
      field_id: str("Identificativo del campo di arrivo (solo se cambia campo)"),
      note: str("Messaggio facoltativo per il giocatore (max 300 caratteri)"),
      on_decline: str("Se il giocatore rifiuta: keep (la prenotazione resta com'è) oppure cancel (la prenotazione viene annullata). Non sceglierlo tu: chiedilo al gestore"),
      old_slot_outcome: str("Facoltativo, solo se il gestore lo dice da sé, mai da chiedere: esito del vecchio orario (se il giocatore accetta; con on_decline cancel anche se rifiuta): busy, closed oppure open. Senza, torna «Da verificare»"),
      old_slot_note: str("Nota (obbligatoria con closed)"),
      proposal_id: str("Per confermare una proposta già mostrata"),
    }),
    schema: z
      .object({
        booking: z.string().min(3).max(64).optional(),
        date: YMD.optional(),
        time: HM.optional(),
        field_id: UUID.optional(),
        note: z.string().max(300).optional(),
        on_decline: z.enum(["keep", "cancel"]).optional(),
        old_slot_outcome: z.enum(["busy", "closed", "open"]).optional(),
        old_slot_note: z.string().max(300).optional(),
        proposal_id: z.string().optional(),
      })
      .strict(),
    async run(t, a) {
      if (a.proposal_id) {
        if (requireAuth(t, `move:${a.proposal_id}`)) return { status: "authorization_required", hint: "mostra prima la proposta e attendi la conferma" };
        const r = await sendMoveRequest(t, a.proposal_id);
        return { status: r.ok ? "sent" : "refused", message: r.text };
      }
      if (!a.date || !a.time) return { status: "date_time_required", hint: "chiedi a che giorno e a che ora vuole spostare la partita" };
      const r = await resolveGestoreBooking(t, a.booking, { relevant: bookable(t) });
      if (r.status === "not_found" || r.status === "no_upcoming_bookings") return { status: r.status };
      if (r.status === "which_booking") return whichBooking(t, r.candidates);
      const b = r.booking;
      if (b.status !== "BOOKED" || b.startAt.getTime() <= Date.now()) return { status: "booking_not_active", booking: b.code };
      const ymd = parseYMD(a.date);
      const hm = parseHHMM(a.time);
      // niente normalizzazione («31 febbraio», «25:00»): una data o un'ora impossibili si rifiutano
      const daysIn = new Date(Date.UTC(ymd.year, ymd.month, 0)).getUTCDate();
      if (ymd.month < 1 || ymd.month > 12 || ymd.day < 1 || ymd.day > daysIn || hm.hour > 23 || hm.minute > 59) return { status: "invalid_date_time", hint: "chiedi di nuovo giorno e ora" };
      const start = localToUtc(ymd.year, ymd.month, ymd.day, hm.hour, hm.minute);
      if (start.getTime() <= Date.now()) return { status: "start_in_past" };
      if (!isHalfHour(start)) return { status: "start_not_aligned", hint: "le partite iniziano solo all'ora esatta o alla mezz'ora (es. 18:00 o 18:30): chiedi quale orario vicino va bene" };
      const info = await moveTargetsOf(b.id);
      if (!info) return { status: "not_found" };
      if (!info.userId) return { status: "no_player", booking: b.code };
      const toFieldId = a.field_id ?? info.fieldId;
      const target = info.targets.find((f) => f.id === toFieldId);
      if (!target) return { status: "invalid_field", hint: "il campo deve essere attivo, della stessa struttura e con lo stesso formato", fields: info.targets.map((f) => ({ id: f.id, name: f.name })) };
      if (start.getTime() === b.startAt.getTime() && toFieldId === info.fieldId) return { status: "same_slot" };
      if (await pendingRequestRow(b.id)) return { status: "request_pending", booking: b.code };
      const mc = moveCopy(t.brand);
      // che cosa succede se il giocatore rifiuta si chiede prima dell'orario attuale, come nel form (Trello #111)
      if (!a.on_decline) {
        t.widgets.push({ type: "info", text: mc.declineQuestion });
        return { status: "on_decline_required", hint: "domanda già mostrata: non ripeterla. Alla risposta richiama request_move con gli stessi dati e on_decline (keep = la prenotazione resta com'è, cancel = la prenotazione viene annullata). Non sceglierlo tu." };
      }
      const onDecline = a.on_decline;
      if (a.old_slot_outcome === "closed" && !a.old_slot_note?.trim()) {
        t.widgets.push({ type: "info", text: mc.noteRequired });
        return { status: "old_slot_note_required", hint: "nota già chiesta: non ripetere la domanda" };
      }
      const id = newId();
      t.conv.scope.proposals[id] = { kind: "move", id, bookingId: b.id, startAt: start.toISOString(), fieldId: toFieldId, ...(a.note?.trim() ? { note: a.note.trim() } : {}), ...(a.old_slot_outcome ? { oldSlot: { outcome: a.old_slot_outcome, ...(a.old_slot_note?.trim() ? { note: a.old_slot_note.trim() } : {}) } } : {}), onDecline, createdAt: new Date().toISOString() };
      const end = new Date(start.getTime() + SLOT_MS);
      const newField = toFieldId !== info.fieldId ? ` · ${target.name}` : "";
      const price = toFieldId !== info.fieldId && target.price90Cents !== info.priceCents ? ` · ${euro(target.price90Cents)}` : "";
      t.widgets.push({
        type: "info",
        text: `Chiedo al giocatore di spostare la prenotazione #${b.code} (${b.fieldName} · ${shortSlot(b.startAt)}) a ${slotLabel(start, end)}${newField}${price}.${a.note?.trim() ? ` Messaggio: «${a.note.trim()}»` : ""}`,
      });
      t.widgets.push({ type: "info", text: mc.declineLine(onDecline) });
      if (a.old_slot_outcome) t.widgets.push({ type: "info", text: mc.outcomeLine(a.old_slot_outcome, a.old_slot_note?.trim() || undefined, onDecline) });
      if (a.old_slot_outcome === "open") t.widgets.push({ type: "info", text: onDecline === "cancel" ? mc.openInfoCancel : mc.openInfo });
      t.widgets.push({
        type: "actions",
        actions: [
          t.act(t.c.label.sendMoveRequest, "primary", "g_move_send", { proposalId: id, bookingId: b.id }, { yes: true }),
          t.act(t.c.label.cancel, "ghost", "proposal_cancel", { proposalId: id }, { no: true }),
        ],
      });
      return { status: "confirmation_requested", proposal_id: id, booking: b.code, resolved_by: r.resolvedBy, ...(price ? { new_price: euro(target.price90Cents) } : {}) };
    },
  }),

  defineTool({
    name: "cancel_booking",
    roles: ["gestore"],
    description:
      "Annulla SUBITO una prenotazione già effettuata perché la struttura non può più ospitarla: il giocatore riceve «Prenotazione annullata» con il motivo (e gli si offre di cercare un altro campo alla stessa ora) e l'orario resta bloccato in calendario. Motivi: 'closure' (chiusura), 'already_busy' (prenotazione esterna), 'other' (altro BLOCCANTE: details OBBLIGATORI, il giocatore leggerà il motivo). Se il gestore segnala «altro», chiedi il motivo e se impedisce di giocare: se impedisce di giocare usa questo tool, se si può giocare lo stesso usa add_booking_note (la prenotazione resta valida, decide il giocatore). Senza booking usa la prenotazione dell'ultimo avviso della chat (meno di 48 ore) o l'unica dei prossimi 7 giorni (più d'una: which_booking, non inventare il codice). Senza reason mostra le opzioni; con reason chiede conferma 'Annulla la prenotazione'. L'annullamento avviene solo dopo conferma esplicita.",
    parameters: obj({ booking: str("Codice della prenotazione (CC-xxxx); omesso: quella dell'ultimo avviso della chat o l'unica dei prossimi 7 giorni"), reason: oneOf(["closure", "already_busy", "other"], "Chiusura, prenotazione esterna o altro"), details: str("Motivo a parole (obbligatorio con 'other')"), confirmed: bool("Il gestore ha appena confermato l'invio") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional(), reason: z.enum(["already_busy", "closure", "other"]).optional(), details: z.string().max(500).optional(), confirmed: z.boolean().optional() }).strict(),
    async run(t, a) {
      const r = await resolveGestoreBooking(t, a.booking, { relevant: bookable(t) });
      if (r.status === "not_found" || r.status === "no_upcoming_bookings") return { status: r.status };
      if (r.status === "which_booking") return whichBooking(t, r.candidates);
      const b = r.booking;
      const by = { resolved_by: r.resolvedBy };
      // scelta senza codice: la conferma dice quale (campo e orario), così un errore si vede
      const where = r.resolvedBy === "code" ? undefined : `${b.fieldName} · ${shortSlot(b.startAt)}`;
      if (!a.reason) {
        t.widgets.push({
          type: "actions",
          actions: [
            t.act(t.c.label.reasonExternal, "secondary", "conflict_report", { bookingId: b.id, reason: "already_busy", details: a.details }),
            t.act(t.c.label.reasonClosure, "secondary", "conflict_report", { bookingId: b.id, reason: "closure", details: a.details }),
            // «Altro» passa sempre dalla domanda (motivo e se impedisce di giocare): mai un testo già pronto
            t.act("Altro", "secondary", "conflict_report", { bookingId: b.id, reason: "other" }),
          ],
        });
        return { status: "reason_requested", booking: b.code, ...by };
      }
      // «Altro» senza motivo: il modello lo chiede a parole, nessuna conferma e nessuna scrittura
      if (otherDetailsMissing(a.reason, a.details)) return { status: "details_required", booking: b.code, ...by };
      if (requireAuth(t, `conflict:${b.id}:${a.reason}`)) {
        // il testo che il giocatore leggerà, prima del bottone di invio
        t.widgets.push({ type: "info", text: conflictConfirmText(b.code, { reason: a.reason, details: a.details?.trim(), where }) });
        t.widgets.push({
          type: "actions",
          actions: [t.act("Annulla la prenotazione", "primary", "conflict_report", { bookingId: b.id, reason: a.reason, details: a.details, confirm: true }, { yes: true })],
        });
        return { status: "confirmation_requested", booking: b.code, ...by };
      }
      {
        const r = await sendConflict(t, b.id, a.reason, a.details);
        return { status: r.ok ? "done" : "refused", message: r.text };
      }
    },
  }),
];
