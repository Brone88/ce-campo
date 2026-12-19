/**
 * Esecutori deterministici dei comandi (pulsanti dei widget, numeri e «sì» nei canali testuali) e funzioni
 * condivise con gli strumenti gated del modello. Ogni mutazione richiede una conferma esplicita registrata in
 * `t.authorized`: e l'unico punto in cui si decide se l'utente ha autorizzato (mai il modello).
 */
import type { ChatActionInput, ChatCommand, ChatWidget, StructureItem } from "@cecampo/shared";
import {
  acceptAlternative,
  acceptOption,
  addBookingNote,
  addStructureNotice,
  answerMoveRequest,
  cancelBookingByPlayer,
  cancelSearch,
  openSlots,
  createSearch,
  declineConflict,
  declineOption,
  domainCommands,
  getActiveSearch,
  getSearch,
  previewSearch,
  proposeAlternatives,
  removeExternalEvent,
  removeStructureNotice,
  requestMove,
  closeStructure,
  groupRuns,
  previewCheckNo,
  previewClosure,
  previewExternalEvents,
  reopenClosure,
  recordExternalEvent,
  previewOpenSlots,
  type Actor,
  type SearchDraft,
  type SearchOverrides,
} from "../domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import { freeIsFull } from "../domain/checkAlternative";
import { db, schema } from "../db/client";
import { closingLabel } from "../domain/grid";
import { otherDetailsMissing } from "../domain/conflict";
import { retrySearchForBooking } from "../domain/retry-search";
import { conflictConfirmText, otherReasonContext } from "../channels/templates";
import { resolveSearchNoticeChannel } from "../domain/channels";
import { bookingNoticeFor } from "../channels/booking-notice";
import { requestBookingNotice } from "../domain/arbitration";
import { CLOSURE_COPY, MOVE_DECLINE_CONFIRM_EXPIRED, MOVE_DECLINE_CONFIRM_LABEL, OVERWRITE_COPY, moveDeclineConfirm, moveDeclinedCancelled, openCopy, durationText } from "./copy";
import { OPTIONS_STALE_MS } from "./option-reply";
import { buildStructureList, loadCatalog } from "../domain/catalog";
import { dayLabel, euro, hhmm, periodPhrase, slotLabel } from "./format";
import type { OpenPreview } from "../domain/delegation";
import { draftToSearch } from "./draft";
import { noticeBrief, relevantNotices } from "./notices";
import { gestoreFields, gestoreStructures, pendingChecks, playerBooking, structureBooking, bookingSearchStructures } from "./queries";
import { buildOpenSpec } from "./tools/delegation-spec";
import { hasLiveConflict, keepLast, markNotice, newId, retireConflictActions, dropMoveRequestActions, type DraftState, type ProposalState, type RecapState } from "./state";
import { activeStructureNotices } from "../domain/notes";
import { operationOfCheck, type TurnCtx } from "./turn";
import { PLACE_MAX, cleanText, quoteUntrusted } from "./untrusted";
import { availabilityStatus, bookingCard, completeAccessWidgets, searchConfirmWidget, searchWidgets, structureItem, structurePickerWidget } from "./widgets";

export const actorOf = (t: TurnCtx): Actor => ({ userId: t.user.id, role: t.user.role, channel: t.channel });

/** Chiave di autorizzazione che un comando richiede (null = nessuna conferma necessaria). */
export function authKeyOf(command: ChatCommand, args: Record<string, unknown>): string | null {
  const s = (k: string) => String(args[k] ?? "");
  switch (command) {
    case "authorize_search":
      return `search:${s("recapId")}`;
    case "search_stop":
      return `stop:${s("searchId")}`;
    case "option_accept":
      return `option:${s("optionId")}`;
    case "alt_accept":
      return `alt:${s("bookingId")}:${s("fieldId")}`;
    case "external_confirm":
      return `external:${s("proposalId")}`;
    case "check_no_confirm":
      return `checkno:${s("proposalId")}`;
    case "closure_confirm":
      return `closure:${s("proposalId")}`;
    case "delegation_confirm":
      return `delegation:${s("proposalId")}`;
    case "delegation_revoke_confirm":
      return `revoke:${s("proposalId")}`;
    case "conflict_report":
      return `conflict:${s("bookingId")}:${s("reason")}`;
    case "g_note_send":
      return `note:${s("proposalId")}`;
    case "p_move_send":
    case "g_move_send":
      return `move:${s("proposalId")}`;
    // accettare sposta la prenotazione: serve la conferma; rifiutare non cambia nulla (verificato dal dominio)
    case "p_move_answer":
    case "g_move_answer":
      // il rifiuto che annulla ha la sua conferma (`confirmedAt`: il «Sì, annulla» della domanda «Confermi?», Trello #111)
      return s("answer") === "accept" ? `moveans:${s("requestId")}:accept` : args.confirmedAt ? `movedecline:${s("requestId")}` : null;
    case "p_booking_cancel":
      return `cancel:${s("bookingId")}`;
    case "retry_search":
      return `retry:${s("bookingId")}`;
    default:
      return null;
  }
}

export function requireAuth(t: TurnCtx, key: string): string | null {
  return t.authorized.has(key) ? null : "authorization_required";
}

const note = (t: TurnCtx, s: string) => t.notes.push(s);

/** Risposta al «no» scritto a una verifica: registrato, l'intervallo è facoltativo. */
const NO_RECORDED = "Ricevuto, l'orario non è disponibile. Se vuoi, scrivimi l'intervallo realmente occupato e il motivo.";

/**
 * The chat reply already carries the «Nessuna disponibilità» proposal: when the channel the notice would go to (the search's
 * origin channel if still linked, else the preferred one: D66) is the one of this turn (WhatsApp/Telegram), the outbox notice with the same sentence is retired so it is not sent twice.
 * The PWA keeps it (push). Best effort: a notice the dispatcher already took is not recalled.
 */
async function retireExhaustedNotice(t: TurnCtx, searchId: string): Promise<void> {
  if (t.channel === "pwa") return;
  const target = await resolveSearchNoticeChannel({ userId: t.user.id, searchId });
  if (target.channel !== t.channel) return;
  await db
    .update(schema.notificationsOutbox)
    .set({ status: "sent", lastError: "answered_in_chat", sentAt: new Date() })
    .where(
      and(
        eq(schema.notificationsOutbox.kind, "player.search_exhausted"),
        eq(schema.notificationsOutbox.userId, t.user.id),
        eq(schema.notificationsOutbox.status, "pending"),
        // never claimed by the dispatcher (claimDue bumps attempts): a row already in flight is not recalled
        eq(schema.notificationsOutbox.attempts, 0),
        sql`${schema.notificationsOutbox.payload}->>'searchId' = ${searchId}`,
      ),
    );
}

/** A refusal or a failed «Sì» in this turn closed the search without availability: cards, note and the proposal as reply. */
async function closedInTurn(t: TurnCtx, searchId: string, what: string): Promise<{ ok: boolean; text: string; code: string }> {
  // the chat already carries the closure: the outbox notice is not repeated as a message (#60)
  markNotice(t.conv.scope, `exhausted:${searchId}`);
  const closed = await getSearch(searchId);
  if (closed) t.widgets.push(...searchWidgets(t, closed));
  await retireExhaustedNotice(t, searchId);
  note(t, `${what}: la ricerca si è chiusa senza disponibilità, proponi di riprovare con un altro orario (stesse strutture).`);
  return { ok: true, text: t.c.text.noAvailabilityProposal, code: "no_availability" };
}

/**
 * Una conferma e riuscita (bottone o «sì» col modello): escono da `pending` e dalle opzioni numerate le azioni con la
 * stessa chiave di autorizzazione e le loro sorelle di gruppo, cosi un nuovo «1»/«sì» non la riesegue.
 */
export function dropConsumed(t: TurnCtx, key: string): void {
  const pend = t.conv.scope.pending;
  const hit = Object.entries(pend).filter(([, p]) => authKeyOf(p.command, p.args) === key);
  if (hit.length === 0) return;
  const groups = new Set(hit.map(([, p]) => p.group).filter(Boolean));
  const gone = new Set(hit.map(([id]) => id));
  for (const [id, p] of Object.entries(pend)) if (p.group && groups.has(p.group)) gone.add(id);
  for (const id of gone) delete pend[id];
  const last = t.conv.scope.last;
  if (last) t.conv.scope.last = keepLast(last, last.options.filter((o) => !gone.has(o.actionId)));
}

/* ───────────────────────── Giocatore ───────────────────────── */

export function newRecap(p: { startAt: Date; footballType: number | null; environment: "indoor" | "outdoor" | null; maxPriceCents: number | null; radiusKm: number; mode: "auto" | "manual" }): RecapState {
  return {
    id: newId(),
    startAt: p.startAt.toISOString(),
    footballType: p.footballType,
    environment: p.environment,
    maxPriceCents: p.maxPriceCents,
    radiusKm: p.radiusKm,
    mode: p.mode,
    shownAt: new Date().toISOString(),
  };
}

const draftOf = (r: RecapState): SearchDraft => ({
  startAt: r.startAt,
  footballType: r.footballType,
  environment: r.environment,
  maxPriceCents: r.maxPriceCents,
  radiusKm: r.radiusKm,
});

/** UC11: propone di interrompere la ricerca attuale. Non cambia nulla. */
export async function proposeStop(t: TurnCtx, searchId: string, startAt: Date): Promise<string> {
  const id = newId();
  t.conv.scope.proposals[id] = { kind: "stop", id, searchId, createdAt: new Date().toISOString() };
  t.widgets.push(
    { type: "info", text: t.c.text.newRequestRecap },
    {
      type: "actions",
      actions: [
        t.act(t.c.label.stopAndNew, "primary", "search_stop", { searchId }, { yes: true }),
        t.act(t.c.label.keepSearch, "ghost", "search_keep", { searchId }, { no: true }),
      ],
    },
  );
  return `${t.c.title.changeTime} (ricerca attiva delle ${hhmm(startAt)})`;
}

/**
 * Override del profilo per questa ricerca: con una lista di strutture scelta, quella e l'ordine e tutte le altre del
 * catalogo sono escluse; senza lista nessun override di strutture (vale il profilo).
 */
export async function searchOverrides(structureIds: string[] | undefined, mode?: "auto" | "manual", profileId?: string): Promise<SearchOverrides | undefined> {
  const o: SearchOverrides = {};
  if (mode) o.mode = mode;
  if (profileId) o.profileId = profileId;
  if (structureIds) {
    const keep = new Set(structureIds);
    const all = [...new Set((await loadCatalog()).map((f) => f.structureId))];
    o.orderedStructureIds = structureIds;
    o.excludedStructureIds = all.filter((id) => !keep.has(id));
  }
  return Object.keys(o).length > 0 ? o : undefined;
}

/** Avvisi attivi pertinenti delle strutture elencate (testo e campo), per i risultati degli strumenti. */
async function noticesOfStructures(list: Array<{ structureId: string; structureName: string; fieldIds: string[] }>, slot?: { startAt: Date; endAt: Date } | null): Promise<Array<{ structure: string; text: string; field: string | null; period: string | null }>> {
  const m = await activeStructureNotices(list.map((st) => st.structureId));
  return list.flatMap((st) => relevantNotices(m.get(st.structureId), st.fieldIds, slot).map((n) => ({ structure: st.structureName, ...noticeBrief(n) })));
}

const ASKED_HINT = "domanda già mostrata al giocatore: non ripeterla";

/**
 * Proposta di ricerca dalla bozza (preview_search, «Rivedi nuova richiesta», «Sì, valutale»): prima, se il giocatore ha
 * nominato delle strutture, chiede delle alternative (step a); poi mostra modalita e conferma (step b).
 */
