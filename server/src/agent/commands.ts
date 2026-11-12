/**
 * Esecutori deterministici dei comandi (pulsanti dei widget, numeri e «sì» nei canali testuali) e funzioni
 * condivise con gli strumenti gated del modello. Ogni mutazione richiede una conferma esplicita registrata in
 * `t.authorized`: e l'unico punto in cui si decide se l'utente ha autorizzato (mai il modello).
 */
import type { ChatActionInput, ChatCommand, ChatWidget } from "@cecampo/shared";
import {
  acceptAlternative,
  acceptOption,
  cancelSearch,
  createDelegation,
  createSearch,
  declineOption,
  domainCommands,
  getActiveSearch,
  previewSearch,
  proposeAlternatives,
  removeExternalEvent,
  recordExternalEvent,
  revokeDelegation,
  type Actor,
  type SearchDraft,
} from "../domain";
import { buildList, loadCatalog } from "../domain/catalog";
import { dayLabel, euro, hhmm, slotLabel } from "./format";
import { draftToSearch } from "./draft";
import { gestoreFields, pendingChecks, playerBooking, structureBooking } from "./queries";
import { buildDelegationSpec } from "./tools/delegation-spec";
import { newId, type ProposalState, type RecapState } from "./state";
import { operationOfCheck, type TurnCtx } from "./turn";
import { bookingCard, completeAccessWidgets, recapWidget, searchWidgets } from "./widgets";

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
    case "delegation_confirm":
      return `delegation:${s("proposalId")}`;
    case "delegation_revoke_confirm":
      return `revoke:${s("proposalId")}`;
    case "conflict_report":
      return `conflict:${s("bookingId")}:${s("reason")}`;
    default:
      return null;
  }
}

export function requireAuth(t: TurnCtx, key: string): string | null {
  return t.authorized.has(key) ? null : "authorization_required";
}

const note = (t: TurnCtx, s: string) => t.notes.push(s);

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
    saveAsDefault: false,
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

/** Riepilogo UC03 dalla bozza: usato da preview_search e da «Rivedi nuova richiesta». */
export async function showRecap(
  t: TurnCtx,
  draft: SearchDraft,
  mode?: "auto" | "manual",
): Promise<{ status: string; [k: string]: unknown }> {
  const active = await getActiveSearch(t.user.id);
  if (active) {
    await proposeStop(t, active.id, active.startAt);
    return { status: "active_search_exists", searchId: active.id, activeSearchStart: active.startAt.toISOString() };
  }
  const p = await previewSearch(t.user.id, draft, mode ? { mode } : undefined);
  if ("error" in p) return { status: "error", error: p.error };
  if (!p.verification.ok) {
    t.widgets.push(...completeAccessWidgets(t, p.verification.missing));
    return { status: "verification_required", missing: p.verification.missing };
  }
  if (p.list.length === 0) {
    t.widgets.push({ type: "result_card", state: "unavailable", title: t.c.title.noFields });
    const requested = p.criteria.footballType;
    if (requested == null) return { status: "no_eligible_fields", reason: "filters" };
    const others = buildList(await loadCatalog(), p.orderedFieldIds, p.excludedFieldIds, { ...p.criteria, footballType: null });
    const availableFootballTypes = [...new Set(others.map((f) => f.footballType))].sort((a, b) => a - b);
    if (availableFootballTypes.length === 0) return { status: "no_eligible_fields", reason: "filters" };
    return { status: "no_eligible_fields", reason: "format", requestedFootballType: requested, availableFootballTypes };
  }
  const recap = newRecap({
    startAt: p.startAt,
    footballType: p.criteria.footballType ?? null,
    environment: p.criteria.environment ?? null,
    maxPriceCents: p.criteria.maxPriceCents ?? null,
    radiusKm: p.criteria.radiusKm,
    mode: p.mode,
  });
  t.conv.scope.recap = recap;
  t.widgets.push(recapWidget(t, p, recap));
  return { status: "recap_shown", mode: p.mode, fields: p.list.length, startAt: p.startAt.toISOString(), recapEditable: p.recapEditable };
}

