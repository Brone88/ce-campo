/** Search lifecycle: recap preview, immutable snapshot, cancellation (docs/01 §2, UC03/04/11). */
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { OperationChannel, OptionProgress, ViewOptionState } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { runInOperation, startOperation } from "../metering";
import { evaluateSearch } from "./availability";
import { closeCheckOps } from "./arbitration";
import { buildStructureList, loadCatalog, structureOrder, type CatalogField, type Criteria, type ListedStructure } from "./catalog";
import { SLOT_MS } from "./config";
import { isHalfHour } from "./time";
import { startInWindow } from "./grid";
import { isPlayerStartAvailable } from "./calendar";
import { groupPhotoUrls, optionPhotoUrls } from "./field-photo";
import { ProfileError, resolveStructurePrefs } from "./profiles";
import { finishSearchOp } from "./metering";
import { loadCheckProgress } from "./progress";
import { ACTIVE_BOOKING, ACTIVE_SEARCH, cancelOrphanChecks } from "./slots";
import { cleanEventNote, isGestoreNoteSource } from "./external";
import { searchLimits } from "./search-limits";
import { audit, pgCode, runTx, type Ctx, type Tx } from "./tx";

const { users, playerPrefs, searches, searchOptions, bookings, fields, structures, externalEvents } = schema;

export interface SearchDraft {
  /** Exact start (UTC instant). Duration is fixed at 90 minutes. */
  startAt: Date | string;
  footballType?: number | null;
  environment?: "indoor" | "outdoor" | null;
  maxPriceCents?: number | null;
  radiusKm?: number;
  /** Search location; defaults to the player's home. */
  location?: { lat: number; lng: number } | null;
  /** Ricerca su una sola struttura (tab «Calendario», D58): solo i suoi campi del formato; raggio, ambiente, prezzo e preferenze non valgono. */
  structureId?: string | null;
}

/** Per-search overrides of the profile (mode chosen on the form or in chat). */
export interface SearchOverrides {
  mode?: "auto" | "manual";
  orderedStructureIds?: string[];
  excludedStructureIds?: string[];
  /** Profilo di strutture usato come base al posto della preferenza personale (Trello #100). */
  profileId?: string;
}

export type VerificationMissing = Array<"email" | "phone" | "identity">;

export interface SearchPlan {
  startAt: Date;
  endAt: Date;
  mode: "auto" | "manual";
  criteria: Criteria;
  list: ListedStructure[];
  effectiveFirstChoiceStructureId: string | null;
  orderedStructureIds: string[];
  excludedStructureIds: string[];
  /** Profilo di strutture da cui arrivano ordine ed esclusioni di base; null = preferenza personale. */
  profile: { id: string; name: string } | null;
  /** Ricerca su una sola struttura (D58); null = ricerca normale. */
  structureId: string | null;
}

export type PlanError = { error: "invalid_start" | "start_in_past" | "start_too_far" | "start_not_aligned" | "user_not_found" | "football_type_required" | "unknown_profile" | "unknown_structure" | "calendar_hidden" | "outside_hours" | "not_available" };

/** Il catalogo ristretto a una struttura (ricerca singola); senza `structureId` resta intero. */
function scopedCatalog(catalog: CatalogField[], structureId: string | null | undefined): CatalogField[] {
  return structureId ? catalog.filter((f) => f.structureId === structureId) : catalog;
}

export async function verificationMissing(userId: string): Promise<VerificationMissing | "user_not_found"> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) return "user_not_found";
  const missing: VerificationMissing = [];
  if (!u.emailVerifiedAt) missing.push("email");
  if (!u.phoneVerifiedAt || !u.phoneE164) missing.push("phone");
  if (!u.identityVerifiedAt) missing.push("identity");
  return missing;
}