export async function proposeSearch(
  t: TurnCtx,
  draft: SearchDraft,
  mode?: "auto" | "manual",
): Promise<{ status: string; [k: string]: unknown }> {
  const active = await getActiveSearch(t.user.id);
  if (active) {
    await proposeStop(t, active.id, active.startAt);
    return { status: "active_search_exists", searchId: active.id, activeSearchStart: active.startAt.toISOString() };
  }
  const state: DraftState | undefined = t.conv.scope.draft;
  const chosenIds = state?.structures?.map((x) => x.id);
  if (state && mode) state.mode = mode;
  const effectiveMode = mode ?? state?.mode;
  const profileId = state?.profileId;
  const p = await previewSearch(t.user.id, draft, await searchOverrides(chosenIds, effectiveMode, profileId));
  if ("error" in p) {
    if (p.error === "unknown_profile" && state) {
      // profile deleted since it was named: back to the personal preference, and the model asks the player
      delete state.profileId;
      delete state.profileName;
      delete state.alternatives;
      delete state.offered;
      delete state.askId;
      return { status: "error", error: "unknown_profile", hint: t.c.text.profileGone };
    }
    if (p.error === "football_type_required") t.widgets.push({ type: "info", text: t.c.text.needFormat });
    if (p.error === "start_not_aligned") return { status: "error", error: p.error, hint: "le partite iniziano solo all'ora esatta o alla mezz'ora (es. 18:00 o 18:30): chiedi al giocatore quale dei due orari vicini preferisce" };
    if (p.error === "outside_hours") {
      const st = draft.structureId ? (await loadCatalog()).find((f) => f.structureId === draft.structureId) : undefined;
      const hours = st ? ` (dalle ${st.openingTime} alle ${closingLabel(st.closingTime)})` : "";
      return { status: "error", error: p.error, hint: `l'orario richiesto e' fuori dagli orari di apertura della struttura${hours}: l'inizio della partita deve cadere dentro l'apertura; chiedi al giocatore un orario di inizio dentro quella fascia` };
    }
    return { status: "error", error: p.error };
  }
  if (!p.verification.ok) {
    t.widgets.push(...completeAccessWidgets(t, p.verification.missing));
    return { status: "verification_required", missing: p.verification.missing };
  }
  const pwa = t.channel === "pwa";
  // PWA: the confirm list is editable and also shows the structures the profile excludes: the profile list alone may be
  // empty (all excluded) and the player can still re-enable some. Named structures with no field keep their own message.
  const profile = pwa ? (chosenIds ? await previewSearch(t.user.id, draft, await searchOverrides(undefined, effectiveMode, profileId)) : p) : null;
  const candidates = profile && !("error" in profile) ? profile.candidates : [];
  if (p.list.length === 0 && !(pwa && !chosenIds && candidates.length > 0)) {
    t.widgets.push({ type: "result_card", state: "unavailable", title: t.c.title.noFields });
    const requested = p.criteria.footballType!; // the format is required: the plan has one
    // formats come from the structures of this search (the named ones); the alternatives count from the profile list
    const others = buildStructureList(await loadCatalog(), p.orderedStructureIds, p.excludedStructureIds, { ...p.criteria, footballType: null });
    const availableFootballTypes = [...new Set(others.flatMap((st) => st.fields.map((f) => f.footballType)))].filter((n) => n !== requested).sort((a, b) => a - b);
    const profileList = chosenIds ? await previewSearch(t.user.id, draft, await searchOverrides(undefined, undefined, profileId)) : null;
    const alternativesAvailable = profileList && !("error" in profileList) ? profileList.list.filter((st) => !chosenIds!.includes(st.structureId)).length : 0;
    const named = chosenIds ? { named: state!.structures!.map((x) => x.name), alternativesAvailable } : {};
    if (availableFootballTypes.length === 0) return { status: "no_eligible_fields", reason: "filters", ...named };
    return { status: "no_eligible_fields", reason: "format", requestedFootballType: requested, availableFootballTypes, ...named };
  }
  // step (a), text channels only: the player named structures; the profile ones left (after the filters) are offered as alternatives
  if (!pwa && state && chosenIds && state.alternatives !== "done") {
    const profile = await previewSearch(t.user.id, draft, await searchOverrides(undefined, undefined, profileId));
    if (!("error" in profile)) {
      // le alternative chiuse o non disponibili in quell'orario non si propongono; quelle nominate restano in elenco con la loro etichetta
      const alternatives = profile.list.filter((st) => !chosenIds.includes(st.structureId) && !st.availability);
      if (alternatives.length > 0) {
        state.alternatives = "asked";
        state.askId = newId();
        state.offered = [...p.list, ...alternatives].map((st) => st.structureId);
        t.widgets.push(structurePickerWidget(t, p, p.list, alternatives, state.askId));
        const named = p.list.filter((st) => st.availability);
        return { status: "alternatives_offered", hint: ASKED_HINT, chosen: p.list.filter((st) => !st.availability).map((st) => st.structureName), ...(named.length ? { unavailable: named.map((st) => ({ name: st.structureName, status: availabilityStatus(t, st) })) } : {}), alternatives: alternatives.map((st) => st.structureName), notices: await noticesOfStructures([...p.list, ...alternatives], p) };
      }
    }
  }
  const recap = newRecap({
    startAt: p.startAt,
    footballType: p.criteria.footballType ?? null,
    environment: p.criteria.environment ?? null,
    maxPriceCents: p.criteria.maxPriceCents ?? null,
    radiusKm: p.criteria.radiusKm,
    mode: p.mode,
  });
  if (p.profile) {
    recap.profileId = p.profile.id;
    recap.profileName = p.profile.name;
  }
  if (pwa) {
    // editable confirm: named structures first and checked, then the other candidates of the profile (unchecked once the
    // player named some); with no names the profile decides (its excluded ones unchecked)
    const named = (chosenIds ?? []).filter((id) => candidates.some((c) => c.structureId === id));
    const namedRows = named.map((id) => ({ c: candidates.find((c) => c.structureId === id)!, checked: true }));
    const wanted = chosenIds
      ? [...namedRows, ...candidates.filter((c) => !named.includes(c.structureId)).map((c) => ({ c, checked: false }))]
      : candidates.map((c) => ({ c, checked: c.included }));
    // chiuse o non disponibili in quell'orario: in fondo, nell'ordine di preferenza fra loro, mai spuntate
    const rows = [...wanted.filter((r) => !r.c.availability), ...wanted.filter((r) => r.c.availability).map((r) => ({ c: r.c, checked: false }))];
    const unavailable = rows.filter((r) => r.c.availability);
    const items: StructureItem[] = rows.map((r) => structureItem(p.criteria.footballType, r.c, r.checked, availabilityStatus(t, r.c)));
    recap.offered = candidates.map((c) => c.structureId);
    // what the widget shows checked by default: a typed «sì» starts exactly that
    recap.structureIds = rows.filter((r) => r.checked).map((r) => r.c.structureId);
    t.conv.scope.recap = recap;
    t.widgets.push(searchConfirmWidget(t, p, recap, items));
    const unavailableOut = unavailable.map((r) => ({ name: r.c.structureName, status: availabilityStatus(t, r.c) }));
    const openRows = rows.filter((r) => !r.c.availability);
    if (openRows.length === 0) return { status: "all_unavailable", unavailable: unavailableOut, startAt: p.startAt.toISOString() };
    return {
      status: "confirm_shown",
      hint: ASKED_HINT,
      // una sola struttura: la modalità non cambia nulla e non si nomina (Trello #159)
      ...(rows.filter((r) => r.checked).length === 1 ? {} : { mode: p.mode }),
      checked: rows.filter((r) => r.checked).map((r) => r.c.structureName),
      unchecked: openRows.filter((r) => !r.checked).map((r) => r.c.structureName),
      ...(unavailable.length > 0 ? { unavailable: unavailableOut } : {}),
      notices: await noticesOfStructures(openRows.map((r) => r.c), p),
      startAt: p.startAt.toISOString(),
    };
  }
  // canali di testo: la «sì» scritta avvia solo le strutture con posto
  const open = p.list.filter((st) => !st.availability);
  const unavailable = p.list.filter((st) => st.availability);
  const unavailableOut = unavailable.map((st) => ({ name: st.structureName, status: availabilityStatus(t, st) }));
  if (unavailable.length > 0) recap.structureIds = open.map((st) => st.structureId);
  else if (chosenIds) recap.structureIds = chosenIds;
  t.conv.scope.recap = recap;
  t.widgets.push(searchConfirmWidget(t, p, recap));
  if (open.length === 0) return { status: "all_unavailable", hint: ASKED_HINT, unavailable: unavailableOut, startAt: p.startAt.toISOString() };
  return { status: "confirm_shown", hint: ASKED_HINT, ...(open.length === 1 ? {} : { mode: p.mode }), structures: open.map((st) => st.structureName), ...(unavailable.length > 0 ? { unavailable: unavailableOut } : {}), notices: await noticesOfStructures(open, p), startAt: p.startAt.toISOString() };
}

/** «Sto verificando…» a parole: nella PWA lo stato lo dicono le schede (barra e etichetta), il messaggio ha solo i widget. */
const verifyingText = (t: TurnCtx): string => (t.channel === "pwa" ? "" : t.c.title.verifying);

export async function startSearch(t: TurnCtx, recapId: string, actionId?: string): Promise<{ ok: boolean; text: string; code?: string }> {
  const recap = t.conv.scope.recap;
  if (!recap || recap.id !== recapId) return { ok: false, text: t.c.text.stale, code: "no_recap" };
  const denied = requireAuth(t, `search:${recapId}`);
  if (denied) return { ok: false, text: t.c.text.stale, code: denied };
  void actionId;
  // an editable confirm with nothing checked cannot start (typed «sì» included)
  if (recap.structureIds?.length === 0) return { ok: false, text: t.c.text.noStructures, code: "no_structures" };
  const r = await createSearch(t.user.id, draftOf(recap), await searchOverrides(recap.structureIds, recap.mode, recap.profileId), { channel: t.channel });
  if (!r.ok) {
    if (r.error === "active_search_exists") {
      const a = await getActiveSearch(t.user.id);
      if (a) return { ok: false, code: r.error, text: await proposeStop(t, a.id, a.startAt) };
    }
    if (r.error === "verification_required") {
      t.widgets.push(...completeAccessWidgets(t, r.missing));
      return { ok: false, code: r.error, text: t.c.text.completeAccessBody };
    }
    if (r.error === "football_type_required") {
      t.widgets.push({ type: "info", text: t.c.text.needFormat });
      return { ok: false, code: r.error, text: t.c.text.needFormat };
    }
    if (r.error === "no_eligible_fields") {
      t.widgets.push({ type: "result_card", state: "unavailable", title: t.c.title.noFields });
      return { ok: false, code: r.error, text: t.c.title.noFields };
    }
    if (r.error === "unknown_profile") {
      // profile deleted between the confirm and the start: nothing started, the recap is void and the draft goes back to the personal list
      t.conv.scope.recap = undefined;
      const d = t.conv.scope.draft;
      if (d) {
        delete d.profileId;
        delete d.profileName;
        delete d.alternatives;
        delete d.offered;
        delete d.askId;
      }
      return { ok: false, code: r.error, text: t.c.text.profileGone };
    }
    return { ok: false, code: r.error, text: t.c.text.stale };
  }
  t.conv.scope.recap = undefined;
  dropConsumed(t, `search:${recapId}`);
  await t.meter.attachToSearch(r.search.id);
  t.widgets.push(...searchWidgets(t, r.search, { hidePending: t.channel === "telegram" && r.search.status !== "NO_AVAILABILITY" }));
  // every option was unavailable already at creation: the search is closed, not progressing. The draft stays so the
  // player can retry at another time with the same structures.
  if (r.search.status === "NO_AVAILABILITY") {
    // the cards of the closed search are already pushed above
    markNotice(t.conv.scope, `exhausted:${r.search.id}`);
    await retireExhaustedNotice(t, r.search.id);
    note(t, "La ricerca è partita ma si è chiusa subito senza disponibilità: proponi di riprovare con un altro orario (stesse strutture).");
    return { ok: true, text: t.c.text.noAvailabilityProposal, code: "no_availability" };
  }
  t.conv.scope.draft = undefined;
  t.searchStarted = r.search.id;
  note(t, "L'utente ha autorizzato il riepilogo e la ricerca è partita (i risultati arrivano progressivamente).");
  return { ok: true, text: verifyingText(t) };
}

export async function stopSearch(t: TurnCtx, searchId: string): Promise<{ ok: boolean; text: string }> {
  const denied = requireAuth(t, `stop:${searchId}`);
  if (denied) return { ok: false, text: t.c.text.stale };
  const a = await getActiveSearch(t.user.id);
  const r = await cancelSearch(t.user.id, searchId);
  if (r.status === "forbidden" || r.status === "not_found") return { ok: false, text: t.c.text.stale };
  // cancelled o not_active (gia ferma): la proposta di fermarsi e esaurita
  for (const [k, p] of Object.entries(t.conv.scope.proposals)) if (p.kind === "stop" && p.searchId === searchId) delete t.conv.scope.proposals[k];
  dropConsumed(t, `stop:${searchId}`);
  const when = a?.startAt ?? t.now;
  note(t, "L'utente ha interrotto la ricerca attiva.");
  const lines: string[] = [t.c.title.searchStopped, t.c.text.searchStoppedBody(hhmm(when))];
  const d = t.conv.scope.draft;
  if (d?.date && d.time) {
    t.widgets.push({
      type: "rows",
      rows: [{ indicator: "Nuova", title: `${d.date} · ${d.time}`, subtitle: t.c.text.reviewListAndAuthorize }],
    });
    t.widgets.push({ type: "actions", actions: [t.act(t.c.label.reviewNew, "primary", "review_search", {})] });
  }
  return { ok: true, text: lines.join(" ") };
}

export async function optionAnswer(t: TurnCtx, kind: "accept" | "decline", searchId: string, optionId: string, actionId?: string, idempotencyKey?: string): Promise<{ ok: boolean; text: string; code?: string }> {
  if (kind === "accept") {
    if (requireAuth(t, `option:${optionId}`)) return { ok: false, text: t.c.text.stale };
    const r = await acceptOption(searchId, optionId, { userId: t.user.id, idempotencyKey: idempotencyKey ?? (actionId ? `chat:${actionId}` : undefined) });
    if (r.status === "booked") {
      const b = await playerBooking(t.user.id, r.bookingId);
      if (b) t.widgets.push(bookingCard(t, b));
      note(t, `L'utente ha accettato un campo: prenotazione ${r.code}.`);
      markNotice(t.conv.scope, `booked:${r.bookingId}`);
      dropConsumed(t, `option:${optionId}`);
      return { ok: true, text: t.c.text.meetOnField };
    }
    // duplicate: la stessa azione era gia stata eseguita (idempotenza)
    if (r.status === "duplicate") {
      dropConsumed(t, `option:${optionId}`);
      return { ok: true, text: t.c.text.stale };
    }
    // the failed «Sì» was the last live option: the search closed
    // (status read after commit: the post-commit re-evaluation may have closed it too)
    if (r.status === "not_available" && (r.exhausted || (await getSearch(searchId))?.status === "NO_AVAILABILITY")) {
      dropConsumed(t, `option:${optionId}`);
      return closedInTurn(t, searchId, "Il «Sì» dell'utente non è andato a buon fine (campo non più disponibile)");
    }
    const a = await getActiveSearch(t.user.id);
    if (a) t.widgets.push(...searchWidgets(t, a));
    return { ok: false, text: r.status === "not_available" ? t.c.text.availabilityChanged : t.c.text.stale };
  }
  const r = await declineOption(searchId, optionId, { userId: t.user.id });
  // the refusal left nothing pending or available: the search closed as NO_AVAILABILITY
  if (r.status === "declined" && r.exhausted) return closedInTurn(t, searchId, "L'utente ha rifiutato l'ultima proposta");
  note(t, "L'utente ha rifiutato una proposta, la ricerca continua.");
  return r.status === "declined" ? { ok: true, text: t.c.text.continueSearching } : { ok: false, text: t.c.text.stale };
}

export async function requestAlternatives(t: TurnCtx, bookingRef: string): Promise<{ status: string; text: string }> {
  const b = await playerBooking(t.user.id, bookingRef);
  if (!b) return { status: "not_found", text: t.c.text.stale };
  const r = await proposeAlternatives(b.id, { userId: t.user.id });
  // un vecchio «Sì, cerca» su una prenotazione annullata perché il conflitto è stato rifiutato (o chiuso senza alternative):
  // l'esito è già dato. Se invece è stata sostituita da un'alternativa, l'azione non è più disponibile.
  if (r.status === "not_in_conflict" && b.status === "CANCELLED" && b.cancelReason !== "structure") {
    const [declined] = await db.select({ id: schema.conflicts.id }).from(schema.conflicts).where(and(eq(schema.conflicts.bookingId, b.id), eq(schema.conflicts.status, "declined"))).limit(1);
    if (!declined) return { status: "not_in_conflict", text: t.c.text.stale };
    closeBookingConflict(t, b.id);
    const names = await bookingSearchStructures(b.id);
    note(t, `La prenotazione ${b.code} (${slotLabel(b.startAt, b.endAt)}) è già annullata senza alternative: se risponde sì a riprovare, proponi una nuova ricerca a un altro orario con le stesse strutture${names.length ? ` (${names.map((n) => quoteUntrusted(n, PLACE_MAX)).join(", ")})` : ""}, alternatives «none».`);
    return { status: "none", text: t.c.text.bookingCancelledProposal };
  }
  if (r.status !== "ok") return { status: r.status, text: t.c.text.stale };
  if (r.options.length === 0) {
    // nulla da autorizzare: la prenotazione si chiude (come un problema aperto senza alternative)
    const d = await declineConflict(b.id, { userId: null, role: "system", channel: "system" }, { userId: t.user.id });
    if (d.status !== "declined" && d.status !== "already_declined") return { status: d.status, text: t.c.text.stale };
    const names = await bookingSearchStructures(b.id);
    closeBookingConflict(t, b.id);
    note(t, `Nessuna alternativa con gli stessi vincoli per la prenotazione ${b.code} (${slotLabel(b.startAt, b.endAt)}): la prenotazione è stata annullata. Proponi una nuova ricerca a un altro orario con le stesse strutture${names.length ? ` (${names.map((n) => quoteUntrusted(n, PLACE_MAX)).join(", ")})` : ""}, alternatives «none».`);
    return { status: "none", text: t.c.text.bookingCancelledNoAlternatives };
  }
  for (const o of r.options) {
    const proposalId = newId();
    t.conv.scope.proposals[proposalId] = { kind: "alternative", id: proposalId, bookingId: b.id, fieldId: o.fieldId, createdAt: new Date().toISOString() };
    t.widgets.push({
      type: "result_card",
      state: o.availability === "available" ? "available" : "pending",
      title: `${b.structureName} · ${euro(b.priceCents)} → ${o.structureName} · ${euro(o.priceCents)}`,
      subtitle: `${o.fieldName} · ${slotLabel(o.startAt, o.endAt)}`,
      priceCents: o.priceCents,
      refs: { bookingId: b.id, fieldId: o.fieldId },
      // sui canali di testo l'alternativa si sceglie per nome: «Olimpia · Campo 2» (la destinazione, mai il prezzo)
      hint: `${o.structureName} · ${o.fieldName}`,
      actions:
        o.availability === "available"
          ? [t.act(t.c.label.authorizeAlternative, "primary", "alt_accept", { bookingId: b.id, fieldId: o.fieldId }, { yes: r.options.filter((x) => x.availability === "available").length === 1 })]
          : undefined,
    });
  }
  // niente da autorizzare = la prenotazione si chiude: l'azione c'è sempre, sotto l'elenco
  t.widgets.push({ type: "actions", actions: [t.act(t.c.label.cancelBooking, "ghost", "alt_decline", { bookingId: b.id }, { no: true })] });
  return { status: "ok", text: t.c.title.evaluateAlternative };
}