export async function startSearch(t: TurnCtx, recapId: string, actionId?: string): Promise<{ ok: boolean; text: string; code?: string }> {
  const recap = t.conv.scope.recap;
  if (!recap || recap.id !== recapId) return { ok: false, text: t.c.text.stale, code: "no_recap" };
  const denied = requireAuth(t, `search:${recapId}`);
  if (denied) return { ok: false, text: t.c.text.stale, code: denied };
  void actionId;
  const r = await createSearch(t.user.id, draftOf(recap), { mode: recap.mode }, { saveAsDefault: recap.saveAsDefault, channel: t.channel });
  if (!r.ok) {
    if (r.error === "active_search_exists") {
      const a = await getActiveSearch(t.user.id);
      if (a) return { ok: false, code: r.error, text: await proposeStop(t, a.id, a.startAt) };
    }
    if (r.error === "verification_required") {
      t.widgets.push(...completeAccessWidgets(t, r.missing));
      return { ok: false, code: r.error, text: t.c.text.completeAccessBody };
    }
    if (r.error === "no_eligible_fields") {
      t.widgets.push({ type: "result_card", state: "unavailable", title: t.c.title.noFields });
      return { ok: false, code: r.error, text: t.c.title.noFields };
    }
    return { ok: false, code: r.error, text: t.c.text.stale };
  }
  t.conv.scope.recap = undefined;
  t.conv.scope.draft = undefined;
  t.searchStarted = r.search.id;
  await t.meter.attachToSearch(r.search.id);
  t.widgets.push(...searchWidgets(t, r.search));
  note(t, "L'utente ha autorizzato il riepilogo e la ricerca è partita (i risultati arrivano progressivamente).");
  return { ok: true, text: t.c.title.verifying };
}

export async function stopSearch(t: TurnCtx, searchId: string): Promise<string> {
  const denied = requireAuth(t, `stop:${searchId}`);
  if (denied) return t.c.text.stale;
  const a = await getActiveSearch(t.user.id);
  const r = await cancelSearch(t.user.id, searchId);
  if (r.status === "forbidden" || r.status === "not_found") return t.c.text.stale;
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
  return lines.join(" ");
}

export async function optionAnswer(t: TurnCtx, kind: "accept" | "decline", searchId: string, optionId: string, actionId?: string): Promise<string> {
  if (kind === "accept") {
    if (requireAuth(t, `option:${optionId}`)) return t.c.text.stale;
    const r = await acceptOption(searchId, optionId, { userId: t.user.id, idempotencyKey: actionId ? `chat:${actionId}` : undefined });
    if (r.status === "booked") {
      const b = await playerBooking(t.user.id, r.bookingId);
      if (b) t.widgets.push(bookingCard(t, b));
      note(t, `L'utente ha accettato un campo: prenotazione ${r.code}.`);
      return t.c.text.meetOnField;
    }
    if (r.status === "duplicate") return t.c.text.stale;
    const a = await getActiveSearch(t.user.id);
    if (a) t.widgets.push(...searchWidgets(t, a));
    return r.status === "not_available" ? t.c.text.availabilityChanged : t.c.text.stale;
  }
  const r = await declineOption(searchId, optionId, { userId: t.user.id });
  note(t, "L'utente ha rifiutato una proposta, la ricerca continua.");
  return r.status === "declined" ? t.c.text.continueSearching : t.c.text.stale;
}

export async function requestAlternatives(t: TurnCtx, bookingRef: string): Promise<{ status: string; text: string }> {
  const b = await playerBooking(t.user.id, bookingRef);
  if (!b) return { status: "not_found", text: t.c.text.stale };
  const r = await proposeAlternatives(b.id, { userId: t.user.id });
  if (r.status !== "ok") return { status: r.status, text: t.c.text.stale };
  if (r.options.length === 0) {
    t.widgets.push({ type: "result_card", state: "unavailable", title: t.c.title.noFields });
    return { status: "none", text: t.c.title.noFields };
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
      actions:
        o.availability === "available"
          ? [
              t.act(t.c.label.authorizeAlternative, "primary", "alt_accept", { bookingId: b.id, fieldId: o.fieldId }, { yes: r.options.length === 1 }),
              t.act(t.c.label.keepAndContact, "ghost", "alt_keep", { bookingId: b.id }, { no: r.options.length === 1 }),
            ]
          : [t.act(t.c.label.keepAndContact, "ghost", "alt_keep", { bookingId: b.id })],
    });
  }
  return { status: "ok", text: t.c.title.evaluateAlternative };
}