export async function buildPlan(
  userId: string,
  draft: SearchDraft,
  overrides?: SearchOverrides,
): Promise<SearchPlan | PlanError> {
  const startAt = new Date(draft.startAt);
  if (Number.isNaN(startAt.getTime())) return { error: "invalid_start" };
  if (startAt.getTime() <= Date.now()) return { error: "start_in_past" };
  if (startAt.getTime() > Date.now() + searchLimits.horizonDays * 86_400_000) return { error: "start_too_far" };
  // il giocatore prenota solo con inizio alle :00 o alle :30 (Trello #123)
  if (!isHalfHour(startAt)) return { error: "start_not_aligned" };
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) return { error: "user_not_found" };
  const [prefs] = await db.select().from(playerPrefs).where(eq(playerPrefs.userId, userId));

  const ov = overrides ?? {};
  let resolved: Awaited<ReturnType<typeof resolveStructurePrefs>>;
  try {
    resolved = await resolveStructurePrefs(userId, ov.profileId);
  } catch (e) {
    if (e instanceof ProfileError) return { error: e.code as "unknown_profile" };
    throw e;
  }
  const orderedStructureIds = ov.orderedStructureIds ?? resolved.ordered;
  const excludedStructureIds = ov.excludedStructureIds ?? resolved.excluded;
  const mode = ov.mode ?? (prefs?.automaticBookingDefault ? "auto" : "manual");

  // ricerca su una sola struttura: e' la prima scelta e basta; raggio, ambiente, prezzo e preferenze non valgono (D58)
  const single = draft.structureId ?? null;
  if (single) {
    const [st] = await db.select({ status: structures.status, visible: structures.playerCalendarVisible }).from(structures).where(eq(structures.id, single));
    if (!st || st.status !== "active") return { error: "unknown_structure" };
    if (!st.visible) return { error: "calendar_hidden" };
  }

  const home = prefs?.homeLat != null && prefs.homeLng != null ? { lat: prefs.homeLat, lng: prefs.homeLng } : null;
  const criteria: Criteria = {
    footballType: draft.footballType !== undefined ? draft.footballType : (prefs?.footballType ?? null),
    environment: draft.environment ?? null,
    maxPriceCents: draft.maxPriceCents !== undefined ? draft.maxPriceCents : (prefs?.maxPriceCents ?? null),
    radiusKm: draft.radiusKm ?? prefs?.radiusKm ?? 10,
    location: draft.location !== undefined ? draft.location : home,
  };
  // the format is part of every search: the structures offer it, the manager is asked about it
  if (criteria.footballType == null) return { error: "football_type_required" };
  const catalog = await loadCatalog();
  // l'inizio deve cadere negli orari di apertura (la fine puo' sforare): una struttura sola = errore, piu' strutture = fuori dalla ricerca
  const scoped = scopedCatalog(catalog, single);
  if (single && scoped[0] && !startInWindow(startAt, scoped[0])) return { error: "outside_hours" };
  // ricerca singola: solo gli orari che il gestore ha dichiarato liberi (D67); occupato e sconosciuto non si distinguono
  if (single && scoped.some((f) => f.footballType === criteria.footballType) && !(await isPlayerStartAvailable(single, criteria.footballType, startAt))) return { error: "not_available" };
  const listed = single
    ? buildStructureList(scoped, [], [], { footballType: criteria.footballType, radiusKm: criteria.radiusKm })
    : buildStructureList(catalog, orderedStructureIds, excludedStructureIds, criteria);
  const list = listed.filter((st) => startInWindow(startAt, st.fields[0]!));
  return {
    startAt,
    endAt: new Date(startAt.getTime() + SLOT_MS),
    mode,
    criteria,
    list,
    effectiveFirstChoiceStructureId: list[0]?.structureId ?? null,
    orderedStructureIds,
    excludedStructureIds,
    profile: resolved.profile,
    structureId: single,
  };
}

/** A structure that passes the filters, whether or not the plan includes it (profile exclusions, per-search choice). */
/** `unavailableReason`: il motivo «Altro» che il gestore ha scritto per un'occupazione (Trello #125, D56); solo con `availability = unavailable`. */
export type PreviewAvailability = { availability: "closed" | "unavailable" | null; closedReason: string | null; unavailableReason: string | null };
export type PreviewCandidate = Omit<ListedStructure, "rank" | "fields"> & { photoUrl: string | null; included: boolean } & PreviewAvailability;

export interface SearchPreview extends Omit<SearchPlan, "list"> {
  /** Each structure carries the photo the player sees for the searched format (preferred active field, else first). */
  list: Array<ListedStructure & { photoUrl: string | null } & PreviewAvailability>;
  /** Every structure passing the filters in preference order, the excluded ones too (`included: false`): the per-search list can re-enable them. */
  candidates: PreviewCandidate[];
  /** The whole catalog in the completed preference order (ranked first, then by name). */
  fullOrder: string[];
  verification: { ok: boolean; missing: VerificationMissing };
}

/**
 * Disponibilita' di ogni struttura nello slot cercato, sui soli campi che passano i filtri (due letture in tutto, nessuna per campo):
 * `closed` = ogni campo e' chiuso (evento chiuso attivo o slot CLOSED), con il motivo come per `unavailableReadByStructure`;
 * `unavailable` = ogni campo e' prenotato, chiuso o occupato da un evento esterno; altrimenti niente (c'e' posto, o non lo si sa).
 * Stesso ordine di `slotInfo`: la prenotazione vince sulla chiusura, la chiusura sull'occupazione; il blocco di uno spostamento non conta.
 */