/** La prenotazione si è chiusa: via le proposte di alternativa e le azioni ancora in sospeso su di essa (schede, avviso). */
const closeBookingConflict = (t: TurnCtx, bookingId: string): void => retireConflictActions(t.conv.scope, bookingId);

/** «Annulla la prenotazione» / un «no» all'avviso o alle alternative: nessuna alternativa autorizzata, la prenotazione si chiude. */
export async function declineAlt(t: TurnCtx, bookingRef: string): Promise<{ ok: boolean; text: string }> {
  const b = await playerBooking(t.user.id, bookingRef);
  if (!b) return { ok: false, text: t.c.text.stale };
  const r = await declineConflict(b.id, actorOf(t), { userId: t.user.id });
  if (r.status !== "declined" && r.status !== "already_declined") return { ok: false, text: t.c.text.stale };
  closeBookingConflict(t, b.id);
  const names = await bookingSearchStructures(b.id);
  const nb = await playerBooking(t.user.id, b.id);
  if (nb) t.widgets.push(bookingCard(t, nb));
  note(t, `Il giocatore non ha autorizzato nessuna alternativa: la prenotazione ${b.code} (${slotLabel(b.startAt, b.endAt)}) è stata annullata. Se risponde sì a riprovare, proponi una nuova ricerca a un altro orario con le stesse strutture${names.length ? ` (${names.map((n) => quoteUntrusted(n, PLACE_MAX)).join(", ")})` : ""}, alternatives «none».`);
  return { ok: true, text: t.c.text.bookingCancelledProposal };
}

/**
 * «Cerca un altro campo» dopo l'annullamento della struttura (S3b): una nuova ricerca per lo stesso orario con le strutture della
 * ricerca d'origine meno quella che ha annullato. Solo dopo il sì del giocatore (`retry:<bookingId>` in `t.authorized`).
 */
export async function retrySearch(t: TurnCtx, bookingRef: string): Promise<{ ok: boolean; text: string; code?: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  const b = await playerBooking(t.user.id, bookingRef);
  if (!b) return stale;
  if (requireAuth(t, `retry:${b.id}`)) return { ...stale, code: "authorization_required" };
  const r = await retrySearchForBooking({ bookingId: b.id, userId: t.user.id, channel: t.channel });
  if (r.status === "in_progress") return { ok: false, text: t.c.text.retryAlreadyStarted, code: "in_progress" };
  if (r.status === "already_started") {
    closeBookingConflict(t, b.id);
    return { ok: true, text: t.c.text.retryAlreadyStarted, code: "already_started" };
  }
  if (r.status === "failed") {
    const e = r.error;
    if (e.error === "active_search_exists") {
      const a = await getActiveSearch(t.user.id);
      if (a) return { ok: false, code: e.error, text: await proposeStop(t, a.id, a.startAt) };
    }
    if (e.error === "verification_required") {
      t.widgets.push(...completeAccessWidgets(t, e.missing));
      return { ok: false, code: e.error, text: t.c.text.completeAccessBody };
    }
    if (e.error === "no_eligible_fields") {
      closeBookingConflict(t, b.id);
      return { ok: false, code: e.error, text: t.c.text.retryNoFields };
    }
    return { ok: false, code: e.error, text: t.c.text.retryNotAvailable };
  }
  if (r.status !== "started") return { ok: false, code: r.status, text: t.c.text.retryNotAvailable };
  closeBookingConflict(t, b.id);
  dropConsumed(t, `retry:${b.id}`);
  await t.meter.attachToSearch(r.search.id);
  t.widgets.push(...searchWidgets(t, r.search, { hidePending: t.channel === "telegram" && r.search.status !== "NO_AVAILABILITY" }));
  if (r.search.status === "NO_AVAILABILITY") {
    markNotice(t.conv.scope, `exhausted:${r.search.id}`);
    await retireExhaustedNotice(t, r.search.id);
    note(t, "La nuova ricerca per lo stesso orario si è chiusa subito senza disponibilità: proponi di riprovare con un altro orario (stesse strutture).");
    return { ok: true, text: t.c.text.noAvailabilityProposal, code: "no_availability" };
  }
  t.searchStarted = r.search.id;
  note(t, `Il giocatore ha chiesto un altro campo alla stessa ora dopo l'annullamento della prenotazione ${b.code}: la nuova ricerca è partita.`);
  return { ok: true, text: verifyingText(t), code: "started" };
}

/**
 * «Annulla la prenotazione» (giocatore, in qualsiasi momento prima dell'inizio): solo dopo la conferma esplicita registrata in
 * `t.authorized` (`cancel:<bookingId>`). Il dominio avvisa la struttura; qui si ritirano le azioni sulla prenotazione.
 */
export async function cancelOwnBooking(t: TurnCtx, bookingRef: string, extra: { actionId?: string; idempotencyKey?: string } = {}): Promise<{ ok: boolean; text: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  const b = await playerBooking(t.user.id, bookingRef);
  if (!b) return stale;
  if (requireAuth(t, `cancel:${b.id}`)) return stale;
  // prenotazione sospesa dalla struttura (CONFLICT_REPORTED): è un rifiuto, non un annullamento che avvisa la struttura
  if (b.status === "CONFLICT_REPORTED") {
    dropConsumed(t, `cancel:${b.id}`);
    return declineAlt(t, b.id);
  }
  // fuori da `meter.domain`: l'avviso alla struttura si addebita alla prenotazione, non alla conversazione del giocatore
  const r = await cancelBookingByPlayer({
    bookingId: b.id,
    userId: t.user.id,
    actor: actorOf(t),
    idempotencyKey: extra.idempotencyKey ?? (extra.actionId ? `chat:${extra.actionId}` : undefined),
  });
  if (r.status === "already_started") {
    closeBookingConflict(t, b.id);
    return { ok: false, text: t.c.text.alreadyStarted };
  }
  if (r.status === "not_active") {
    closeBookingConflict(t, b.id);
    return stale;
  }
  if (r.status !== "cancelled" && r.status !== "duplicate") return stale;
  closeBookingConflict(t, b.id);
  dropConsumed(t, `cancel:${b.id}`);
  const nb = await playerBooking(t.user.id, b.id);
  if (nb) t.widgets.push(bookingCard(t, nb));
  if (r.status === "cancelled") {
    note(t, `Il giocatore ha annullato la prenotazione ${b.code} (${slotLabel(b.startAt, b.endAt)}) e la struttura è stata avvisata.`);
    // le altre chat del giocatore perdono le azioni su questa prenotazione (questa è già pulita e si salva col turno). Siamo dentro la coda
    // della persona: la versione interna, senza coda (una seconda `enqueue` qui aspetterebbe per sempre il turno stesso)
    const { retireBookingInOtherChats } = await import("./orchestrator");
    await retireBookingInOtherChats(t.user.id, b.id, t.conv.id).catch((e) => console.error("[agent] cancel cleanup failed:", (e as Error).message));
  }
  return { ok: true, text: t.c.text.bookingCancelledByPlayer };
}

export async function acceptAlt(t: TurnCtx, bookingId: string, fieldId: string): Promise<{ ok: boolean; text: string }> {
  const denied = requireAuth(t, `alt:${bookingId}:${fieldId}`);
  if (denied) return { ok: false, text: t.c.text.stale };
  const r = await acceptAlternative({ bookingId, fieldId, userId: t.user.id, authorized: true });
  if (r.status !== "replaced") return { ok: false, text: r.status === "not_available" ? t.c.text.availabilityChanged : t.c.text.stale };
  for (const [k, p] of Object.entries(t.conv.scope.proposals)) if (p.kind === "alternative" && p.bookingId === bookingId) delete t.conv.scope.proposals[k];
  dropConsumed(t, `alt:${bookingId}:${fieldId}`);
  const nb = await playerBooking(t.user.id, r.newBookingId);
  if (nb) t.widgets.push(bookingCard(t, nb));
  markNotice(t.conv.scope, `booked:${r.newBookingId}`);
  note(t, `L'utente ha autorizzato l'alternativa: nuova prenotazione ${r.code}.`);
  return { ok: true, text: t.c.text.meetOnField };
}

/* ───────────────────────── Gestore ───────────────────────── */

/** Dopo un comando del gestore, i consumi del turno vanno all'operazione dell'entita su cui ha agito. */
export async function attachGestoreOp(t: TurnCtx, ref: { checkId?: string; child?: "external_event" | "delegation" }): Promise<void> {
  // senza giri del modello in questo turno non c'e nulla da riattribuire
  if (t.meter.responseIds.length === 0) return;
  let opId: string | undefined;
  let type: "availability_check" | "external_event" | "delegation" = "availability_check";
  if (ref.checkId) opId = await operationOfCheck(ref.checkId);
  else if (ref.child) {
    opId = await t.meter.latestChildOf(ref.child);
    type = ref.child;
  }
  if (opId) await t.meter.attachToOperation(opId, type);
  else await t.meter.attachToGestoreCommand();
}

/** `retract`: the gestore asked in writing to take his «sì» back, so the picker's «no» may do it (portal only). */
export function intervalPicker(t: TurnCtx, check: { id: string; fieldName: string; startAt: Date; endAt: Date }, opts: { retract?: boolean } = {}): ChatWidget {
  return {
    type: "interval_picker",
    title: t.c.title.occupiedInterval,
    subtitle: `${check.fieldName} · ${slotLabel(check.startAt, check.endAt)}`,
    checkId: check.id,
    from: check.startAt.toISOString(),
    to: check.endAt.toISOString(),
    reasons: [
      { value: "external", label: t.c.label.reasonExternal, selected: true },
      { value: "other", label: t.c.label.reasonOther, selected: false },
      { value: "closure", label: t.c.label.reasonClosure, selected: false },
    ],
    actions: [t.act(t.c.label.registerUnavailable, "primary", "check_busy_confirm", { checkId: check.id, ...(opts.retract ? { retract: true } : {}) })],
  };
}

/** Le prenotazioni di una proposta come le legge il modello: gia mostrate in chat, che non le ripeta. */
const forModel = (list: Array<{ code: string; fieldName: string; startAt: Date; endAt: Date }>, leftAfterSkip = true) => ({
  bookings_to_cancel: list.map((b) => ({ code: b.code, field: b.fieldName, slot: slotLabel(b.startAt, b.endAt) })),
  can_skip_booked: leftAfterSkip,
  hint: OVERWRITE_COPY.hint,
});

/**
 * Chi autorizza la scrittura (Trello #103, D43). Conferma piena (le prenotazioni si annullano): serve il «sì» visto dal codice
 * (`t.authorized`), mai il solo modello. Conferma parziale (`skipBooked`: nessuna prenotazione si annulla) basta la lettura del
 * modello, ma solo se la proposta esiste con prenotazioni e codice, e' di un turno precedente, ha meno di 30 minuti e la risposta
 * e' scritta a mano (non un tocco). Restituisce `authorization_required` oppure null.
 */
export function overwriteAuth(t: TurnCtx, key: string, p: { bookings?: number; previewToken?: string; createdAt: string } | undefined, skipBooked: boolean): string | null {
  if (!skipBooked) return requireAuth(t, key);
  const denied = "authorization_required";
  if (!p || !((p.bookings ?? 0) > 0) || !p.previewToken) return denied;
  const made = Date.parse(p.createdAt);
  if (!(made < t.now.getTime())) return denied; // il modello non propone e conferma nello stesso turno
  if (!(t.now.getTime() - made < OPTIONS_STALE_MS)) return denied;
  if (t.typed !== true) return denied; // un tocco non e' una lettura del modello
  return null;
}

// `maintenance`: proposte e selettori vecchi; il dominio (answer.ts) lo normalizza in «Altro» e senza nota tiene «Manutenzione» (Trello #125, D56)
export const REASON_MAP = { external: "external", other: "other", maintenance: "maintenance", closure: "closure" } as const;

type AnswerCheckOut = {
  status: string;
  ok: boolean;
  text: string;
  done?: boolean;
  choices?: Array<{ field_id: string; name: string }>;
  /** La «no» va sopra prenotazioni: nulla e' scritto, la proposta aspetta la risposta del gestore. */
  proposal_id?: string;
  bookings_to_cancel?: Array<{ code: string; field: string; slot: string }>;
  can_skip_booked?: boolean;
  hint?: string;
  /** A «no» with another free interval (Trello #126): what was marked Disponibile, for the model to say back. */
  free?: { fields: string[]; from: string; to: string; opened: boolean; full: boolean; offered_searches: number };
};

/** The free interval of a «no» as the gestore said it: the same fields, the same wall-clock times (structure timezone). */
export type FreeSlotArg = { fieldIds: string[]; from: Date; to: Date };