export async function acceptAlt(t: TurnCtx, bookingId: string, fieldId: string): Promise<string> {
  const denied = requireAuth(t, `alt:${bookingId}:${fieldId}`);
  if (denied) return t.c.text.stale;
  const r = await acceptAlternative({ bookingId, fieldId, userId: t.user.id, authorized: true });
  if (r.status !== "replaced") return r.status === "not_available" ? t.c.text.availabilityChanged : t.c.text.stale;
  const nb = await playerBooking(t.user.id, r.newBookingId);
  if (nb) t.widgets.push(bookingCard(t, nb));
  note(t, `L'utente ha autorizzato l'alternativa: nuova prenotazione ${r.code}.`);
  return t.c.text.meetOnField;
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

export function intervalPicker(t: TurnCtx, check: { id: string; fieldName: string; startAt: Date; endAt: Date }): ChatWidget {
  return {
    type: "interval_picker",
    title: t.c.title.occupiedInterval,
    subtitle: `${check.fieldName} · ${slotLabel(check.startAt, check.endAt)}`,
    checkId: check.id,
    from: check.startAt.toISOString(),
    to: check.endAt.toISOString(),
    reasons: [
      { value: "external", label: t.c.label.reasonExternal, selected: true },
      { value: "maintenance", label: t.c.label.reasonMaintenance, selected: false },
      { value: "closure", label: t.c.label.reasonClosure, selected: false },
    ],
    actions: [t.act(t.c.label.registerUnavailable, "primary", "check_busy_confirm", { checkId: check.id })],
  };
}

const REASON_MAP = { external: "external", maintenance: "maintenance", closure: "closure" } as const;

export async function answerCheckCmd(
  t: TurnCtx,
  p: { checkId: string; answer: "yes" | "no"; busyFrom?: Date; busyTo?: Date; reason?: keyof typeof REASON_MAP; idempotencyKey?: string },
): Promise<{ status: string; text: string }> {
  const res = await t.meter.domain(() =>
    domainCommands.answerCheck({
      checkId: p.checkId,
      answer: p.answer,
      busyFrom: p.busyFrom,
      busyTo: p.busyTo,
      reason: p.reason ? REASON_MAP[p.reason] : undefined,
      actor: actorOf(t),
      idempotencyKey: p.idempotencyKey,
    }),
  );
  if (res.status === "applied" || res.status === "duplicate") {
    await attachGestoreOp(t, { checkId: p.checkId });
    if (p.answer === "yes") {
      t.widgets.push({ type: "info", text: t.c.text.canStillReceive });
      note(t, "Il gestore ha risposto Sì a una verifica.");
      return { status: res.status, text: t.c.title.availabilityRegistered };
    }
    t.widgets.push({ type: "result_card", state: "external", title: t.c.title.calendarUpdated, subtitle: t.c.text.noNeedReinsert });
    note(t, "Il gestore ha risposto No a una verifica e ha registrato l'intervallo occupato.");
    return { status: res.status, text: t.c.title.calendarUpdated };
  }
  return { status: res.status, text: res.status === "stale" ? t.c.text.stale : t.c.text.stale };
}

export async function confirmExternal(t: TurnCtx, proposalId: string): Promise<string> {
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "external") return t.c.text.stale;
  const denied = requireAuth(t, `external:${proposalId}`);
  if (denied) return t.c.text.stale;
  const r = await t.meter.domain(() =>
    recordExternalEvent({
      structureId: p.structureId,
      fieldId: p.fieldId,
      from: new Date(p.from),
      to: new Date(p.to),
      note: p.note,
      actor: actorOf(t),
      idempotencyKey: `chat:ext:${proposalId}`,
    }),
  );
  if (r.status !== "applied") return r.status === "duplicate" ? t.c.text.stale : `${t.c.text.stale} (${r.reason ?? r.status})`;
  delete t.conv.scope.proposals[proposalId];
  await attachGestoreOp(t, { child: "external_event" });
  const f = (await gestoreFields(t.user.structureIds)).find((x) => x.id === p.fieldId);
  t.widgets.push({
    type: "result_card",
    state: "external",
    title: t.c.title.registeredShared,
    subtitle: `${f?.name ?? ""} · ${slotLabel(new Date(p.from), new Date(p.to))}`.trim(),
    refs: { eventId: r.eventId, fieldId: p.fieldId },
    ...(r.conflictBookingIds?.length ? { details: ["Conflitto con una prenotazione esistente: ho avvisato il giocatore."] } : {}),
    actions: [t.navAction(t.c.label.viewEvent, `calendar:${p.fieldId}:${p.from}`)],
  });
  note(t, `Il gestore ha confermato un'occupazione esterna (${f?.name ?? "campo"}).`);
  return t.c.title.registeredShared;
}