async function slotAvailability(structuresList: ListedStructure[], startAt: Date, endAt: Date): Promise<Map<string, PreviewAvailability>> {
  const out = new Map<string, PreviewAvailability>();
  const fieldIds = [...new Set(structuresList.flatMap((st) => st.fields.map((f) => f.fieldId)))];
  if (fieldIds.length === 0) return out;
  const [evs, bks, rows] = await Promise.all([
    db
      .select()
      .from(externalEvents)
      .where(and(inArray(externalEvents.fieldId, fieldIds), isNull(externalEvents.releasedAt), lt(externalEvents.startAt, endAt), gt(externalEvents.endAt, startAt))),
    db
      .select({ fieldId: bookings.fieldId })
      .from(bookings)
      .where(and(inArray(bookings.fieldId, fieldIds), inArray(bookings.status, [...ACTIVE_BOOKING]), lt(bookings.startAt, endAt), gt(bookings.endAt, startAt))),
    db
      .select({ fieldId: schema.slotStates.fieldId, state: schema.slotStates.state })
      .from(schema.slotStates)
      .where(and(inArray(schema.slotStates.fieldId, fieldIds), eq(schema.slotStates.startAt, startAt), eq(schema.slotStates.endAt, endAt), inArray(schema.slotStates.state, ["CLOSED", "EXTERNAL_BUSY"]))),
  ]);
  const booked = new Set(bks.map((b) => b.fieldId));
  for (const st of structuresList) {
    const kinds = st.fields.map((f) => {
      const mine = evs.filter((e) => e.fieldId === f.fieldId);
      const row = rows.find((r) => r.fieldId === f.fieldId)?.state;
      // la prenotazione vince sulla chiusura (come slotInfo)
      const closed = !booked.has(f.fieldId) && (mine.some((e) => e.kind === "closed") || row === "CLOSED");
      const external = mine.some((e) => e.source !== "move_hold") || row === "EXTERNAL_BUSY";
      return { closed, blocked: booked.has(f.fieldId) || closed || external };
    });
    if (kinds.length === 0) continue;
    if (kinds.every((k) => k.closed)) {
      const closedEvs = st.fields.flatMap((f) => evs.filter((e) => e.fieldId === f.fieldId && e.kind === "closed"));
      out.set(st.structureId, { availability: "closed", closedReason: closedReasonOf(closedEvs), unavailableReason: null });
    } else if (kinds.every((k) => k.blocked)) {
      // almeno un campo ha un motivo «Altro»: l'unico testo distinto lo legge chi cerca
      out.set(st.structureId, { availability: "unavailable", closedReason: null, unavailableReason: publicReasonOf(st.fields.flatMap((f) => evs.filter((e) => e.fieldId === f.fieldId))) });
    }
  }
  return out;
}

/** true se l'utente ha gia' creato il massimo di ricerche nell'ultima ora o nelle ultime 24 (Trello #155). */
async function searchQuotaReached(userId: string, tx: Pick<Tx, "select"> = db): Promise<boolean> {
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const [n] = await tx
    .select({ day: sql<number>`count(*)::int`, hour: sql<number>`(count(*) filter (where ${searches.createdAt} > ${hourAgo}::timestamptz))::int` })
    .from(searches)
    .where(and(eq(searches.userId, userId), gt(searches.createdAt, new Date(Date.now() - 86_400_000))));
  return n!.hour >= searchLimits.perHour || n!.day >= searchLimits.perDay;
}