async function freeOutcome(structureId: string, f: FreeSlotArg, alt: { opened: Array<{ fieldId: string; from: Date; to: Date }>; offeredSearchIds: string[] }): Promise<NonNullable<AnswerCheckOut["free"]>> {
  const [st] = await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, structureId));
  const hm = new Intl.DateTimeFormat("it-IT", { timeZone: st?.tz ?? "Europe/Rome", hour: "2-digit", minute: "2-digit" });
  const rows = await db.select({ id: schema.fields.id, name: schema.fields.name }).from(schema.fields).where(inArray(schema.fields.id, f.fieldIds));
  const opened = alt.opened.length > 0;
  return {
    fields: f.fieldIds.map((id) => rows.find((r) => r.id === id)?.name ?? id),
    from: hm.format(f.from),
    to: hm.format(f.to),
    opened,
    full: opened && (await freeIsFull(f.fieldIds, f.from, f.to, alt.opened)),
    offered_searches: alt.offeredSearchIds.length,
  };
}

export async function answerCheckCmd(
  t: TurnCtx,
  p: {
    checkId: string;
    answer: "yes" | "no";
    fieldId?: string;
    busyFrom?: Date;
    busyTo?: Date;
    reason?: keyof typeof REASON_MAP;
    /** Motivo scritto dal gestore (chiusura/«Altro»): lo leggono i giocatori. */
    note?: string;
    idempotencyKey?: string;
    noInterval?: boolean;
    ifUnanswered?: boolean;
    /** «No» with another interval the gestore said is free (Trello #126, D52): kept in the proposal and passed again on confirm/retry. */
    freeSlot?: FreeSlotArg;
    /** Canali dell'agente: sopra prenotazioni non scrive senza il codice dell'elenco mostrato; elenca e chiede. */
    requirePreview?: boolean;
    previewToken?: string;
    skipBooked?: boolean;
    /** Gia passata dalla proposta senza prenotazioni: non si ripropone un'altra volta. */
    retried?: boolean;
  },
): Promise<AnswerCheckOut> {
  const res = await t.meter.domain(() =>
    domainCommands.answerCheck({
      checkId: p.checkId,
      answer: p.answer,
      fieldId: p.fieldId,
      busyFrom: p.busyFrom,
      busyTo: p.busyTo,
      reason: p.reason ? REASON_MAP[p.reason] : undefined,
      note: p.note,
      ifUnanswered: p.ifUnanswered,
      ...(p.answer === "no" && p.freeSlot ? { freeSlot: p.freeSlot } : {}),
      ...(p.answer === "no" && p.requirePreview ? { requirePreview: true, previewToken: p.previewToken, skipBooked: p.skipBooked } : {}),
      actor: actorOf(t),
      idempotencyKey: p.idempotencyKey,
    }),
  );
  // «sì» with several fields of the format wanted (or a stale choice): ask which one, one action per field
  if (res.needsField && res.status !== "rejected" && res.needsField.choices.length > 0) {
    const nf = res.needsField;
    t.widgets.push({
      type: "actions",
      actions: nf.choices.map((c) => t.act(c.name, "secondary", "check_field", { checkId: nf.checkId, fieldId: c.fieldId })),
    });
    if (res.status === "applied") await attachGestoreOp(t, { checkId: p.checkId });
    const context = [nf.structureName, `calcio a ${nf.footballType}`, slotLabel(new Date(nf.startAt), new Date(nf.endAt))].join(" · ");
    return {
      status: res.status,
      ok: res.status !== "stale",
      text: `${res.status === "stale" ? `${t.c.text.fieldTaken}\n` : ""}${t.c.text.chooseField}\n${context}`,
      done: false,
      choices: nf.choices.map((c) => ({ field_id: c.fieldId, name: c.name })),
    };
  }
  if (res.status === "rejected" && res.reason === "invalid_field") return { status: res.status, ok: false, text: t.c.text.invalidField };
  if (res.status === "applied" || res.status === "duplicate") {
    await attachGestoreOp(t, { checkId: p.checkId });
    if (p.answer === "yes" && res.booked) {
      // the «sì» booked the slot: the reply is the booking notice itself (no call or message follows)
      const bookedId = res.booked.bookingId;
      const notice = await bookingNoticeFor(bookedId).catch(async () => {
        // the booking is committed and silent: if its notice cannot be built the regular one goes out
        await requestBookingNotice(bookedId, "reply_failed").catch(() => undefined);
        return null;
      });
      if (notice) {
        t.widgets.push({ type: "info", text: notice.text });
        note(t, "Il gestore ha risposto Sì a una verifica e la prenotazione è stata effettuata.");
        // la risposta è l'avviso della prenotazione: «annullala» che segue si riferisce a questa
        t.conv.scope.lastNotice = { kind: "booking.notice", bookingId: bookedId, at: new Date().toISOString() };
        return { status: res.status, ok: true, text: notice.text };
      }
    }
    if (p.answer === "yes") {
      t.widgets.push({ type: "info", text: t.c.text.canStillReceive });
      note(t, "Il gestore ha risposto Sì a una verifica.");
      return { status: res.status, ok: true, text: t.c.title.availabilityRegistered };
    }
    if (p.noInterval) {
      note(t, "Il gestore ha risposto No a una verifica scrivendo «no»: registrato senza intervallo occupato; se lo scrive, usa record_external_event.");
      return { status: res.status, ok: true, text: NO_RECORDED };
    }
    // T3 / T5 dicono quello che e successo davvero, non quello che la proposta elencava
    const nCancelled = res.conflictBookingIds?.length ?? 0;
    const nKept = res.skippedBookingIds?.length ?? 0;
    const resultDetails = [...(nKept > 0 ? [OVERWRITE_COPY.kept(nKept)] : []), ...(nCancelled > 0 ? [OVERWRITE_COPY.cancelled(nCancelled)] : [])];
    t.widgets.push({
      type: "result_card",
      state: "external",
      title: t.c.title.calendarUpdated,
      subtitle: t.c.text.noNeedReinsert,
      ...(resultDetails.length ? { details: resultDetails } : {}),
    });
    note(t, "Il gestore ha risposto No a una verifica e ha registrato l'intervallo occupato.");
    const free = p.freeSlot && res.alternative ? await freeOutcome((await db.select({ s: schema.availabilityChecks.structureId }).from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, p.checkId)))[0]!.s, p.freeSlot, res.alternative) : undefined;
    return { status: res.status, ok: true, text: t.c.title.calendarUpdated, ...(free ? { free } : {}) };
  }
  // l'intervallo copre prenotazioni (Trello #103): nulla e' scritto; si elencano e si chiede, la scrittura segue la risposta
  if (res.status === "rejected" && (res.reason === "preview_required" || res.reason === "preview_changed") && !p.retried) {
    const [check] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, p.checkId));
    if (check) {
      return proposeCheckNo(t, {
        checkId: p.checkId,
        from: p.busyFrom ?? check.startAt,
        to: p.busyTo ?? check.endAt,
        reason: p.reason,
        note: p.note,
        ifUnanswered: p.ifUnanswered,
        freeSlot: p.freeSlot,
        changed: Boolean(p.previewToken),
      });
    }
  }
  if (res.status === "rejected" && res.reason === "invalid_free_interval") {
    return { status: "free_invalid", ok: false, text: "", hint: "l'intervallo libero non è più valido: chiedi da che ora a che ora è libero e su quale campo" };
  }
  return { status: res.status, ok: false, text: t.c.text.stale };
}

/**
 * «No» con l'intervallo sopra prenotazioni (Trello #103, D43): anteprima, proposta con il codice dell'elenco e le due azioni.
 * Senza prenotazioni scrive subito (come prima). `changed`: l'elenco e' cambiato dopo una proposta precedente.
 */
export async function proposeCheckNo(
  t: TurnCtx,
  p: { checkId: string; from: Date; to: Date; reason?: keyof typeof REASON_MAP; note?: string; ifUnanswered?: boolean; freeSlot?: FreeSlotArg; changed?: boolean },
): Promise<AnswerCheckOut> {
  const stale: AnswerCheckOut = { status: "stale", ok: false, text: t.c.text.stale, done: false };
  const pv = await t.meter.domain(() => previewCheckNo({ checkId: p.checkId, busyFrom: p.from, busyTo: p.to, actor: actorOf(t) }));
  if (pv.status !== "applied") return stale;
  const list = pv.bookings ?? [];
  if (list.length === 0) {
    return answerCheckCmd(t, { checkId: p.checkId, answer: "no", busyFrom: p.from, busyTo: p.to, reason: p.reason, note: p.note, ifUnanswered: p.ifUnanswered, freeSlot: p.freeSlot, requirePreview: true, retried: true });
  }
  // una sola proposta aperta per verifica: la nuova sostituisce la vecchia (la sua azione risponde «non piu disponibile»)
  for (const [oldId, q] of Object.entries(t.conv.scope.proposals)) {
    if (q.kind === "check_no" && q.checkId === p.checkId) {
      delete t.conv.scope.proposals[oldId];
      dropConsumed(t, `checkno:${oldId}`);
    }
  }
  const id = newId();
  t.conv.scope.proposals[id] = {
    kind: "check_no",
    id,
    checkId: p.checkId,
    from: p.from.toISOString(),
    to: p.to.toISOString(),
    ...(p.reason ? { reason: p.reason } : {}),
    ...(p.note ? { note: p.note } : {}),
    ...(p.ifUnanswered ? { ifUnanswered: true } : {}),
    ...(p.freeSlot ? { freeSlot: { fieldIds: p.freeSlot.fieldIds, from: p.freeSlot.from.toISOString(), to: p.freeSlot.to.toISOString() } } : {}),
    ...(pv.previewToken ? { previewToken: pv.previewToken } : {}),
    bookings: list.length,
    createdAt: new Date().toISOString(),
  };
  if (p.changed) t.widgets.push({ type: "info", text: OVERWRITE_COPY.changed });
  t.widgets.push(
    { type: "info", text: OVERWRITE_COPY.question(list, "slot") },
    {
      type: "actions",
      actions: [
        t.act(t.c.label.registerUnavailable, "primary", "check_no_confirm", { proposalId: id }, { yes: true }),
        t.act(t.c.label.cancel, "ghost", "proposal_cancel", { proposalId: id }, { no: true }),
      ],
    },
  );
  return { status: "confirmation_requested", ok: false, done: false, text: "", proposal_id: id, ...forModel(list, pv.leftAfterSkip !== false) };
}

/**
 * Conferma della «no» proposta: piena (le prenotazioni si annullano, serve il «sì» visto dal codice) o parziale
 * (`skipBooked`, vedi `overwriteAuth`). Se l'elenco e' cambiato la proposta si ritira e ne nasce una nuova (id nuovo).
 */
export async function confirmCheckNo(
  t: TurnCtx,
  proposalId: string,
  opts: { skipBooked?: boolean } = {},
): Promise<{ ok: boolean; text: string; reproposed?: AnswerCheckOut; free?: AnswerCheckOut["free"] }> {
  const stale = { ok: false, text: t.c.text.stale };
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "check_no") return stale;
  if (overwriteAuth(t, `checkno:${proposalId}`, p, opts.skipBooked === true)) return stale;
  const r = await answerCheckCmd(t, {
    checkId: p.checkId,
    answer: "no",
    busyFrom: new Date(p.from),
    busyTo: new Date(p.to),
    reason: p.reason as keyof typeof REASON_MAP | undefined,
    note: p.note,
    ifUnanswered: p.ifUnanswered,
    ...(p.freeSlot ? { freeSlot: { fieldIds: p.freeSlot.fieldIds, from: new Date(p.freeSlot.from), to: new Date(p.freeSlot.to) } } : {}),
    requirePreview: true,
    previewToken: p.previewToken,
    skipBooked: opts.skipBooked === true,
    idempotencyKey: `chat:checkno:${proposalId}`,
  });
  if (r.status === "confirmation_requested") {
    // l'elenco e' cambiato: la proposta vecchia e' gia stata sostituita da quella nuova
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `checkno:${proposalId}`);
    return { ok: false, text: "", reproposed: r };
  }
  if (r.status === "free_invalid") {
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `checkno:${proposalId}`);
    return { ok: false, text: r.hint ?? t.c.text.stale };
  }
  if (r.status === "applied" || r.status === "duplicate" || r.status === "stale") {
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `checkno:${proposalId}`);
    // la verifica e' chiusa: i suoi «sì / no» e il selettore non devono rispondere ancora
    if (r.ok) for (const [id, a] of Object.entries(t.conv.scope.pending)) if ((a.command === "check_answer" || a.command === "check_busy_confirm") && a.args.checkId === p.checkId) delete t.conv.scope.pending[id];
  }
  return { ok: r.ok, text: r.text, ...(r.free ? { free: r.free } : {}) };
}

/** Esito di `proposeExternal`: gli stessi oggetti che lo strumento `record_external_event` restituisce al modello. */
export type ExternalProposeResult =
  | { status: "invalid_interval" }
  | ({ status: "confirmation_requested"; proposal_id: string; field: string; from: string; to: string } & Partial<ReturnType<typeof forModel>>);

/**
 * Propone l'occupazione di un campo: anteprima, proposta salvata CON il codice dell'elenco (la conferma lo rimanda al server),
 * scheda e le tre azioni di sempre. Con prenotazioni sull'intervallo la frase «Registra subito…» lascia il posto all'elenco (T1, T4).
 * `changed`: l'elenco e' cambiato dopo una proposta precedente.
 */
export async function proposeExternal(
  t: TurnCtx,
  p: { field: { id: string; name: string; structureId: string }; from: Date; to: Date; note?: string; changed?: boolean },
): Promise<ExternalProposeResult> {
  const preview = await t.meter.domain(() =>
    previewExternalEvents({ structureId: p.field.structureId, fieldId: p.field.id, ranges: [{ from: p.from, to: p.to }], actor: actorOf(t) }),
  );
  if (preview.status !== "applied") return { status: "invalid_interval" };
  const list = preview.bookings ?? [];
  const id = newId();
  t.conv.scope.proposals[id] = {
    kind: "external",
    id,
    structureId: p.field.structureId,
    fieldId: p.field.id,
    from: p.from.toISOString(),
    to: p.to.toISOString(),
    note: p.note,
    // il codice vale anche con l'elenco vuoto: una prenotazione arrivata dopo la proposta fa rifare la domanda
    ...(preview.previewToken ? { previewToken: preview.previewToken } : {}),
    bookings: list.length,
    createdAt: new Date().toISOString(),
  };
  if (p.changed) t.widgets.push({ type: "info", text: OVERWRITE_COPY.changed });
  t.widgets.push(
    {
      type: "result_card",
      state: "external",
      title: p.field.name,
      subtitle: slotLabel(p.from, p.to),
      ...(p.note ? { details: [p.note] } : {}),
      refs: { fieldId: p.field.id },
    },
    { type: "info", text: list.length > 0 ? OVERWRITE_COPY.question(list, "slot") : t.c.text.registerNow },
    {
      type: "actions",
      actions: [
        t.act(`Sì, fino alle ${hhmm(p.to)}`, "secondary", "external_confirm", { proposalId: id }, { yes: true }),
        t.act(t.c.label.changeDuration, "ghost", "external_change_duration", { proposalId: id }, { no: true }),
        t.act(t.c.label.confirmExternal, "primary", "external_confirm", { proposalId: id }),
      ],
    },
  );
  return { status: "confirmation_requested", proposal_id: id, field: p.field.name, from: p.from.toISOString(), to: p.to.toISOString(), ...(list.length > 0 ? forModel(list, preview.leftAfterSkip !== false) : {}) };
}