export async function releaseExternal(t: TurnCtx, eventId: string): Promise<string> {
  const r = await t.meter.domain(() => removeExternalEvent(eventId, actorOf(t)));
  if (r.status !== "applied") return t.c.text.stale;
  await attachGestoreOp(t, { child: "external_event" });
  t.widgets.push({ type: "result_card", state: "available", title: t.c.title.fieldFreeAgain, subtitle: t.c.text.calendarAlreadyUpdated });
  note(t, "Il gestore ha liberato un'occupazione esterna.");
  return t.c.title.fieldFreeAgain;
}

export async function confirmDelegation(t: TurnCtx, proposalId: string): Promise<string> {
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "delegation") return t.c.text.stale;
  const denied = requireAuth(t, `delegation:${proposalId}`);
  if (denied) return t.c.text.stale;
  const spec = buildDelegationSpec(p.spec as Record<string, unknown>);
  if ("error" in spec) return t.c.text.stale;
  const r = await t.meter.domain(() => createDelegation(p.structureId, spec.spec, actorOf(t), { idempotencyKey: `chat:del:${proposalId}` }));
  if (r.status !== "applied") return r.status === "rejected" ? `${t.c.text.stale} (${r.reason})` : t.c.text.stale;
  delete t.conv.scope.proposals[proposalId];
  await attachGestoreOp(t, { child: "delegation" });
  t.widgets.push({
    type: "result_card",
    state: "available",
    title: "Delega attiva",
    subtitle: `${r.preview.included} slot affidati a ${t.brand.agentName}`,
    details: [`${t.brand.agentName} potrà prenotarli senza chiederti conferma.`],
  });
  note(t, `Il gestore ha confermato una delega (${r.preview.included} slot).`);
  return "Delega attiva";
}

export async function confirmRevoke(t: TurnCtx, proposalId: string): Promise<string> {
  const p = t.conv.scope.proposals[proposalId];
  if (!p || p.kind !== "revoke") return t.c.text.stale;
  const denied = requireAuth(t, `revoke:${proposalId}`);
  if (denied) return t.c.text.stale;
  const r = await t.meter.domain(() => revokeDelegation(p.delegationId, actorOf(t)));
  if (r.status !== "applied") return t.c.text.stale;
  delete t.conv.scope.proposals[proposalId];
  await attachGestoreOp(t, { child: "delegation" });
  t.widgets.push({
    type: "result_card",
    state: "available",
    title: "Controllo ripreso",
    subtitle: `${r.revoked ?? 0} slot liberi tornano a te`,
    ...(r.keptBooked ? { details: [`${r.keptBooked} già prenotati restano invariati.`] } : {}),
  });
  note(t, "Il gestore ha revocato una delega.");
  return "Controllo ripreso";
}

export async function sendConflict(t: TurnCtx, bookingId: string, reason: "already_busy" | "closure" | "other", details?: string, actionId?: string): Promise<string> {
  const denied = requireAuth(t, `conflict:${bookingId}:${reason}`);
  if (denied) return t.c.text.stale;
  const b = await structureBooking(t.user.structureIds, bookingId);
  if (!b) return t.c.text.stale;
  const r = await t.meter.domain(() =>
    domainCommands.reportConflict({ bookingId: b.id, reason, details, actor: actorOf(t), idempotencyKey: actionId ? `chat:${actionId}` : undefined }),
  );
  if (r.status !== "applied") return t.c.text.stale;
  t.widgets.push({
    type: "timeline",
    title: t.c.title.problemReported,
    items: [{ time: hhmm(new Date()), title: "Segnalazione registrata", subtitle: `#${b.code} · ${dayLabel(b.startAt)}` }],
  });
  await attachGestoreOp(t, {});
  note(t, `Il gestore ha segnalato una variazione sulla prenotazione ${b.code}.`);
  return "Segnalazione inviata.";
}

/* ───────────────────────── Dispatcher dei comandi ───────────────────────── */

export interface Executed {
  text: string;
}

/**
 * Esegue un comando salvato (mai argomenti del client). `input` e ammesso solo per UC15 (intervallo e motivo).
 */