/** UC03 recap data: inherited mode, filtered list with the effective first choice. Creates nothing. */
export async function previewSearch(
  userId: string,
  draft: SearchDraft,
  overrides?: SearchOverrides,
): Promise<SearchPreview | PlanError | { error: "too_many_searches" }> {
  const plan = await buildPlan(userId, draft, overrides);
  if ("error" in plan) return plan;
  // detto gia' nell'anteprima: in chat il riepilogo da confermare non esce per una ricerca che non puo' partire
  if (await searchQuotaReached(userId)) return { error: "too_many_searches" };
  const missing = await verificationMissing(userId);
  const m = missing === "user_not_found" ? [] : missing;
  const footballType = plan.criteria.footballType;
  const catalog = scopedCatalog(await loadCatalog(), plan.structureId);
  const excluded = new Set(plan.structureId ? [] : plan.excludedStructureIds);
  const everyone = plan.structureId
    ? buildStructureList(catalog, [], [], { footballType: plan.criteria.footballType, radiusKm: plan.criteria.radiusKm })
    : buildStructureList(catalog, plan.orderedStructureIds, [], plan.criteria);
  const photos =
    footballType == null
      ? new Map<string, string | null>()
      : await groupPhotoUrls(everyone.map((st) => ({ structureId: st.structureId, footballType })));
  const photoOf = (id: string) => (footballType == null ? null : (photos.get(`${id}:${footballType}`) ?? null));
  const avail = await slotAvailability(everyone, plan.startAt, plan.endAt);
  // fuori orario di apertura: «Chiuso», senza motivo, fuori dalla ricerca
  const outOfHours = new Set(everyone.filter((st) => !startInWindow(plan.startAt, st.fields[0]!)).map((st) => st.structureId));
  const availOf = (id: string): PreviewAvailability =>
    outOfHours.has(id) ? { availability: "closed", closedReason: null, unavailableReason: null } : avail.get(id) ?? { availability: null, closedReason: null, unavailableReason: null };
  const list = plan.list.map((st) => ({ ...st, photoUrl: photoOf(st.structureId), ...availOf(st.structureId) }));
  const candidates = everyone.map(({ rank: _rank, fields: _fields, ...st }) => ({ ...st, photoUrl: photoOf(st.structureId), included: !excluded.has(st.structureId), ...availOf(st.structureId) }));
  return { ...plan, list, candidates, fullOrder: structureOrder(catalog, plan.orderedStructureIds), verification: { ok: m.length === 0, missing: m } };
}

/** One row per structure: the legs (one per field) of a (search, structure) group, aggregated. */
export interface SearchStructureOption {
  structureId: string;
  structureName: string;
  rank: number;
  state: ViewOptionState;
  /** The leg the player can accept or decline (`available`), otherwise null. */
  optionId: string | null;
  /** The field of the available or booked leg, otherwise null (the manager has not chosen yet). */
  fieldId: string | null;
  fieldName: string | null;
  fieldCount: number;
  /** Ids dei campi delle gambe della struttura (per gli avvisi di campo, Trello #63). */
  fieldIds: string[];
  /** Price of the assigned field, otherwise null. */
  priceCents: number | null;
  priceMinCents: number;
  priceMaxCents: number;
  footballType: number;
  /** Foto del campo assegnato, o del campo che rappresenta il formato nella struttura; null = nessuna foto. */
  photoUrl: string | null;
  /** Dove sta il contatto con la struttura mentre l'opzione e' `pending`; null altrimenti (valorizzato da getSearch). */
  progress: OptionProgress | null;
  /** Esito finale di un'opzione non disponibile: «nessuna risposta» o «chiusa» (la struttura ha chiuso quegli orari); null altrimenti. */
  outcome: "noAnswer" | "closed" | null;
  /** Motivo della chiusura scritto dal gestore (solo `closed`, una sola nota); null altrimenti. */
  closedReason: string | null;
  /** Motivo «Altro» di un'occupazione (Trello #125, D56): solo per le opzioni non disponibili e non chiuse; null altrimenti. */
  unavailableReason: string | null;
  startAt: Date;
  endAt: Date;
  /** Orario proposto al posto di quello richiesto da una verifica con risposta «no» (Trello #99): l'inizio richiesto; null altrimenti. */
  alternativeTo: Date | null;
}

export type SearchLeg = typeof searchOptions.$inferSelect & { fieldName: string; structureName: string; footballType: number };

export interface SearchView {
  id: string;
  userId: string;
  status: (typeof searches.$inferSelect)["status"];
  mode: "auto" | "manual";
  startAt: Date;
  endAt: Date;
  createdAt: Date;
  effectiveFirstChoiceStructureId: string | null;
  snapshot: unknown;
  /** All options resolved to a dead end: the search is closed as NO_AVAILABILITY (UC10). Kept for API compatibility. */
  exhausted: boolean;
  /** Grouped by structure, in the player's order. */
  options: SearchStructureOption[];
  /** The underlying rows, one per field. */
  legs: SearchLeg[];
  bookingId: string | null;
}

const STATE_PRIORITY = ["booked", "available", "pending", "lost", "external", "unavailable"] as const;