/**
 * Conferma dell'occupazione: piena o parziale (`skipBooked`, vedi `overwriteAuth`). Se le prenotazioni non sono piu quelle
 * dell'elenco mostrato non scrive: la proposta si ritira e ne nasce una nuova. `nothingLeft`: tolte le prenotazioni non resta
 * nulla, la proposta resta.
 */
export async function confirmExternal(
  t: TurnCtx,
  proposalId: string,
  opts: { skipBooked?: boolean } = {},
): Promise<{ ok: boolean; text: string; reproposed?: Extract<ExternalProposeResult, { status: "confirmation_requested" }>; nothingLeft?: boolean }> {
  const stale = { ok: false, text: t.c.text.stale };
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "external") return stale;
  const denied = overwriteAuth(t, `external:${proposalId}`, p, opts.skipBooked === true);
  if (denied) return stale;
  const r = await t.meter.domain(() =>
    recordExternalEvent({
      structureId: p.structureId,
      fieldId: p.fieldId,
      from: new Date(p.from),
      to: new Date(p.to),
      note: p.note,
      requirePreview: true,
      previewToken: p.previewToken,
      skipBooked: opts.skipBooked === true,
      actor: actorOf(t),
      idempotencyKey: `chat:ext:${proposalId}`,
    }),
  );
  if (r.status === "duplicate") {
    // gia registrata (idempotenza): la proposta e esaurita
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `external:${proposalId}`);
    return { ok: true, text: t.c.text.stale };
  }
  if (r.status === "rejected" && (r.reason === "preview_changed" || r.reason === "preview_required")) {
    // niente e' stato scritto: la proposta (e la sua conferma) escono, la nuova elenca le prenotazioni di adesso
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `external:${proposalId}`);
    const f = (await gestoreFields(t.user.structureIds)).find((x) => x.id === p.fieldId);
    if (!f) return stale;
    const again = await proposeExternal(t, { field: f, from: new Date(p.from), to: new Date(p.to), note: p.note, changed: true });
    if (again.status !== "confirmation_requested") return stale;
    return { ok: false, text: "", reproposed: again };
  }
  if (r.status === "rejected" && r.reason === "nothing_left") return { ok: false, text: OVERWRITE_COPY.nothingLeft(p.bookings ?? 1), nothingLeft: true };
  if (r.status !== "applied") return { ok: false, text: `${t.c.text.stale} (${r.reason ?? r.status})` };
  delete t.conv.scope.proposals[proposalId];
  dropConsumed(t, `external:${proposalId}`);
  await attachGestoreOp(t, { child: "external_event" });
  const f = (await gestoreFields(t.user.structureIds)).find((x) => x.id === p.fieldId);
  const kept = r.skippedBookingIds?.length ?? 0;
  const cancelled = r.conflictBookingIds?.length ?? 0;
  t.widgets.push({
    type: "result_card",
    state: "external",
    title: t.c.title.registeredShared,
    subtitle: `${f?.name ?? ""} · ${slotLabel(new Date(p.from), new Date(p.to))}`.trim(),
    refs: { eventId: r.eventId, fieldId: p.fieldId },
    ...(kept > 0 ? { details: [OVERWRITE_COPY.kept(kept)] } : cancelled > 0 ? { details: [OVERWRITE_COPY.cancelled(cancelled)] } : {}),
    actions: [t.navAction(t.c.label.viewEvent, `calendar:${p.fieldId}:${p.from}`)],
  });
  note(t, `Il gestore ha confermato un'occupazione esterna (${f?.name ?? "campo"}).`);
  return { ok: true, text: t.c.title.registeredShared };
}

/** Esito di `proposeClosure`: gli stessi oggetti che lo strumento `close_structure` restituisce al modello. */
export type ClosureProposeResult =
  | { status: "no_active_fields" }
  | { status: "invalid_interval"; reason?: string }
  | { status: "already_closed"; message: string }
  | {
      status: "confirmation_requested";
      proposal_id: string;
      structure: string;
      ranges: Array<{ from: string; to: string }>;
    } & ReturnType<typeof forModel>;

/**
 * Propone la chiusura: anteprima, proposta salvata CON il token dell'anteprima (la conferma lo rimanda al server) e widget.
 * `changed`: le prenotazioni sono cambiate dopo una proposta precedente; il testo che lo dice precede la nuova scheda.
 */
export async function proposeClosure(
  t: TurnCtx,
  p: { structure: { id: string; name: string }; field?: { id: string; name: string }; showName: boolean; ranges: Array<{ from: Date; to: Date }>; note?: string; changed?: boolean },
): Promise<ClosureProposeResult> {
  const preview = await previewClosure({ structureId: p.structure.id, ranges: p.ranges, fieldId: p.field?.id, actor: actorOf(t) });
  if (preview.reason === "no_fields") {
    t.widgets.push({ type: "info", text: CLOSURE_COPY.noFields });
    return { status: "no_active_fields" };
  }
  if (preview.status !== "applied") return { status: "invalid_interval", reason: preview.reason };
  // tutto gia chiuso: nessuna proposta, solo il testo
  if (preview.changes === false) {
    const msg = p.field ? CLOSURE_COPY.alreadyClosedField : CLOSURE_COPY.alreadyClosed;
    t.widgets.push({ type: "info", text: msg });
    return { status: "already_closed", message: msg };
  }
  const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, p.structure.id));
  const cancelled = preview.bookings ?? [];
  // la stessa chiusura riproposta (stessa struttura, stesso campo o nessuno, stessi intervalli: es. con il motivo aggiunto)
  // sostituisce la vecchia; chiusure diverse (un altro campo, altri giorni) restano confermabili
  const sameRanges = (a: Array<{ from: string; to: string }>) =>
    a.length === p.ranges.length && a.every((r, i) => r.from === p.ranges[i]!.from.toISOString() && r.to === p.ranges[i]!.to.toISOString());
  for (const [oldId, q] of Object.entries(t.conv.scope.proposals)) {
    if (q.kind === "closure" && q.structureId === p.structure.id && (q.fieldId ?? null) === (p.field?.id ?? null) && sameRanges(q.ranges)) {
      delete t.conv.scope.proposals[oldId];
      dropConsumed(t, `closure:${oldId}`);
    }
  }
  const id = newId();
  const ranges = p.ranges.map((r) => ({ from: r.from.toISOString(), to: r.to.toISOString() }));
  t.conv.scope.proposals[id] = {
    kind: "closure",
    id,
    structureId: p.structure.id,
    ...(p.field ? { fieldId: p.field.id } : {}),
    ranges,
    note: p.note,
    ...(preview.previewToken ? { previewToken: preview.previewToken } : {}),
    bookings: cancelled.length,
    createdAt: new Date().toISOString(),
  };
  const runs = groupRuns(p.ranges, row ?? { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" });
  if (p.changed) t.widgets.push({ type: "info", text: CLOSURE_COPY.bookingsChanged });
  // le conseguenze stanno nella scheda (`impact`); l'info che le ripete resta per le app già installate e i canali di testo
  t.widgets.push(
    { type: "info", text: CLOSURE_COPY.bookingsInfo(cancelled), inCard: true },
    {
      type: "result_card",
      state: "external",
      look: "proposal",
      // una chiusura non è un'occupazione esterna: l'etichetta di stato lo dice (lo stato resta per le app già installate)
      statusLabel: t.c.label.statusClosed,
      title: p.field ? CLOSURE_COPY.titleField : CLOSURE_COPY.title,
      ...(p.field ? { subtitle: p.showName ? `${p.structure.name} · ${p.field.name}` : p.field.name } : p.showName ? { subtitle: p.structure.name } : {}),
      details: [...CLOSURE_COPY.runLines(runs, CLOSURE_COPY.runLine), p.field ? CLOSURE_COPY.onlyField : CLOSURE_COPY.allFields, CLOSURE_COPY.reasonLine(p.note)],
      ...(p.note ? {} : { question: CLOSURE_COPY.noteQuestion }),
      lines: [...CLOSURE_COPY.runLines(runs, CLOSURE_COPY.runLine), p.field ? CLOSURE_COPY.onlyField : CLOSURE_COPY.allFields],
      impact: CLOSURE_COPY.bookingsImpact(cancelled),
      noteInput: { label: CLOSURE_COPY.noteLabel, placeholder: CLOSURE_COPY.notePlaceholder, maxLength: 300, ...(p.note ? { value: p.note } : {}) },
      actions: [
        t.act(p.field ? CLOSURE_COPY.confirmButtonField : CLOSURE_COPY.confirmButton, "primary", "closure_confirm", { proposalId: id }, { yes: true }),
        t.act(t.c.label.cancel, "ghost", "proposal_cancel", { proposalId: id }, { no: true }),
      ],
    },
  );
  return {
    status: "confirmation_requested",
    proposal_id: id,
    structure: p.structure.name,
    ranges,
    ...forModel(cancelled, preview.leftAfterSkip !== false),
  };
}

/**
 * Chiusura di tutta la struttura (Trello #82, D39): un solo comando per tutti i campi e tutti i giorni della proposta.
 * Se le prenotazioni da annullare non sono piu quelle dell'anteprima (o la proposta e' vecchia e non ha il token) non chiude:
 * la proposta si ritira e se ne crea una nuova (id nuovo, quindi non autorizzata dalla conferma di prima).
 */
export async function confirmClosure(
  t: TurnCtx,
  proposalId: string,
  opts: { skipBooked?: boolean; note?: string } = {},
): Promise<{ ok: boolean; text: string; nothingToClose?: boolean; nothingLeft?: boolean; reproposed?: Extract<ClosureProposeResult, { status: "confirmation_requested" }> }> {
  const stale = { ok: false, text: t.c.text.stale };
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "closure") return stale;
  const denied = overwriteAuth(t, `closure:${proposalId}`, p, opts.skipBooked === true);
  if (denied) return stale;
  // il motivo scritto nella scheda vince su quello della proposta (vuoto = nessun motivo); resta nella proposta per una nuova scheda
  if (opts.note !== undefined) p.note = opts.note || undefined;
  const r = await t.meter.domain(() =>
    closeStructure({
      structureId: p.structureId,
      ranges: p.ranges.map((x) => ({ from: new Date(x.from), to: new Date(x.to) })),
      note: p.note,
      previewToken: p.previewToken,
      fieldId: p.fieldId,
      skipBooked: opts.skipBooked === true,
      actor: actorOf(t),
      idempotencyKey: `chat:closure:${proposalId}`,
    }),
  );
  if (r.status === "duplicate") {
    // gia registrata (idempotenza): la proposta e esaurita; se invece era gia tutto chiuso lo dice
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `closure:${proposalId}`);
    return r.nothingToClose ? { ok: true, text: p.fieldId ? CLOSURE_COPY.alreadyClosedField : CLOSURE_COPY.alreadyClosed, nothingToClose: true } : { ok: true, text: t.c.text.stale };
  }
  if (r.status === "rejected" && (r.reason === "preview_changed" || r.reason === "preview_required")) {
    // niente e' stato scritto: la proposta (e la sua conferma) escono, la nuova elenca le prenotazioni di adesso
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `closure:${proposalId}`);
    const structs = await gestoreStructures(t.user.structureIds);
    const structure = structs.find((x) => x.id === p.structureId);
    if (!structure) return stale;
    const fieldRow = p.fieldId ? (await gestoreFields(t.user.structureIds)).find((x) => x.id === p.fieldId) : undefined;
    if (p.fieldId && !fieldRow) return stale;
    const again = await proposeClosure(t, {
      structure,
      ...(fieldRow ? { field: { id: fieldRow.id, name: fieldRow.name } } : {}),
      showName: structs.length > 1,
      ranges: p.ranges.map((x) => ({ from: new Date(x.from), to: new Date(x.to) })),
      note: p.note,
      changed: true,
    });
    if (again.status === "already_closed") return { ok: true, text: again.message, nothingToClose: true };
    if (again.status !== "confirmation_requested") return stale;
    return { ok: false, text: CLOSURE_COPY.bookingsChanged, reproposed: again };
  }
  if (r.status === "rejected" && r.reason === "nothing_left") return { ok: false, text: OVERWRITE_COPY.nothingLeft(p.bookings ?? 1), nothingLeft: true };
  if (r.status !== "applied") return { ok: false, text: `${t.c.text.stale} (${r.reason ?? r.status})` };
  delete t.conv.scope.proposals[proposalId];
  dropConsumed(t, `closure:${proposalId}`);
  await attachGestoreOp(t, { child: "external_event" });
  const n = r.conflictBookingIds?.length ?? 0;
  const kept = r.skippedBookingIds?.length ?? 0;
  const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, p.structureId));
  const runs = groupRuns(p.ranges.map((x) => ({ from: new Date(x.from), to: new Date(x.to) })), st ?? { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" });
  const allFields = await gestoreFields(t.user.structureIds);
  const closedField = p.fieldId ? allFields.find((x) => x.id === p.fieldId) : undefined;
  const anyField = closedField ?? allFields.find((x) => x.structureId === p.structureId);
  t.widgets.push({
    type: "result_card",
    state: "external",
    statusLabel: t.c.label.statusClosed,
    title: p.fieldId ? CLOSURE_COPY.doneTitleField : CLOSURE_COPY.doneTitle,
    look: "closed",
    // il campo come sottotitolo, poi una riga per voce (l'app nuova legge `lines`, i canali di testo e le app vecchie `details`)
    ...(() => {
      const rows = [CLOSURE_COPY.doneSubtitle(runs, CLOSURE_COPY.runLine), ...(p.note ? [CLOSURE_COPY.reasonLine(p.note)] : []), ...(kept > 0 ? [OVERWRITE_COPY.kept(kept)] : n > 0 ? [CLOSURE_COPY.doneBookings(n)] : [])];
      return { ...(closedField ? { subtitle: closedField.name } : {}), details: rows, lines: rows };
    })(),
    ...(anyField ? { actions: [t.navAction(t.c.label.viewEvent, `calendar:${anyField.id}:${p.ranges[0]!.from}`)] } : {}),
  });
  note(t, `Il gestore ha chiuso ${closedField ? closedField.name : "la struttura"}. Prenotazioni annullate: ${n}${kept > 0 ? `; lasciate valide: ${kept}` : ""}.`);
  return { ok: true, text: p.fieldId ? CLOSURE_COPY.doneTitleField : CLOSURE_COPY.doneTitle };
}

/**
 * «Rendi disponibile la struttura»: libera in una volta le chiusure dell'intervallo su tutti i campi, lasciando chiuso il resto (D39).
 * Con `open` gli slot liberati per intero diventano Aperti (#103); i pulsanti salvati prima del rilascio non lo portano.
 */
export async function reopenStructure(t: TurnCtx, args: { structureId: string; from: string; to: string; open?: boolean; series?: "from"; seriesId?: string }): Promise<{ ok: boolean; text: string }> {
  const from = new Date(args.from);
  const to = new Date(args.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return { ok: false, text: t.c.text.stale };
  const wholeSeries = args.series === "from";
  // «da questa in poi» senza una serie valida non si riduce in silenzio a una riapertura singola
  if (wholeSeries && !(typeof args.seriesId === "string" && /^[0-9a-f-]{36}$/i.test(args.seriesId))) return { ok: false, text: t.c.text.stale };
  const r = await t.meter.domain(() => reopenClosure({ structureId: args.structureId, ranges: [{ from, to }], actor: actorOf(t), ...(args.open ? { open: true } : {}), ...(wholeSeries ? { series: "from" as const, seriesId: args.seriesId } : {}) }));
  // gia' riaperta (idempotenza): niente da rifare
  if (r.status !== "applied") return { ok: r.status === "duplicate", text: t.c.text.stale };
  await attachGestoreOp(t, { child: "external_event" });
  const many0 = wholeSeries && (r.released ?? 0) > 0;
  const title = many0 ? t.c.title.occurrencesReopened : CLOSURE_COPY.reopenTitle;
  t.widgets.push(
    { type: "result_card", state: "available", title, subtitle: t.c.text.calendarAlreadyUpdated },
    { type: "info", text: CLOSURE_COPY.reopenInfo },
  );
  const many = many0 ? ` (occorrenze riaperte: ${r.released})` : "";
  note(t, (args.open ? "Il gestore ha tolto la chiusura della struttura: gli slot sono disponibili." : "Il gestore ha tolto la chiusura della struttura.") + many);
  return { ok: true, text: title };
}

export async function releaseExternal(t: TurnCtx, eventId: string, opts: { open?: boolean; series?: "from" } = {}): Promise<{ ok: boolean; text: string }> {
  const [before] = await db.select({ kind: schema.externalEvents.kind }).from(schema.externalEvents).where(eq(schema.externalEvents.id, eventId));
  const reopen = before?.kind === "closed";
  const open = opts.open === true;
  const r = await t.meter.domain(() => removeExternalEvent(eventId, actorOf(t), { open, ...(opts.series === "from" ? { series: "from" as const } : {}) }));
  // duplicate: gia liberato (idempotenza)
  if (r.status === "duplicate") return { ok: true, text: t.c.text.stale };
  if (r.status !== "applied") return { ok: false, text: t.c.text.stale };
  await attachGestoreOp(t, { child: "external_event" });
  // con `open` e nessuno slot intero liberato: «Evento liberato»; il pulsante vecchio (senza `open`) resta com'era
  const wholeSeries = opts.series === "from" && (r.released ?? 0) > 0;
  const title = wholeSeries ? (reopen ? t.c.title.occurrencesReopened : t.c.title.occurrencesReleased) : reopen ? t.c.title.fieldReopened : !open || (r.openedSlots ?? 0) > 0 ? t.c.title.fieldFreeAgain : t.c.text.eventReleased;
  t.widgets.push({ type: "result_card", state: "available", title, subtitle: t.c.text.calendarAlreadyUpdated });
  const opened = open ? ": gli slot liberati sono disponibili" : "";
  const many = wholeSeries ? ` Occorrenze liberate: ${r.released}.` : "";
  note(t, (reopen ? `Il gestore ha tolto la chiusura di un campo${open ? ": gli slot sono disponibili" : ""}.` : `Il gestore ha liberato un'occupazione esterna${opened}.`) + many);
  return { ok: true, text: title };
}

/* ───────────────────────── «Segna disponibile» (Trello #103) ───────────────────────── */

type OpenProposeResult =
  | { status: "confirmation_requested"; proposal_id: string; field: string; included: number; excluded: number; overwrite: boolean }
  | { status: string; [k: string]: unknown };

/** Primo inizio e ultima fine degli slot inclusi dell'anteprima. */
function includedBounds(preview: OpenPreview): { first: Date; last: Date } | null {
  const inc = preview.slots.filter((x) => x.status === "included");
  if (inc.length === 0) return null;
  return { first: new Date(Math.min(...inc.map((x) => x.startAt.getTime()))), last: new Date(Math.max(...inc.map((x) => x.endAt.getTime()))) };
}

/**
 * Propone «Segna disponibile»: la scheda (campo, orari, numero di slot), l'elenco delle prenotazioni che si annullerebbero se ce ne sono
 * e le due azioni. Una sola proposta aperta per campo. Il codice dell'elenco viaggia nella proposta: la conferma lo rimanda al server.
 * `changed`: le prenotazioni sono cambiate dopo una proposta precedente.
 */
export async function proposeOpen(
  t: TurnCtx,
  p: { field: { id: string; name: string; structureId: string }; args: Record<string, unknown>; overwrite: boolean; preview: OpenPreview; changed?: boolean },
): Promise<OpenProposeResult> {
  const oc = openCopy(t.brand);
  const { field, preview } = p;
  for (const [oldId, q] of Object.entries(t.conv.scope.proposals)) {
    if (q.kind === "open" && q.fieldId === field.id) {
      delete t.conv.scope.proposals[oldId];
      dropConsumed(t, `delegation:${oldId}`);
    }
  }
  const list = preview.bookingList ?? [];
  const id = newId();
  t.conv.scope.proposals[id] = {
    kind: "open",
    id,
    structureId: field.structureId,
    fieldId: field.id,
    args: p.args,
    overwrite: p.overwrite,
    ...(preview.previewToken ? { previewToken: preview.previewToken } : {}),
    bookings: list.length,
    createdAt: new Date().toISOString(),
  };
  const bounds = includedBounds(preview);
  const recurring = p.args.kind === "recurring";
  if (p.changed) t.widgets.push({ type: "info", text: OVERWRITE_COPY.changed });
  t.widgets.push({
    type: "result_card",
    state: "available",
    title: field.name,
    refs: { fieldId: field.id },
    ...(recurring
      ? { subtitle: oc.ruleLine(p.args as Parameters<typeof oc.ruleLine>[0]), details: [oc.toOpen(preview.includedMinutes), oc.excluded(preview.excludedMinutes), oc.noRenew] }
      : { subtitle: bounds ? slotLabel(bounds.first, bounds.last) : "", details: [oc.count(preview.includedMinutes)] }),
  });
  t.widgets.push({ type: "info", text: list.length > 0 ? OVERWRITE_COPY.question(list, preview.slots.filter((x) => x.status === "included").length === 1 ? "slot" : "closure") : oc.bookable() });
  t.widgets.push({
    type: "actions",
    actions: [
      t.act(t.c.label.confirmOpen, "primary", "delegation_confirm", { proposalId: id }, { yes: true }),
      t.act(t.c.label.cancel, "ghost", "delegation_cancel", { proposalId: id }, { no: true }),
    ],
  });
  return {
    status: "confirmation_requested",
    proposal_id: id,
    field: field.name,
    included: preview.included,
    excluded: preview.excluded,
    overwrite: p.overwrite,
    ...(list.length > 0 ? forModel(list, preview.leftAfterSkip === true) : {}),
  };
}

/** Anteprima + proposta di «Segna disponibile» per la richiesta testuale `args` (tool `preview_open_slots` e vecchie proposte). */
export async function previewAndProposeOpen(
  t: TurnCtx,
  field: { id: string; name: string; structureId: string },
  args: Record<string, unknown>,
  opts: { changed?: boolean } = {},
): Promise<OpenProposeResult> {
  const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, field.structureId));
  if (!row) return { status: "error", error: "structure_not_found" };
  const built = buildOpenSpec({ ...args, fieldId: field.id }, row);
  if ("error" in built) return { status: "missing_details", error: built.error };
  const overwrite = args.kind !== "recurring";
  const pv = await t.meter.domain(() => previewOpenSlots(field.structureId, built.spec, { overwrite, withBookings: overwrite }));
  if ("error" in pv) {
    if (pv.error === "not_half_hour") {
      return { status: "not_half_hour", hint: "gli orari si segnano disponibili alla mezz'ora (:00 o :30), di qualunque durata da 30 minuti: chiedi di nuovo l'orario o usa kind multiple con una fascia allineata" };
    }
    if (pv.error === "period_too_long") {
      t.widgets.push({ type: "info", text: t.c.text.periodTooLong });
      return { status: "period_too_long" };
    }
    return { status: "error", error: pv.error };
  }
  if (pv.included === 0) {
    t.widgets.push({ type: "info", text: t.c.text.openNone });
    return { status: "nothing_to_open" };
  }
  return proposeOpen(t, { field, args, overwrite, preview: pv, changed: opts.changed });
}