export async function executeCommand(
  t: TurnCtx,
  command: ChatCommand,
  args: Record<string, unknown>,
  extra: { actionId?: string; input?: ChatActionInput } = {},
): Promise<Executed> {
  const s = (k: string) => String(args[k] ?? "");
  const role = t.user.role;
  const playerOnly: ChatCommand[] = [
    "authorize_search",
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
  ];
  if (playerOnly.includes(command) && role !== "player") return { text: t.c.text.stale };
  if (!playerOnly.includes(command) && role !== "gestore") return { text: t.c.text.stale };

  switch (command) {
    case "authorize_search": {
      const r = await startSearch(t, s("recapId"), extra.actionId);
      return { text: r.text };
    }
    case "set_search_mode": {
      const recap = t.conv.scope.recap;
      if (!recap || recap.id !== s("recapId")) return { text: t.c.text.stale };
      const mode = s("mode") === "auto" ? "auto" : "manual";
      const res = await showRecap(t, draftOf(recap), mode);
      if (res.status === "recap_shown" && t.conv.scope.recap) t.conv.scope.recap.saveAsDefault = false;
      return { text: "" };
    }
    case "save_search_default": {
      const recap = t.conv.scope.recap;
      if (!recap || recap.id !== s("recapId")) return { text: t.c.text.stale };
      recap.saveAsDefault = true;
      return { text: "Ok: quando avvii la ricerca salvo queste preferenze come predefinite." };
    }
    case "edit_search":
      return { text: "Dimmi cosa vuoi cambiare e aggiorno il riepilogo." };
    case "review_search": {
      const d = t.conv.scope.draft;
      const sd = d ? await draftToSearch(t, d) : null;
      if (!sd || "missing" in sd) return { text: "Dimmi quando vuoi giocare." };
      await showRecap(t, sd.draft);
      return { text: "" };
    }
    case "show_options": {
      const a = await getActiveSearch(t.user.id);
      if (!a) return { text: t.c.text.stale };
      t.widgets.push(...searchWidgets(t, a));
      return { text: t.c.label.chooseAlternative };
    }
    case "option_accept":
      return { text: await optionAnswer(t, "accept", s("searchId"), s("optionId"), extra.actionId) };
    case "option_decline":
      return { text: await optionAnswer(t, "decline", s("searchId"), s("optionId"), extra.actionId) };
    case "search_stop":
      return { text: await stopSearch(t, s("searchId")) };
    case "search_keep":
      return { text: "Va bene, tengo la ricerca attuale." };
    case "alt_request": {
      const r = await requestAlternatives(t, s("bookingId"));
      return { text: r.text };
    }
    case "alt_accept":
      return { text: await acceptAlt(t, s("bookingId"), s("fieldId")) };
    case "alt_keep":
      note(t, "Il giocatore ha tenuto la prenotazione e chiede assistenza.");
      return { text: t.c.text.supportNote };
    case "check_answer": {
      const answer = s("answer") === "yes" ? "yes" : "no";
      if (answer === "no") {
        const checks = await pendingChecks(t.user.structureIds);
        const c = checks.find((x) => x.id === s("checkId"));
        if (!c) return { text: t.c.text.stale };
        t.widgets.push(intervalPicker(t, c));
        return { text: "Capito, aggiorniamo." };
      }
      const r = await answerCheckCmd(t, { checkId: s("checkId"), answer, idempotencyKey: extra.actionId ? `chat:${extra.actionId}` : undefined });
      return { text: r.text };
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
        idempotencyKey: extra.actionId ? `chat:${extra.actionId}` : undefined,
      });
      return { text: r.text };
    }
    case "external_confirm":
      return { text: await confirmExternal(t, s("proposalId")) };
    case "external_change_duration":
      return { text: "Fino a che ora? Scrivimi l’orario di fine." };
    case "external_release":
      return { text: await releaseExternal(t, s("eventId")) };
    case "external_other":
      return { text: "Dimmi quale evento vuoi liberare." };
    case "delegation_confirm":
      return { text: await confirmDelegation(t, s("proposalId")) };
    case "delegation_cancel":
      delete t.conv.scope.proposals[s("proposalId")];
      return { text: "Va bene, non cambio nulla." };
    case "delegation_revoke_confirm":
      return { text: await confirmRevoke(t, s("proposalId")) };
    case "conflict_report": {
      const reason = (["already_busy", "closure", "other"] as const).find((x) => x === s("reason")) ?? "other";
      return { text: await sendConflict(t, s("bookingId"), reason, typeof args.details === "string" ? args.details : undefined, extra.actionId) };
    }
  }
}

export type { ProposalState };