export function groupLegs(legs: SearchLeg[]): SearchStructureOption[] {
  const groups = new Map<string, SearchLeg[]>();
  for (const l of legs) groups.set(l.structureId, [...(groups.get(l.structureId) ?? []), l]);
  const out: SearchStructureOption[] = [];
  for (const [structureId, ls] of groups) {
    const dbState = STATE_PRIORITY.find((st) => ls.some((l) => l.state === st)) ?? "unavailable";
    // «No, continua» del giocatore: nel DB resta `unavailable` con `declinedAt`, la vista lo distingue.
    // Vince su lost/external delle altre gambe: la struttura l'ha rifiutata il giocatore.
    const live = ["booked", "available", "pending"].includes(dbState);
    const state: ViewOptionState = !live && ls.some((l) => l.declinedAt != null) ? "declined" : dbState;
    const assigned = ls.find((l) => l.state === "booked") ?? ls.find((l) => l.state === "available");
    const liveLegs = ls.filter((l) => ["pending", "available", "booked"].includes(l.state));
    const prices = (liveLegs.length > 0 ? liveLegs : ls).map((l) => l.priceCents);
    // without an assigned leg the card shows the requested time, not an alternative one (Trello #99)
    const first = ls.find((l) => l.alternativeTo == null) ?? ls[0]!;
    out.push({
      structureId,
      structureName: first.structureName,
      rank: first.rank,
      state,
      optionId: ls.find((l) => l.state === "available")?.id ?? null,
      fieldId: assigned?.fieldId ?? null,
      fieldName: assigned?.fieldName ?? null,
      fieldCount: new Set(ls.map((l) => l.fieldId)).size,
      fieldIds: [...new Set(ls.map((l) => l.fieldId))],
      priceCents: assigned?.priceCents ?? null,
      priceMinCents: Math.min(...prices),
      priceMaxCents: Math.max(...prices),
      footballType: first.footballType,
      photoUrl: null, // valorizzata da getSearch (serve il db)
      progress: null, // idem
      outcome: null, // idem
      closedReason: null, // idem
      unavailableReason: null, // idem
      startAt: (assigned ?? first).startAt,
      endAt: (assigned ?? first).endAt,
      alternativeTo: assigned?.alternativeTo ?? null,
    });
  }
  return out.sort((a, b) => a.rank - b.rank || a.structureName.localeCompare(b.structureName));
}

/** Il motivo di una chiusura: l'unica nota distinta e non vuota delle chiusure scritte dal gestore; piu note diverse = nessun motivo. */
function closedReasonOf(evs: Array<{ source: string | null; note: string | null }>): string | null {
  const notes = new Set(
    evs.filter((e) => isGestoreNoteSource(e.source)).map((e) => cleanEventNote(e.source, e.note?.trim())).filter((n): n is string => !!n),
  );
  return notes.size === 1 ? [...notes][0]! : null;
}

/** Il motivo «Altro» di un'occupazione: l'unico `publicNote` distinto e non vuoto degli eventi dati; testi diversi = nessun motivo. */
function publicReasonOf(evs: Array<{ publicNote: string | null }>): string | null {
  const notes = new Set(evs.map((e) => e.publicNote?.trim()).filter((n): n is string => !!n));
  return notes.size === 1 ? [...notes][0]! : null;
}

export interface UnavailableRead {
  /** Ogni gamba e' chiusa: «Chiuso» vince su ogni motivo «Altro». */
  closed: boolean;
  /** Il motivo della chiusura (solo con `closed`). */
  reason: string | null;
  /** Il motivo «Altro» di almeno una gamba occupata (null se `closed`). */
  unavailableReason: string | null;
}

/**
 * Una lettura sola per le opzioni non disponibili (stato `unavailable` o `external`): se ogni gamba ha lo slot dentro una chiusura attiva
 * del suo campo e' `closed`, con il motivo = l'unica nota distinta e non vuota delle chiusure scritte dal gestore (web, chat o telefono, anche la
 * «no» a una verifica; mai le note di `conflict_report`, `move_hold` o dell'occupazione; piu note diverse = nessun motivo). Altrimenti
 * `unavailableReason` e' il motivo «Altro» (`public_note`) delle occupazioni che toccano almeno una gamba: un solo testo distinto, o null.
 */