/**
 * Conferma di «Segna disponibile»: piena (le prenotazioni elencate si annullano: serve il «sì» visto dal codice) o parziale
 * (`skipBooked`, vedi `overwriteAuth`). Se le prenotazioni non sono piu' quelle dell'elenco non scrive: la proposta si ritira e ne
 * nasce una nuova (id nuovo). `nothingLeft`: tolte le prenotazioni non resta nulla da aprire, la proposta resta.
 */
export async function confirmOpen(
  t: TurnCtx,
  proposalId: string,
  opts: { skipBooked?: boolean } = {},
): Promise<{ ok: boolean; text: string; reproposed?: Extract<OpenProposeResult, { status: "confirmation_requested" }>; nothingLeft?: boolean }> {
  const stale = { ok: false, text: t.c.text.stale };
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "open") return stale;
  const skip = opts.skipBooked === true;
  if (overwriteAuth(t, `delegation:${proposalId}`, p, skip)) return stale;
  const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, p.structureId));
  if (!row) return stale;
  const built = buildOpenSpec({ ...p.args, fieldId: p.fieldId }, row);
  if ("error" in built) return stale;
  const r = await t.meter.domain(() =>
    openSlots(p.structureId, built.spec, actorOf(t), {
      idempotencyKey: `chat:open:${proposalId}${skip ? ":skip" : ""}`,
      overwrite: p.overwrite,
      previewToken: p.previewToken,
      skipBooked: skip,
    }),
  );
  const finish = () => {
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `delegation:${proposalId}`);
  };
  if (r.status === "duplicate") {
    finish();
    return { ok: true, text: t.c.text.stale };
  }
  if (r.status === "rejected" && (r.reason === "preview_required" || r.reason === "preview_changed")) {
    // niente e' stato scritto: la proposta (e la sua conferma) escono, la nuova elenca le prenotazioni di adesso
    finish();
    const f = (await gestoreFields(t.user.structureIds)).find((x) => x.id === p.fieldId);
    if (!f) return stale;
    const again = await previewAndProposeOpen(t, f, p.args, { changed: true });
    if (again.status === "nothing_to_open") return { ok: false, text: t.c.text.openNone };
    if (again.status !== "confirmation_requested") return stale;
    return { ok: false, text: "", reproposed: again as Extract<OpenProposeResult, { status: "confirmation_requested" }> };
  }
  if (r.status === "rejected" && r.reason === "nothing_to_open") {
    if (skip) return { ok: false, text: OVERWRITE_COPY.nothingLeft(p.bookings || 1), nothingLeft: true };
    finish();
    return { ok: false, text: t.c.text.openNone };
  }
  if (r.status !== "applied") return { ok: false, text: `${t.c.text.stale} (${r.status === "rejected" ? r.reason : r.status})` };
  finish();
  await attachGestoreOp(t, { child: "delegation" });
  const oc = openCopy(t.brand);
  const f = (await gestoreFields(t.user.structureIds)).find((x) => x.id === p.fieldId);
  const fieldName = f?.name ?? "";
  const bounds = includedBounds(r.preview as OpenPreview);
  const kept = r.skippedBookingIds?.length ?? 0;
  const cancelled = r.cancelledBookingIds.length;
  const recurring = p.args.kind === "recurring";
  const title = oc.done();
  t.widgets.push({
    type: "result_card",
    state: "available",
    title,
    subtitle: recurring || !bounds ? fieldName : `${fieldName} · ${slotLabel(bounds.first, bounds.last)}`,
    ...(kept > 0 ? { details: [OVERWRITE_COPY.kept(kept)] } : cancelled > 0 ? { details: [OVERWRITE_COPY.cancelled(cancelled)] } : {}),
  });
  note(t, `Il gestore ha segnato disponibili orari per ${durationText(r.preview.includedMinutes)} in tutto (${fieldName || "campo"}). Prenotazioni annullate: ${cancelled}${kept ? `; lasciate valide: ${kept}` : ""}.`);
  return { ok: true, text: title };
}

/**
 * Una proposta di «delega» salvata prima del rilascio di #103 non apre nulla da sola: si ritira e al suo posto nasce una proposta
 * «Segna disponibile» con la scheda nuova e l'avviso delle prenotazioni; ci vuole un nuovo «sì».
 */
export async function reproposeOldDelegation(t: TurnCtx, proposalId: string): Promise<OpenProposeResult> {
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "delegation") return { status: "stale", message: t.c.text.stale };
  delete t.conv.scope.proposals[proposalId];
  dropConsumed(t, `delegation:${proposalId}`);
  const fieldId = (p.spec as { fieldId?: string } | null)?.fieldId;
  const f = fieldId ? (await gestoreFields(t.user.structureIds)).find((x) => x.id === fieldId) : undefined;
  if (!f) {
    t.widgets.push({ type: "info", text: t.c.text.stale });
    return { status: "stale", message: t.c.text.stale };
  }
  return previewAndProposeOpen(t, f, p.spec as Record<string, unknown>);
}

/** Conferma prima di annullare: «Annullo la prenotazione #X. Motivo per il giocatore: «…»» e il pulsante «Annulla la prenotazione». */
export async function proposeConflictConfirmation(t: TurnCtx, bookingRef: string, reason: "already_busy" | "closure" | "other", details?: string): Promise<{ text: string; done: boolean }> {
  const b = await structureBooking(t.user.structureIds, bookingRef);
  if (!b) return { text: t.c.text.stale, done: false };
  const text = conflictConfirmText(b.code, { reason, details });
  t.widgets.push({ type: "actions", actions: [t.act("Annulla la prenotazione", "primary", "conflict_report", { bookingId: b.id, reason, ...(details ? { details } : {}), confirm: true }, { yes: true })] });
  return { text, done: false };
}