async function unavailableReadByStructure(legs: SearchLeg[], grouped: SearchStructureOption[]): Promise<Map<string, UnavailableRead>> {
  const out = new Map<string, UnavailableRead>();
  // «external»: una ricerca nuova su un orario gia' occupato nasce cosi'; anche li chi cerca legge il motivo «Altro»
  const cand = grouped.filter((o) => (o.state === "unavailable" || o.state === "external") && !legs.some((l) => l.structureId === o.structureId && l.declinedAt != null));
  if (cand.length === 0) return out;
  const candIds = new Set(cand.map((o) => o.structureId));
  const cLegs = legs.filter((l) => candIds.has(l.structureId));
  const evs = await db
    .select()
    .from(externalEvents)
    .where(
      and(
        inArray(externalEvents.fieldId, [...new Set(cLegs.map((l) => l.fieldId))]),
        isNull(externalEvents.releasedAt),
        or(...cLegs.map((l) => and(lt(externalEvents.startAt, l.endAt), gt(externalEvents.endAt, l.startAt)))),
      ),
    );
  for (const o of cand) {
    const own = cLegs.filter((l) => l.structureId === o.structureId);
    const per = own.map((l) => evs.filter((e) => e.fieldId === l.fieldId && e.startAt < l.endAt && e.endAt > l.startAt));
    const perClosed = per.map((x) => x.filter((e) => e.kind === "closed"));
    if (perClosed.every((x) => x.length > 0)) out.set(o.structureId, { closed: true, reason: closedReasonOf(perClosed.flat()), unavailableReason: null });
    else out.set(o.structureId, { closed: false, reason: null, unavailableReason: publicReasonOf(per.flat()) });
  }
  return out;
}

export async function getSearch(searchId: string): Promise<SearchView | undefined> {
  const [s] = await db.select().from(searches).where(eq(searches.id, searchId));
  if (!s) return undefined;
  const opts = await db
    .select({ o: searchOptions, fieldName: fields.name, footballType: fields.footballType, structureName: structures.name })
    .from(searchOptions)
    .innerJoin(fields, eq(fields.id, searchOptions.fieldId))
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(eq(searchOptions.searchId, searchId))
    .orderBy(asc(searchOptions.rank), asc(fields.name));
  const [b] = await db.select({ id: bookings.id }).from(bookings).where(eq(bookings.searchId, searchId));
  const exhausted = s.status === "NO_AVAILABILITY";
  const legs: SearchLeg[] = opts.map((x) => ({ ...x.o, fieldName: x.fieldName, structureName: x.structureName, footballType: x.footballType }));
  const grouped = groupLegs(legs);
  const photos = await optionPhotoUrls(grouped);
  // avanzamento del contatto: solo per le opzioni in attesa (la verifica e' una per struttura, condivisa dalle sue gambe)
  const checkOf = (structureId: string, states: string[]) => legs.find((l) => l.structureId === structureId && l.checkId && states.includes(l.state))?.checkId ?? null;
  const checkIds = grouped.flatMap((o) => {
    const id = o.state === "pending" ? checkOf(o.structureId, ["pending"]) : o.state === "unavailable" ? checkOf(o.structureId, ["unavailable"]) : null;
    return id ? [id] : [];
  });
  const progress = await loadCheckProgress([...new Set(checkIds)]);
  const closed = await unavailableReadByStructure(legs, grouped);
  const options = grouped.map((o, i) => {
    const check = o.state === "pending" ? checkOf(o.structureId, ["pending"]) : o.state === "unavailable" ? checkOf(o.structureId, ["unavailable"]) : null;
    const p = check ? progress.get(check) : undefined;
    return {
      ...o,
      photoUrl: photos[i] ?? null,
      progress: o.state === "pending" ? (p?.progress ?? null) : null,
      // «chiuso» (derivato, mai salvato) vince su «nessuna risposta»; declined/lost non passano da qui; external porta solo il motivo «Altro»
      outcome: (o.state === "unavailable" ? (closed.get(o.structureId)?.closed ? "closed" : (p?.outcome ?? null)) : null) as "noAnswer" | "closed" | null,
      closedReason: o.state === "unavailable" ? (closed.get(o.structureId)?.reason ?? null) : null,
      // «Altro»: il motivo di un'occupazione, solo per le opzioni non chiuse (unavailable o external)
      unavailableReason: o.state === "unavailable" || o.state === "external" ? (closed.get(o.structureId)?.unavailableReason ?? null) : null,
    };
  });
  return {
    id: s.id,
    userId: s.userId,
    status: s.status,
    mode: s.mode,
    startAt: s.startAt,
    endAt: s.endAt,
    createdAt: s.createdAt,
    effectiveFirstChoiceStructureId: s.effectiveFirstChoiceStructureId,
    snapshot: s.snapshot,
    exhausted,
    options,
    legs,
    bookingId: b?.id ?? null,
  };
}

export async function getActiveSearch(userId: string): Promise<SearchView | undefined> {
  const [s] = await db
    .select({ id: searches.id })
    .from(searches)
    .where(and(eq(searches.userId, userId), inArray(searches.status, [...ACTIVE_SEARCH])));
  return s ? getSearch(s.id) : undefined;
}