export async function sendConflict(t: TurnCtx, bookingId: string, reason: "already_busy" | "closure" | "other", details?: string, actionId?: string): Promise<{ ok: boolean; text: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  const b = await structureBooking(t.user.structureIds, bookingId);
  if (!b) return stale;
  // «Altro» senza motivo non parte: il giocatore lo leggerà, quindi si chiede a parole (prima di consumare la conferma)
  if (otherDetailsMissing(reason, details)) {
    note(t, otherReasonContext(b.code));
    return { ok: false, text: t.c.text.askCancelReason };
  }
  const denied = requireAuth(t, `conflict:${bookingId}:${reason}`);
  if (denied) return stale;
  const r = await t.meter.domain(() =>
    domainCommands.reportConflict({ bookingId: b.id, reason, details, actor: actorOf(t), idempotencyKey: actionId ? `chat:${actionId}` : undefined }),
  );
  // duplicate: segnalazione gia inviata (idempotenza)
  if (r.status === "duplicate") {
    dropConsumed(t, `conflict:${bookingId}:${reason}`);
    return { ok: true, text: t.c.text.stale };
  }
  if (r.status === "rejected" && r.reason === "details_required") return { ok: false, text: t.c.text.askCancelReason };
  if (r.status !== "applied") return stale;
  dropConsumed(t, `conflict:${bookingId}:${reason}`);
  t.widgets.push({
    type: "timeline",
    title: t.c.title.problemReported,
    items: [{ time: hhmm(new Date()), title: "Annullata dalla struttura", subtitle: `#${b.code} · ${dayLabel(b.startAt)}` }],
  });
  await attachGestoreOp(t, {});
  note(t, `Il gestore ha annullato la prenotazione ${b.code} (motivo: ${reason}): il giocatore è stato avvisato e l'orario resta bloccato in calendario.`);
  return { ok: true, text: "Prenotazione annullata. Il giocatore riceve il motivo." };
}

/** «Invia avviso»: scrive l'avviso proposto sulla prenotazione e lo manda al giocatore (la prenotazione resta valida). */
export async function sendNote(t: TurnCtx, proposalId: string): Promise<{ ok: boolean; text: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  const p = t.conv.scope.proposals[proposalId];
  // «Pubblica avviso» / «Rimuovi avviso» (Trello #63) condividono il comando e la chiave di conferma dell'avviso sulla prenotazione
  if (p?.kind === "notice_add") return publishNotice(t, p);
  if (p?.kind === "notice_remove") return retireNotice(t, p);
  if (!p || p.kind !== "note") return stale;
  const denied = requireAuth(t, `note:${proposalId}`);
  if (denied) return stale;
  const b = await structureBooking(t.user.structureIds, p.bookingId);
  if (!b) return stale;
  const r = await t.meter.domain(() => addBookingNote({ bookingId: b.id, text: p.text, actor: actorOf(t), idempotencyKey: `note:${proposalId}` }));
  if (r.status === "duplicate") {
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `note:${proposalId}`);
    return { ok: true, text: t.c.text.noteSent };
  }
  if (r.status === "rejected" && (r.reason === "booking_not_active" || r.reason === "no_player")) {
    // la prenotazione non puo piu ricevere l'avviso: la proposta e esaurita
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `note:${proposalId}`);
    return stale;
  }
  if (r.status !== "applied") return stale;
  delete t.conv.scope.proposals[proposalId];
  dropConsumed(t, `note:${proposalId}`);
  await attachGestoreOp(t, {});
  note(t, `Il gestore ha inviato un avviso al giocatore sulla prenotazione ${b.code}: «${cleanText(p.text)}». La prenotazione resta valida.`);
  return { ok: true, text: t.c.text.noteSent };
}

/** «Pubblica avviso»: scrive l'avviso di struttura o di campo proposto; notifica chi ha una partita entro i giorni di configurazione. */
async function publishNotice(t: TurnCtx, p: Extract<ProposalState, { kind: "notice_add" }>): Promise<{ ok: boolean; text: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  if (requireAuth(t, `note:${p.id}`)) return stale;
  const spent = () => {
    delete t.conv.scope.proposals[p.id];
    dropConsumed(t, `note:${p.id}`);
  };
  // solo una struttura del gestore (il dominio ricontrolla l'accesso)
  if (!t.user.structureIds.includes(p.structureId)) {
    spent();
    return stale;
  }
  const r = await t.meter.domain(() => addStructureNotice({ structureId: p.structureId, fieldId: p.fieldId, text: p.text, startsAt: p.startsAt ? new Date(p.startsAt) : null, endsAt: p.endsAt ? new Date(p.endsAt) : null, actor: actorOf(t), idempotencyKey: `notice:${p.id}` }));
  if (r.status === "duplicate") {
    spent();
    return { ok: true, text: t.c.text.noticePublished };
  }
  if (r.status === "rejected" && r.reason === "field_not_found") {
    spent();
    return { ok: false, text: t.c.text.noticeFieldGone };
  }
  if (r.status === "rejected" && (r.reason === "invalid_interval" || r.reason === "interval_past")) {
    spent();
    return { ok: false, text: r.reason === "interval_past" ? t.c.text.noticePeriodPast : t.c.text.noticePeriodInvalid };
  }
  if (r.status !== "applied") {
    if (r.status === "rejected" && (r.reason === "forbidden" || r.reason === "not_found")) spent();
    return stale;
  }
  spent();
  await attachGestoreOp(t, {});
  note(t, `Il gestore ha pubblicato un avviso attivo${p.startsAt && p.endsAt ? ` per ${periodPhrase(new Date(p.startsAt), new Date(p.endsAt))}` : ""}${p.fieldId ? " su un campo" : " sulla struttura"}: «${cleanText(p.text)}». ${p.startsAt && p.endsAt ? "Sparisce da solo alla fine del periodo." : "Resta visibile finché non lo rimuove."}`);
  return { ok: true, text: p.startsAt && p.endsAt ? t.c.text.noticePublishedUntil(`${dayLabel(new Date(p.endsAt)).toLowerCase()} alle ${hhmm(new Date(p.endsAt))}`) : t.c.text.noticePublished };
}

/** «Rimuovi avviso»: toglie l'avviso attivo proposto (la rimozione non avvisa nessuno). */
async function retireNotice(t: TurnCtx, p: Extract<ProposalState, { kind: "notice_remove" }>): Promise<{ ok: boolean; text: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  if (requireAuth(t, `note:${p.id}`)) return stale;
  const spent = () => {
    delete t.conv.scope.proposals[p.id];
    dropConsumed(t, `note:${p.id}`);
  };
  const r = await t.meter.domain(() => removeStructureNotice({ noticeId: p.noticeId, actor: actorOf(t) }));
  if (r.status === "applied" || r.status === "duplicate") {
    spent();
    if (r.status === "applied") {
      await attachGestoreOp(t, {});
      note(t, "Il gestore ha rimosso un avviso attivo.");
    }
    return { ok: true, text: t.c.text.noticeRemoved };
  }
  if (r.status === "rejected" && (r.reason === "forbidden" || r.reason === "not_found")) spent();
  return stale;
}

/**
 * «Invia richiesta» (giocatore): manda alla struttura la richiesta di spostamento proposta da `request_move`. Solo dopo la conferma
 * esplicita (`move:<proposalId>`). La prenotazione NON cambia: resta com'e' finche' la struttura non risponde (l'esito arriva come avviso).
 */
export async function sendMoveRequest(t: TurnCtx, proposalId: string, extra: { actionId?: string; idempotencyKey?: string } = {}): Promise<{ ok: boolean; text: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "move") return stale;
  if (requireAuth(t, `move:${proposalId}`)) return stale;
  const gestore = t.user.role === "gestore";
  // la prenotazione e' del giocatore (richiesta del giocatore) o di una struttura del gestore (richiesta del gestore)
  const b = gestore ? await structureBooking(t.user.structureIds, p.bookingId) : await playerBooking(t.user.id, p.bookingId);
  if (!b) return stale;
  // fuori da `meter.domain`: l'avviso alla controparte si addebita alla prenotazione, non alla conversazione di chi chiede
  const r = await requestMove({ bookingId: b.id, startAt: new Date(p.startAt), fieldId: gestore ? p.fieldId : undefined, note: p.note, oldSlot: gestore ? p.oldSlot : undefined, onDecline: gestore ? p.onDecline : undefined, actor: actorOf(t), idempotencyKey: extra.idempotencyKey ?? `move:${proposalId}` });
  const spent = () => {
    delete t.conv.scope.proposals[proposalId];
    dropConsumed(t, `move:${proposalId}`);
  };
  if (r.status === "slot_not_free") {
    spent();
    return { ok: false, text: t.c.text.moveSlotTaken };
  }
  if (r.status === "request_pending") {
    spent();
    return { ok: false, text: t.c.text.moveAlreadyPending };
  }
  if (r.status !== "requested" && r.status !== "duplicate") {
    spent();
    return stale;
  }
  spent();
  if (!gestore) {
    const nb = await playerBooking(t.user.id, b.id);
    if (nb) t.widgets.push(bookingCard(t, nb));
  }
  if (r.status === "requested") {
    const from = new Date(p.startAt);
    const when = slotLabel(from, new Date(from.getTime() + (b.endAt.getTime() - b.startAt.getTime())));
    note(
      t,
      gestore
        ? `Il gestore ha proposto al giocatore di spostare la prenotazione ${b.code} a ${when}: la richiesta è al giocatore, la prenotazione resta com'è finché non risponde (l'esito arriva come avviso; se tace viene chiamato).${p.onDecline === "cancel" ? " Se il giocatore rifiuta la prenotazione viene annullata, come scelto nella proposta." : ""} Non dire che è spostata.`
        : `Il giocatore ha chiesto di spostare la prenotazione ${b.code} a ${when}: la richiesta è alla struttura, la prenotazione resta com'è finché non risponde (l'esito arriva come avviso). Non dire che è spostata.`,
    );
  }
  return { ok: true, text: t.c.text.moveSent };
}

/** Scadenza della conferma «Se rifiuti, la prenotazione viene annullata. Confermi?». */
export const MOVE_DECLINE_CONFIRM_TTL_MS = 10 * 60_000;

/**
 * Proposta del gestore ancora in attesa il cui rifiuto annulla la prenotazione (Trello #111), del giocatore `userId`:
 * il vecchio orario della prenotazione (lo dice la conferma) o null.
 */
export async function cancelOnDeclineOf(requestId: string, userId: string): Promise<{ bookingId: string; slot: string } | null> {
  const [r] = await db
    .select({ bookingId: schema.changeRequests.bookingId, status: schema.changeRequests.status, requestedBy: schema.changeRequests.requestedBy, onDecline: schema.changeRequests.onDecline, from: schema.changeRequests.fromStartAt, to: schema.changeRequests.fromEndAt, ownerId: schema.bookings.userId })
    .from(schema.changeRequests)
    .innerJoin(schema.bookings, eq(schema.bookings.id, schema.changeRequests.bookingId))
    .where(eq(schema.changeRequests.id, requestId))
    .limit(1);
  if (!r || r.status !== "pending" || r.requestedBy !== "gestore" || r.onDecline !== "cancel" || r.ownerId !== userId) return null;
  return { bookingId: r.bookingId, slot: slotLabel(r.from, r.to) };
}

/**
 * «Se rifiuti, la prenotazione di {vecchio} viene annullata. Confermi?»: un «no» scritto o il tocco su «No» di WhatsApp non annullano.
 * La domanda porta l'azione «Sì, annulla» (un «sì» o «sì, annulla» scritto la conferma, entro 10 minuti; un nuovo avviso la sostituisce
 * perche' azzera le scelte); qualunque altra risposta non fa nulla. Il pulsante «No, annulla» della scheda esegue invece subito.
 */
/**
 * Guardia comune (strumento, tocco, risposta scritta a una scelta): un rifiuto `p_move_answer` senza `confirmedAt` su una proposta che annulla
 * non esegue, chiede «Confermi?». Null se non serve (rifiuto di una proposta keep, accettazione, conferma gia' data).
 */
export async function moveDeclineGuard(t: TurnCtx, command: string, args: Record<string, unknown>): Promise<string | null> {
  if (command !== "p_move_answer" || args.answer !== "decline" || args.confirmedAt) return null;
  const requestId = String(args.requestId ?? "");
  const cancels = await cancelOnDeclineOf(requestId, t.user.id);
  return cancels ? proposeMoveDeclineConfirmation(t, requestId, cancels.bookingId, cancels.slot) : null;
}

export function proposeMoveDeclineConfirmation(t: TurnCtx, requestId: string, bookingId: string, slot: string): string {
  t.widgets.push({
    type: "actions",
    actions: [t.act(MOVE_DECLINE_CONFIRM_LABEL, "primary", "p_move_answer", { requestId, bookingId, answer: "decline", confirmedAt: new Date().toISOString() }, { yes: true })],
  });
  return moveDeclineConfirm(slot);
}

/**
 * La controparte risponde alla richiesta di spostamento: il gestore a quella del giocatore, il giocatore a quella del gestore. Accettare
 * richiede la conferma registrata (`moveans:<id>:accept`); rifiutare no (il dominio verifica che la richiesta sia sua e ancora in attesa).
 */
export async function answerMoveCmd(
  t: TurnCtx,
  requestId: string,
  answer: "accept" | "decline",
  reason?: string,
  extra: { actionId?: string; idempotencyKey?: string } = {},
): Promise<{ ok: boolean; text: string; status?: string }> {
  const stale = { ok: false, text: t.c.text.stale };
  if (answer === "accept" && requireAuth(t, `moveans:${requestId}:accept`)) return stale;
  const r = await t.meter.domain(() =>
    answerMoveRequest({ requestId, answer, reason, actor: actorOf(t), idempotencyKey: extra.idempotencyKey ?? (extra.actionId ? `chat:${extra.actionId}` : undefined) }),
  );
  if (r.status === "not_available") {
    dropConsumed(t, `moveans:${requestId}:accept`);
    dropMoveRequestActions(t.conv.scope, requestId);
    note(t, `${t.user.role === "gestore" ? "Il gestore" : "Il giocatore"} ha provato ad accettare lo spostamento ma l'orario non era più libero: la richiesta è chiusa e la prenotazione resta com'è.`);
    return { ok: false, text: t.c.text.availabilityChanged, status: r.status };
  }
  if (r.status === "accepted" || r.status === "declined" || r.status === "duplicate") {
    dropConsumed(t, `moveans:${requestId}:accept`);
    dropConsumed(t, `movedecline:${requestId}`);
    dropMoveRequestActions(t.conv.scope, requestId);
    // il rifiuto ha annullato la prenotazione (proposta del gestore con `cancel`): l'esito dice il vecchio orario (Trello #111)
    const cancelledSlot = async () => {
      const [cr] = await db.select({ from: schema.changeRequests.fromStartAt, to: schema.changeRequests.fromEndAt }).from(schema.changeRequests).where(eq(schema.changeRequests.id, requestId)).limit(1);
      return cr ? slotLabel(cr.from, cr.to) : "";
    };
    if (r.status === "duplicate") return { ok: true, text: answer === "accept" ? t.c.text.moveAccepted : r.cancelled ? moveDeclinedCancelled(await cancelledSlot()) : t.c.text.moveDeclined, status: r.status };
    if (r.cancelled) {
      note(t, "Il giocatore ha rifiutato lo spostamento: la prenotazione è annullata, come scelto dalla struttura nella proposta, e la struttura è stata avvisata.");
      return { ok: true, text: moveDeclinedCancelled(await cancelledSlot()), status: r.status };
    }
    if (t.user.role === "gestore") await attachGestoreOp(t, {});
    const who = t.user.role === "gestore" ? "Il gestore" : "Il giocatore";
    const other = t.user.role === "gestore" ? "il giocatore" : "la struttura";
    note(t, r.status === "accepted" ? `${who} ha accettato lo spostamento: la prenotazione è spostata e ${other} è stato avvisato.` : `${who} ha rifiutato lo spostamento: la prenotazione resta com'è e ${other} è stato avvisato.`);
    return { ok: true, text: r.status === "accepted" ? t.c.text.moveAccepted : t.c.text.moveDeclined, status: r.status };
  }
  // scaduta, già chiusa, non sua: l'azione non vale più
  dropMoveRequestActions(t.conv.scope, requestId);
  return { ...stale, status: r.status };
}