/** The player's most recent search, whatever its status, with the names of the structures it covered. */
export async function getLastSearch(
  userId: string,
): Promise<{ id: string; status: SearchView["status"]; startAt: Date; endAt: Date; updatedAt: Date; footballType: number | null; structures: string[] } | undefined> {
  const [s] = await db.select().from(searches).where(eq(searches.userId, userId)).orderBy(desc(searches.createdAt)).limit(1);
  if (!s) return undefined;
  const snap = s.snapshot as { orderedStructures?: Array<{ structureName?: string }>; footballType?: number | null } | null;
  const listed = snap?.orderedStructures ?? [];
  return {
    id: s.id,
    status: s.status,
    startAt: s.startAt,
    endAt: s.endAt,
    updatedAt: s.updatedAt,
    footballType: snap?.footballType ?? null,
    structures: listed.map((x) => x.structureName).filter((n): n is string => !!n),
  };
}

/** The last search when it closed without availability a short while ago and its start is still ahead; else undefined. */
export async function getRecentNoAvailability(userId: string, now = new Date()) {
  const last = await getLastSearch(userId);
  if (!last || last.status !== "NO_AVAILABILITY") return undefined;
  if (last.startAt.getTime() <= now.getTime() || now.getTime() - last.updatedAt.getTime() > 24 * 3_600_000) return undefined;
  return last;
}

export type CreateSearchResult =
  | { ok: true; search: SearchView }
  | { ok: false; error: "active_search_exists"; searchId: string }
  | { ok: false; error: "verification_required"; missing: VerificationMissing }
  | { ok: false; error: "no_eligible_fields" | "too_many_searches" | "invalid_start" | "start_in_past" | "start_too_far" | "start_not_aligned" | "user_not_found" | "football_type_required" | "unknown_profile" | "unknown_structure" | "calendar_hidden" | "outside_hours" | "not_available" };

export interface CreateSearchOptions {
  channel?: OperationChannel;
  /**
   * «Interrompi e invia la nuova» (Trello #149): la ricerca attiva da sostituire. Si annulla solo se la nuova e' valida, nella stessa
   * transazione che la crea: se la nuova e' rifiutata (es. `not_available`) la vecchia resta com'era. Se l'attiva e' un'altra, `active_search_exists`.
   */
  replaceSearchId?: string;
}

export async function createSearch(
  userId: string,
  draft: SearchDraft,
  overrides?: SearchOverrides,
  opts: CreateSearchOptions = {},
): Promise<CreateSearchResult> {
  const missing = await verificationMissing(userId);
  if (missing === "user_not_found") return { ok: false, error: "user_not_found" };
  if (missing.length > 0) return { ok: false, error: "verification_required", missing };

  const existing = await getActiveSearchId(userId);
  if (existing && existing !== opts.replaceSearchId) return { ok: false, error: "active_search_exists", searchId: existing };

  const plan = await buildPlan(userId, draft, overrides);
  if ("error" in plan) return { ok: false, error: plan.error };
  if (plan.list.length === 0) return { ok: false, error: "no_eligible_fields" };

  const legsOf = plan.list.flatMap((st) => st.fields.map((f) => ({ ...f, rank: st.rank, distanceKm: st.distanceKm })));
  const snapshot = {
    version: 2,
    createdFrom: "recap",
    mode: plan.mode,
    startAt: plan.startAt.toISOString(),
    endAt: plan.endAt.toISOString(),
    footballType: plan.criteria.footballType ?? null,
    structureId: plan.structureId,
    environment: plan.criteria.environment ?? null,
    maxPriceCents: plan.criteria.maxPriceCents ?? null,
    radiusKm: plan.criteria.radiusKm,
    location: plan.criteria.location ?? null,
    globalOrder: plan.orderedStructureIds,
    excludedStructureIds: plan.excludedStructureIds,
    profile: plan.profile,
    effectiveFirstChoiceStructureId: plan.effectiveFirstChoiceStructureId,
    orderedStructures: plan.list.map((st) => ({
      structureId: st.structureId,
      structureName: st.structureName,
      rank: st.rank,
      fieldIds: st.fieldIds,
      minPriceCents: st.minPriceCents,
      maxPriceCents: st.maxPriceCents,
      distanceKm: st.distanceKm,
    })),
    // one entry per field of the listed structures: conflict alternatives stay per field
    orderedFields: legsOf.map((f) => ({
      fieldId: f.fieldId,
      structureId: f.structureId,
      fieldName: f.fieldName,
      structureName: f.structureName,
      rank: f.rank,
      priceCents: f.priceCents,
      distanceKm: f.distanceKm,
    })),
  };

  let searchId: string | null;
  const dropped: string[] = [];
  try {
    searchId = await runTx(async (c) => {
      const { tx } = c;
      dropped.length = 0; // the transaction may be retried
      // limite per utente: il lock mette in fila le creazioni dello stesso utente, cosi' il conteggio vede quelle gia' concluse
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`search-quota:${userId}`}))`);
      if (await searchQuotaReached(userId, tx)) return null;
      // la nuova e' valida: solo ora si annulla quella che sostituisce (se nel frattempo e' finita, si crea e basta)
      if (existing) await cancelInTx(c, userId, existing, dropped);
      const row = await tx.transaction(async (sp) => {
        const [r] = await sp
          .insert(searches)
          .values({
            userId,
            snapshot,
            effectiveFirstChoiceStructureId: plan.effectiveFirstChoiceStructureId,
            mode: plan.mode,
            status: "SEARCHING",
            startAt: plan.startAt,
            endAt: plan.endAt,
          })
          .returning();
        return r!;
      });
      await tx.insert(searchOptions).values(
        legsOf.map((f) => ({
          searchId: row.id,
          fieldId: f.fieldId,
          structureId: f.structureId,
          startAt: plan.startAt,
          endAt: plan.endAt,
          rank: f.rank,
          state: "pending" as const,
          priceCents: f.priceCents,
        })),
      );
      // written through the transaction: a rollback/retry leaves no orphan `search` operation
      const op = await startOperation(
        {
          type: "search",
          userId,
          searchId: row.id,
          actorRole: "player",
          channel: opts.channel ?? "pwa",
        },
        tx,
      );
      await runInOperation(op, () =>
        audit(tx, {
          type: "search.created",
          entityType: "search",
          entityId: row.id,
          actorUserId: userId,
          actorRole: "player",
          payload: { mode: plan.mode, options: plan.list.length, fields: legsOf.length, startAt: plan.startAt },
        }),
      );
      c.events.push({ type: "search.updated", userId, searchId: row.id });
      return row.id;
    });
  } catch (e) {
    // searches_one_active_per_user_uq: another request won the race
    if (pgCode(e) === "23505") {
      const other = await getActiveSearchId(userId);
      if (other) return { ok: false, error: "active_search_exists", searchId: other };
    }
    throw e;
  }

  if (!searchId) return { ok: false, error: "too_many_searches" };
  await evaluateSearch(searchId);
  const view = await getSearch(searchId);
  return { ok: true, search: view! };
}

async function getActiveSearchId(userId: string): Promise<string | undefined> {
  const [s] = await db
    .select({ id: searches.id })
    .from(searches)
    .where(and(eq(searches.userId, userId), inArray(searches.status, [...ACTIVE_SEARCH])));
  return s?.id;
}

/** UC11 «Interrompi»: the search can no longer generate bookings. */
export async function cancelSearch(
  userId: string,
  searchId: string,
): Promise<{ status: "cancelled" | "not_active" | "forbidden" | "not_found" }> {
  const dropped: string[] = [];
  return runTx(async (c) => {
    dropped.length = 0; // the transaction may be retried
    return { status: await cancelInTx(c, userId, searchId, dropped) };
  });
}

/** Annulla la ricerca dentro una transazione gia' aperta (UC11, e sostituzione in `createSearch`). */
async function cancelInTx(c: Ctx, userId: string, searchId: string, dropped: string[]): Promise<"cancelled" | "not_active" | "forbidden" | "not_found"> {
  const { tx } = c;
  const [s] = await tx.select().from(searches).where(eq(searches.id, searchId)).for("update");
  if (!s) return "not_found";
  if (s.userId !== userId) return "forbidden";
  if (!(ACTIVE_SEARCH as readonly string[]).includes(s.status)) return "not_active";
  await tx.update(searches).set({ status: "CANCELLED", updatedAt: new Date() }).where(eq(searches.id, searchId));
  const closed = await tx
    .update(searchOptions)
    .set({ state: "unavailable", updatedAt: new Date() })
    .where(and(eq(searchOptions.searchId, searchId), inArray(searchOptions.state, ["pending", "available"])))
    .returning();
  for (const o of closed) {
    for (const ch of await cancelOrphanChecks(c, o.fieldId, o.startAt, o.endAt)) dropped.push(ch.id);
  }
  await audit(tx, {
    type: "search.cancelled",
    entityType: "search",
    entityId: searchId,
    actorUserId: userId,
    actorRole: "player",
  });
  c.events.push({ type: "search.updated", userId, searchId });
  c.after.push(async () => {
    await finishSearchOp(searchId, "not_completed");
    await closeCheckOps(dropped);
  });
  return "cancelled";
}