/* ───────────────────────── Dispatcher dei comandi ───────────────────────── */

export interface Executed {
  text: string;
  /** Comando terminale riuscito (o gia fatto): l'azione e le sorelle non vanno piu riproposte. Un rifiuto la lascia falsa. */
  done?: boolean;
}

/**
 * Esegue un comando salvato (mai argomenti del client). `input` e ammesso solo per UC15 (intervallo e motivo).
 */
export async function executeCommand(
  t: TurnCtx,
  command: ChatCommand,
  args: Record<string, unknown>,
  /** `idempotencyKey`: chiave stabile del tocco su un bottone di template (`wa:btn:<messageId>`), al posto di `chat:<actionId>`. */
  extra: { actionId?: string; input?: ChatActionInput; idempotencyKey?: string } = {},
): Promise<Executed> {
  const s = (k: string) => String(args[k] ?? "");
  const role = t.user.role;
  const playerOnly: ChatCommand[] = [
    "authorize_search",
    "alternatives_set",
    "set_search_mode",
    "save_search_default",
    "edit_search",
    "review_search",
    "show_options",
    "option_accept",
    "option_decline",
    "search_stop",
    "search_keep",
    "alt_request",
    "alt_accept",
    "alt_keep",
    "alt_decline",
    "p_booking_cancel",
    "p_booking_keep",
    "p_move_send",
    "p_move_answer",
    "retry_search",
    "retry_skip",
  ];
  // il «No» di una proposta (avviso, spostamento) vale per entrambi i ruoli
  const bothRoles: ChatCommand[] = ["proposal_cancel"];
  if (!bothRoles.includes(command)) {
    if (playerOnly.includes(command) && role !== "player") return { text: t.c.text.stale };
    if (!playerOnly.includes(command) && role !== "gestore") return { text: t.c.text.stale };
  }

  switch (command) {
    case "authorize_search": {
      // la casella «Prenotazione automatica» del widget decide la modalita di questa ricerca
      const recap = t.conv.scope.recap;
      if (recap && recap.id === s("recapId") && typeof extra.input?.automatic === "boolean") recap.mode = extra.input.automatic ? "auto" : "manual";
      // the list edited on screen (PWA): only what the confirm offered, once each, in the order sent
      const sent = extra.input?.structureIds;
      let chosen: string[] | undefined;
      if (recap && recap.id === s("recapId") && sent !== undefined) {
        const allowed = new Set(recap.offered ?? recap.structureIds ?? []);
        if (recap.offered || recap.structureIds) {
          const ids = [...new Set(sent)].filter((id) => allowed.has(id));
          if (ids.length === 0) return { text: t.c.text.noStructures };
          const before = recap.structureIds ?? [];
          const changed = ids.length !== before.length || ids.some((id, i) => id !== before[i]);
          // only a list the player edited (or named) becomes the draft's; an untouched profile list stays the profile's
          if (changed || t.conv.scope.draft?.structures) chosen = ids;
          recap.structureIds = ids;
        }
      }
      const r = await startSearch(t, s("recapId"), extra.actionId);
      // the draft survives only a search closed at once («Nessuna disponibilità»): the retry keeps the chosen list
      const d = t.conv.scope.draft;
      if (chosen && d && r.code === "no_availability") {
        const names = new Map((await loadCatalog()).map((f) => [f.structureId, f.structureName]));
        d.structures = chosen.map((id) => ({ id, name: names.get(id) ?? "" })).filter((x) => x.name);
        d.alternatives = "done";
      }
      return { text: r.text, done: r.ok };
    }
    case "alternatives_set": {
      const d = t.conv.scope.draft;
      if (!d || d.alternatives !== "asked" || !d.offered || !d.askId || s("askId") !== d.askId) return { text: t.c.text.stale };
      const offered = new Set(d.offered);
      // the one the widget locked: the first of the player's structures that was offered
      const first = d.structures?.find((x) => offered.has(x.id));
      if (!first) return { text: t.c.text.stale };
      const names = new Map((await loadCatalog()).map((f) => [f.structureId, f.structureName]));
      const sent = extra.input?.structureIds ?? d.offered;
      // only what was offered, once each; the structure the player named is always there and first
      const ids = [first.id, ...new Set(sent.filter((id) => offered.has(id) && id !== first.id))];
      const structures = ids.map((id) => ({ id, name: names.get(id) ?? "" })).filter((x) => x.name);
      const sd = await draftToSearch(t, d);
      if ("missing" in sd) return { text: t.c.text.stale };
      d.structures = structures;
      d.alternatives = "done";
      const shown = await proposeSearch(t, sd.draft);
      return { text: "", done: shown.status === "confirm_shown" };
    }
    // sostituiti dalla casella «Prenotazione automatica» del widget: restano nell'elenco per i messaggi già salvati
    case "set_search_mode":
    case "save_search_default":
    case "edit_search":
      return { text: t.c.text.stale };
    case "review_search": {
      const d = t.conv.scope.draft;
      const sd = d ? await draftToSearch(t, d) : null;
      if (!sd || "missing" in sd) return { text: "Dimmi quando vuoi giocare." };
      const shown = await proposeSearch(t, sd.draft);
      return { text: "", done: shown.status === "confirm_shown" };
    }
    case "show_options": {
      const a = await getActiveSearch(t.user.id);
      if (!a) return { text: t.c.text.stale };
      t.widgets.push(...searchWidgets(t, a));
      return { text: t.c.label.chooseAlternative };
    }
    case "option_accept":
      return optionAnswer(t, "accept", s("searchId"), s("optionId"), extra.actionId, extra.idempotencyKey).then((r) => ({ text: r.text, done: r.ok }));
    case "option_decline":
      return optionAnswer(t, "decline", s("searchId"), s("optionId"), extra.actionId).then((r) => ({ text: r.text, done: r.ok }));
    case "search_stop":
      return stopSearch(t, s("searchId")).then((r) => ({ text: r.text, done: r.ok }));
    case "search_keep":
      return { text: "Va bene, tengo la ricerca attuale.", done: true };
    case "alt_request": {
      const r = await requestAlternatives(t, s("bookingId"));
      // alternatives proposed (or none to propose): the conflict card's buttons are spent
      return { text: r.text, done: r.status === "ok" || r.status === "none" };
    }
    case "alt_accept":
      return acceptAlt(t, s("bookingId"), s("fieldId")).then((r) => ({ text: r.text, done: r.ok }));
    case "alt_decline":
      return declineAlt(t, s("bookingId")).then((r) => ({ text: r.text, done: r.ok }));
    case "p_booking_cancel":
      return cancelOwnBooking(t, s("bookingId"), extra).then((r) => ({ text: r.text, done: r.ok }));
    case "retry_search":
      return retrySearch(t, s("bookingId")).then((r) => ({ text: r.text, done: r.ok }));
    case "retry_skip":
      closeBookingConflict(t, s("bookingId"));
      return { text: t.c.text.retrySkipped, done: true };
    case "p_booking_keep":
      // `done` toglie le due azioni della scheda; un eventuale avviso di conflitto della stessa prenotazione resta vivo
      return { text: t.c.text.bookingKept, done: true };
    case "alt_keep":
      // il pulsante «Mantieni…» non esiste più: un vecchio tocco non ha effetto
      return { text: t.c.text.stale, done: true };
    case "check_answer": {
      const answer = s("answer") === "yes" ? "yes" : "no";
      if (answer === "no" && args.immediate === true) {
        // «no» scritto: si registra subito (come il tocco su «No, occupato»), l'intervallo si dà dopo se si vuole
        const r = await answerCheckCmd(t, { checkId: s("checkId"), answer: "no", noInterval: true, requirePreview: true, idempotencyKey: extra.actionId ? `chat:${extra.actionId}` : undefined });
        return { text: r.text, done: r.done ?? r.ok };
      }
      if (answer === "no") {
        const checks = await pendingChecks(t.user.structureIds);
        const c = checks.find((x) => x.id === s("checkId"));
        if (!c) return { text: t.c.text.stale };
        // portal: a «sì» given since this button was saved is not retracted by it
        if (t.channel === "pwa" && c.yesAt) return { text: t.c.text.stale };
        t.widgets.push(intervalPicker(t, c));
        return { text: "Capito, aggiorniamo." };
      }
      const r = await answerCheckCmd(t, { checkId: s("checkId"), answer, idempotencyKey: extra.actionId ? `chat:${extra.actionId}` : undefined });
      return { text: r.text, done: r.done ?? r.ok };
    }
    case "check_field": {
      const r = await answerCheckCmd(t, {
        checkId: s("checkId"),
        answer: "yes",
        fieldId: s("fieldId"),
        idempotencyKey: extra.actionId ? `chat:${extra.actionId}` : undefined,
      });
      // the check is settled: its «sì / no» buttons must not answer it again
      if (r.ok && r.done !== false) {
        for (const [id, a] of Object.entries(t.conv.scope.pending)) if (a.command === "check_answer" && a.args.checkId === s("checkId")) delete t.conv.scope.pending[id];
      }
      return { text: r.text, done: r.done ?? r.ok };
    }
    case "check_busy_confirm": {
      const checks = await pendingChecks(t.user.structureIds);
      const c = checks.find((x) => x.id === s("checkId"));
      if (!c) return { text: t.c.text.stale };
      const inp = extra.input ?? {};
      const r = await answerCheckCmd(t, {
        checkId: c.id,
        answer: "no",
        busyFrom: inp.from ? new Date(inp.from) : c.startAt,
        busyTo: inp.to ? new Date(inp.to) : c.endAt,
        reason: inp.reason ?? "external",
        // la nota del selettore (solo «Chiusura» e «Altro») e' il motivo che chi cerca legge
        ...(inp.note ? { note: inp.note } : {}),
        // portal only; pickers saved before this flag existed (and WhatsApp/Telegram) keep or get the right rule
        ...(t.channel === "pwa" && args.retract !== true ? { ifUnanswered: true } : {}),
        requirePreview: true,
        idempotencyKey: extra.actionId ? `chat:${extra.actionId}` : undefined,
      });
      return { text: r.text, done: r.ok };
    }
    case "external_confirm":
      return confirmExternal(t, s("proposalId")).then((r) => ({ text: r.reproposed ? "" : r.text, done: r.ok }));
    case "check_no_confirm":
      return confirmCheckNo(t, s("proposalId")).then((r) => ({ text: r.reproposed ? "" : r.text, done: r.ok }));
    case "external_change_duration":
      return { text: "Fino a che ora? Scrivimi l’orario di fine." };
    case "external_release":
      return releaseExternal(t, s("eventId"), { open: args.open === true, ...(args.series === "from" ? { series: "from" as const } : {}) }).then((r) => ({ text: r.text, done: r.ok }));
    case "closure_reopen":
      return reopenStructure(t, { structureId: s("structureId"), from: s("from"), to: s("to"), open: args.open === true, ...(args.series === "from" ? { series: "from" as const, seriesId: s("seriesId") } : {}) }).then((r) => ({ text: r.text, done: r.ok }));
    case "external_other":
      return { text: "Dimmi quale evento vuoi liberare." };
    case "closure_confirm":
      // la nuova proposta porta da se la frase «le prenotazioni sono cambiate» (widget prima della scheda): il testo non la ripete
      return confirmClosure(t, s("proposalId"), { note: extra.input?.note }).then((r) => ({ text: r.reproposed ? "" : r.text, done: r.ok }));
    case "delegation_confirm": {
      const p = t.conv.scope.proposals[s("proposalId")];
      // il pulsante di una proposta vecchia non apre nulla: la scheda nuova chiede di nuovo
      if (p?.kind === "delegation") {
        const before = t.widgets.length;
        const r = await reproposeOldDelegation(t, p.id);
        // se la scheda nuova non nasce (dati mancanti, errore, orario fuori griglia) e nulla e' stato mostrato, si dice che non e' piu' disponibile
        if (r.status !== "confirmation_requested" && t.widgets.length === before) return { text: t.c.text.stale, done: true };
        return { text: "", done: true };
      }
      return confirmOpen(t, s("proposalId")).then((r) => ({ text: r.reproposed ? "" : r.text, done: r.ok }));
    }
    case "proposal_cancel":
    case "delegation_cancel":
      delete t.conv.scope.proposals[s("proposalId")];
      return { text: "Va bene, non cambio nulla.", done: true };
    case "delegation_revoke_confirm":
      // la revoca non esiste piu' (#103): nulla e' scritto
      delete t.conv.scope.proposals[s("proposalId")];
      return { text: t.c.text.revokeGone, done: true };
    case "g_note_send":
      return sendNote(t, s("proposalId")).then((r) => ({ text: r.text, done: r.ok }));
    case "p_move_send":
      return sendMoveRequest(t, s("proposalId"), extra).then((r) => ({ text: r.text, done: r.ok }));
    case "g_move_send":
      return sendMoveRequest(t, s("proposalId"), extra).then((r) => ({ text: r.text, done: r.ok }));
    case "p_move_answer":
    case "g_move_answer":
      // conferma del rifiuto che annulla: dopo 10 minuti non vale piu' (Trello #111)
      if (typeof args.confirmedAt === "string" && t.now.getTime() - Date.parse(args.confirmedAt) > MOVE_DECLINE_CONFIRM_TTL_MS) {
        return { text: MOVE_DECLINE_CONFIRM_EXPIRED, done: true };
      }
      return answerMoveCmd(t, s("requestId"), s("answer") === "accept" ? "accept" : "decline", undefined, extra).then((r) => ({ text: r.text, done: r.ok }));
    case "conflict_report": {
      const reason = (["already_busy", "closure", "other"] as const).find((x) => x === s("reason")) ?? "other";
      const details = typeof args.details === "string" ? args.details : undefined;
      // un tocco sui pulsanti dei motivi non annulla (irreversibile): mostra la conferma; annulla solo il pulsante di conferma
      if (args.confirm !== true && !otherDetailsMissing(reason, details)) return proposeConflictConfirmation(t, s("bookingId"), reason, details);
      const r = await sendConflict(t, s("bookingId"), reason, details, extra.actionId);
      return { text: r.text, done: r.ok };
    }
  }
}

export type { ProposalState };
