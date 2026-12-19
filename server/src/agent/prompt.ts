/** Istruzioni di sistema del turno: ruolo, data/ora, contesto utente e conferme appena date. */
import { firstNameOf } from "@cecampo/shared";
import { getActiveSearch, getRecentNoAvailability, getSearch, verificationMissing } from "../domain";
import { domainConfig } from "../domain/config";
import { listProfiles } from "../domain/profiles";
import { formatForChat, recentActions, VOICE_SIDE_CHANNELS } from "../channels/recent-actions";
import { copy, systemPrompt } from "./copy";
import { publicDraft } from "./draft";
import { calendarHint, euro, nowLabel, slotLabel } from "./format";
import {
  bookingBriefById,
  gestoreBookingsContext,
  gestoreFields,
  LAST_NOTICE_TTL_MS,
  gestoreMoveRequestsContext,
  gestoreNoticesContext,
  moveRequestStillPending,
  pendingChecks,
  playerBookingsContext,
  playerContext,
  type GestoreBookingContext,
  type GestoreMoveContext,
  type GestoreNoticeContext,
  type PlayerBookingContext,
} from "./queries";
import type { LastNotice } from "./state";
import type { TurnCtx } from "./turn";
import { NAME_MAX, PLACE_MAX, cleanText, markStructureText, quoteUntrusted } from "./untrusted";

/* ───────── Formattatori puri del contesto (testabili con righe fisse e `now`) ───────── */

const codeOf = (code: string): string => `#${code.replace(/^#/, "")}`;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const PLAYER_STATUS: Record<string, string> = { BOOKED: "prenotata", CONFLICT_REPORTED: "problema segnalato dalla struttura", CANCELLED: "annullata dalla struttura" };
const GESTORE_STATUS: Record<string, string> = { BOOKED: "prenotata", CONFLICT_REPORTED: "problema segnalato", CANCELLED: "annullata" };

/** Prenotazioni del giocatore: codice, luogo, orario, stato, avvisi della struttura, offerta di un altro campo. */
export function formatPlayerBookings(rows: PlayerBookingContext[]): string[] {
  if (rows.length === 0) return ["Nessuna prenotazione attiva o appena iniziata."];
  return [
    "Prenotazioni attive o appena iniziate (negli strumenti riferisciti ad esse col codice):",
    ...rows.map((b) =>
      [
        `- ${codeOf(b.code)} · ${quoteUntrusted(b.structureName, PLACE_MAX)} · ${quoteUntrusted(b.fieldName, PLACE_MAX)} · ${slotLabel(b.startAt, b.endAt)} · ${PLAYER_STATUS[b.status] ?? b.status}`,
        b.notes ? ` · ${plural(b.notes, "avviso della struttura", "avvisi della struttura")}` : "",
        b.retryOffer ? " · offerta «cerca un altro campo alla stessa ora» ancora disponibile (retry_search dopo il sì)" : "",
        b.pendingMove
          ? b.pendingMove.requestedBy === "gestore"
            ? ` · la struttura chiede di spostare a ${slotLabel(new Date(b.pendingMove.toStartAt), new Date(b.pendingMove.toEndAt))}: il giocatore risponde con answer_move_request (accettare richiede il suo sì), la prenotazione resta com'è finché non risponde`
            : ` · richiesta di spostamento in attesa della struttura (a ${slotLabel(new Date(b.pendingMove.toStartAt), new Date(b.pendingMove.toEndAt))}): la prenotazione resta com'è finché non risponde`
          : "",
      ].join(""),
    ),
  ];
}

export interface CheckContext {
  id: string;
  structureName: string;
  footballType: number;
  startAt: Date;
  endAt: Date;
  yesAt: Date | null;
}

/** Verifiche in attesa in dettaglio (max 8): struttura, formato del campo, orario; anonime, nessun dato del giocatore. */
export function formatGestoreChecks(rows: CheckContext[], max = 8): string[] {
  if (rows.length === 0) return ["Nessuna verifica in attesa."];
  const shown = rows.slice(0, max);
  return [
    `Verifiche in attesa: ${rows.length} (anonime, senza dati del giocatore; usa check_id negli strumenti):`,
    ...shown.map((c) => `- check_id=${c.id} · ${c.structureName} · campo da calcio a ${c.footballType} · ${slotLabel(c.startAt, c.endAt)} · ${c.yesAt ? "ha già risposto sì, manca il campo" : "attende sì o no"}`),
    ...(rows.length > shown.length ? [`(altre ${rows.length - shown.length} non elencate: list_pending_checks)`] : []),
  ];
}

/** Prenotazioni dei prossimi 7 giorni (max 15): codice, campo, orario, giocatore, stato, avvisi inviati. */
export function formatGestoreBookings(rows: GestoreBookingContext[]): string[] {
  if (rows.length === 0) return ["Nessuna prenotazione nei prossimi 7 giorni."];
  return [
    "Prenotazioni dei prossimi 7 giorni (negli strumenti riferisciti ad esse col codice):",
    ...rows.map((b) =>
      [
        `- ${codeOf(b.code)} · ${b.structureName} · ${b.fieldName} · ${slotLabel(b.startAt, b.endAt)}`,
        b.playerName ? ` · ${quoteUntrusted(b.playerName, NAME_MAX)}` : "",
        b.status !== "BOOKED" ? ` · ${GESTORE_STATUS[b.status] ?? b.status}` : "",
        b.notes ? ` · ${plural(b.notes, "avviso inviato", "avvisi inviati")}` : "",
        b.pendingMove
          ? b.pendingMove.requestedBy === "gestore"
            ? ` · spostamento proposto al giocatore a ${slotLabel(new Date(b.pendingMove.toStartAt), new Date(b.pendingMove.toEndAt))}: in attesa della sua risposta`
            : ` · il giocatore chiede di spostare a ${slotLabel(new Date(b.pendingMove.toStartAt), new Date(b.pendingMove.toEndAt))} (answer_move_request)`
          : "",
      ].join(""),
    ),
  ];
}

/** Richieste di spostamento del giocatore in attesa (anche oltre i 7 giorni): da accettare o rifiutare con answer_move_request. */
export function formatGestoreMoveRequests(rows: GestoreMoveContext[]): string[] {
  const theirs = rows.filter((m) => m.requestedBy === "player");
  const mine = rows.filter((m) => m.requestedBy === "gestore");
  const out: string[] = [];
  if (theirs.length) {
    out.push(
      "Richieste di spostamento del giocatore in attesa di risposta (answer_move_request; la prenotazione resta com'è finché il gestore non risponde):",
      ...theirs.map((m) =>
        [
          `- ${codeOf(m.code)} · ${m.structureName} · ${m.fieldName} · ${slotLabel(m.startAt, m.endAt)}`,
          m.playerName ? ` · ${quoteUntrusted(m.playerName, NAME_MAX)}` : "",
          ` · chiede di spostare a ${slotLabel(m.toStartAt, m.toEndAt)}`,
          m.note ? ` · messaggio: ${quoteUntrusted(m.note)}` : "",
        ].join(""),
      ),
    );
  }
  if (mine.length) {
    out.push(
      "Spostamenti proposti dal gestore, in attesa della risposta del giocatore (la prenotazione resta com'è finché il giocatore non risponde; se tace resta com'è e il giocatore viene chiamato):",
      ...mine.map((m) =>
        [
          `- ${codeOf(m.code)} · ${m.structureName} · ${m.fieldName} · ${slotLabel(m.startAt, m.endAt)}`,
          m.playerName ? ` · ${quoteUntrusted(m.playerName, NAME_MAX)}` : "",
          ` · proposto: ${slotLabel(m.toStartAt, m.toEndAt)}${m.toFieldId !== m.fromFieldId ? ` · ${m.toFieldName}` : ""}${m.toPriceCents !== m.priceCents ? ` · ${euro(m.toPriceCents)}` : ""}`,
          m.oldSlot ? ` · orario attuale se accetta${m.onDecline === "cancel" ? " o rifiuta" : ""}: ${{ busy: "occupato da terzi", closed: "chiuso", open: "torna disponibile" }[m.oldSlot]}` : "",
          m.onDecline === "cancel" ? "; se il giocatore rifiuta la prenotazione viene annullata" : "; se rifiuta resta com'è",
        ].join(""),
      ),
    );
  }
  return out;
}

/** Avvisi attivi delle strutture del gestore (max 12): testo, dove cadono, id da usare con remove_structure_notice. */
export function formatGestoreNotices(rows: GestoreNoticeContext[], multi: boolean, whole: string, max = 12): string[] {
  if (rows.length === 0) return ["Nessun avviso attivo sulle strutture (add_structure_notice per pubblicarne uno)."];
  const shown = rows.slice(0, max);
  return [
    `Avvisi attivi delle strutture: ${rows.length} (visibili a chi cerca e a chi ha prenotato; notice_id negli strumenti):`,
    ...shown.map((n) => `- notice_id=${n.id} · ${multi ? `${n.structureName} · ` : ""}${n.fieldName ?? whole} · «${cleanText(n.text)}»`),
    ...(rows.length > shown.length ? [`(altri ${rows.length - shown.length} non elencati)`] : []),
  ];
}

/** «10 minuti fa», «3 ore fa»: da quanto è arrivato l'ultimo avviso. */
export function agoLabel(now: Date, at: Date): string {
  const min = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
  if (min < 1) return "adesso";
  if (min < 60) return `${plural(min, "minuto", "minuti")} fa`;
  const h = Math.round(min / 60);
  return h < 48 ? `${plural(h, "ora", "ore")} fa` : `${Math.round(h / 24)} giorni fa`;
}

export interface LastNoticeFacts {
  booking?: { code: string; fieldName: string; structureName: string; startAt: Date; endAt: Date; playerName: string | null; status: string };
  check?: CheckContext;
}

const NOTICE_LABEL: Record<string, string> = {
  "check.request": "richiesta di verifica di disponibilità",
  "check.fallback_call": "chiamata di verifica di disponibilità",
  "booking.notice": "prenotazione effettuata, comunicata al gestore",
  "gestore.conflict_ack": "conferma dell'annullamento al gestore",
  "gestore.booking_cancelled": "prenotazione annullata dal giocatore",
  "player.booked": "prenotazione confermata",
  "player.option_available": "campo disponibile: il giocatore deve rispondere sì (prenota) o no (continua la ricerca)",
  "player.option_lost": "opzione non più disponibile",
  "player.search_exhausted": "ricerca chiusa senza disponibilità",
  "player.conflict": "problema o annullamento della struttura",
  "player.booking_note": "avviso della struttura sulla prenotazione",
  "gestore.move_request": "richiesta del giocatore di spostare la partita: il gestore deve accettare (sì) o rifiutare (no)",
  "player.move_result": "esito della richiesta di spostamento",
  "player.move_request": "richiesta della struttura di spostare la partita: il giocatore deve accettare (sì) o rifiutare (no)",
  "gestore.move_result": "esito della richiesta di spostamento fatta dal gestore",
  "player.trial_ended": "fine della prova: il giocatore passa al piano gratuito, senza WhatsApp",
  "gestore.trial_ending": "prova della struttura in scadenza",
  "gestore.trial_expired": "prova della struttura terminata",
  "player.payment_failed": "pagamento del rinnovo non riuscito: il giocatore deve aggiornare il metodo di pagamento",
  "gestore.payment_failed": "pagamento del rinnovo dell'abbonamento non riuscito",
  "player.subscription_ended": "piano Completo terminato: il giocatore passa al piano gratuito, senza WhatsApp",
  "gestore.subscription_ended": "abbonamento della struttura terminato",
  "player.price_change": "cambio di prezzo del piano Completo dal prossimo rinnovo",
  "gestore.price_change": "cambio di prezzo dell'abbonamento dal prossimo rinnovo",
};

/** Riga «Ultimo avviso in questa chat: …»; null senza avviso. Nessun identificativo tecnico, solo codice, luogo, orario. */
export function formatLastNotice(ln: LastNotice | undefined, facts: LastNoticeFacts, now: Date): string | null {
  if (!ln) return null;
  const parts = [NOTICE_LABEL[ln.kind] ?? ln.kind];
  const b = facts.booking;
  // per il giocatore il luogo è testo della struttura; per il gestore il nome è testo del giocatore
  const place = (v: string) => (ln.kind.startsWith("player.") ? quoteUntrusted(v, PLACE_MAX) : v);
  if (b) parts.push(`${codeOf(b.code)} (${[place(b.structureName), place(b.fieldName), slotLabel(b.startAt, b.endAt), quoteUntrusted(b.playerName, NAME_MAX)].filter(Boolean).join(" · ")}), ora ${GESTORE_STATUS[b.status] ?? b.status}`);
  if (facts.check) parts.push(`${facts.check.structureName} · campo da calcio a ${facts.check.footballType} · ${slotLabel(facts.check.startAt, facts.check.endAt)}`);
  const tail = ln.kind === "player.option_lost" ? "" : " Un «sì», «no», «annullala» o «avvisa che…» senza altro contesto si riferisce a questo.";
  return `Ultimo avviso in questa chat: ${parts.join(": ")} (${agoLabel(now, new Date(ln.at))}).${tail}`;
}

/** Avvisi su una prenotazione che restano pertinenti anche con la prenotazione annullata (è proprio l'annullamento). */
const CANCEL_KINDS = new Set(["player.conflict", "gestore.booking_cancelled", "gestore.conflict_ack"]);

/** La riga dell'ultimo avviso, solo se è ancora vivo: entro 48 ore, verifica ancora in attesa, proposta ancora da decidere, prenotazione ancora attiva. */
async function lastNoticeLine(t: TurnCtx, checks: CheckContext[]): Promise<string | null> {
  const ln = t.conv.scope.lastNotice;
  if (!ln || t.now.getTime() - Date.parse(ln.at) >= LAST_NOTICE_TTL_MS) return null;
  if (ln.checkId && !checks.some((c) => c.id === ln.checkId && !c.yesAt)) return null;
  // la richiesta di spostamento e' ancora da decidere solo se in attesa
  if ((ln.kind === "gestore.move_request" || ln.kind === "player.move_request") && !(ln.requestId && (await moveRequestStillPending(ln.requestId)))) return null;
  if (ln.kind === "player.option_available") {
    const sr = ln.searchId ? await getSearch(ln.searchId) : undefined;
    if (!sr || sr.status !== "OPTIONS_AVAILABLE" || !sr.options.some((o) => o.optionId === ln.optionId)) return null;
  }
  const booking = ln.bookingId ? await bookingBriefById(ln.bookingId) : undefined;
  if (ln.bookingId) {
    if (!booking || booking.endAt <= t.now) return null;
    if (booking.status === "CANCELLED" && !CANCEL_KINDS.has(ln.kind)) return null;
  }
  const check = ln.checkId ? checks.find((c) => c.id === ln.checkId) : undefined;
  return formatLastNotice(ln, { booking, check }, t.now);
}

async function playerBlock(t: TurnCtx): Promise<string> {
  const { user, prefs } = await playerContext(t.user.id);
  const missing = await verificationMissing(t.user.id);
  const canBook = Array.isArray(missing) && missing.length === 0;
  const fullName = cleanText(user?.name ?? t.user.name, NAME_MAX);
  const lines = [`Utente: ${cleanText(firstNameOf({ firstName: user?.firstName, name: fullName }), NAME_MAX)}. Nome completo: ${fullName}. Può prenotare: ${canBook ? "sì" : `no (mancano: ${Array.isArray(missing) ? missing.join(", ") : "?"})`}.`];
  if (prefs) {
    lines.push(
      `Preferenze: sport ${prefs.footballType ? `calcio a ${prefs.footballType}` : "non impostato"}, raggio ${prefs.radiusKm} km, budget ${prefs.maxPriceCents != null ? `max ${euro(prefs.maxPriceCents)}` : "nessun limite"}, prenotazione ${prefs.automaticBookingDefault ? "automatica" : "manuale"}, posizione ${prefs.homeLat != null ? (prefs.homeLabel ?? "impostata") : "non impostata"}, strutture della preferenza personale: ${prefs.orderedStructureIds.length} in ordine di preferenza, ${prefs.excludedStructureIds.length} escluse (le applica preview_search: non chiederle).`,
    );
  } else {
    lines.push("Preferenze: nessuna ancora impostata.");
  }
  const profileList = await listProfiles(t.user.id);
  if (profileList.length > 0) {
    lines.push(`Profili strutture: ${profileList.map((p) => `"${p.name}"`).join(", ")} (se il giocatore nomina un gruppo o un profilo passalo a draft_search.profile; altrimenti vale la preferenza personale).`);
  }
  const active = await getActiveSearch(t.user.id);
  if (active) {
    lines.push(`Ricerca attiva: ${slotLabel(active.startAt, active.endAt)}, modalità ${active.mode}, stato ${active.status}, ${active.options.length} strutture.`);
  } else {
    lines.push("Nessuna ricerca attiva.");
    const last = await getRecentNoAvailability(t.user.id);
    if (last) {
      lines.push(`L'ultima ricerca (${slotLabel(last.startAt, last.endAt)}, ${last.footballType ? `calcio a ${last.footballType}, ` : ""}strutture: ${last.structures.map((n) => quoteUntrusted(n, PLACE_MAX)).join(", ") || "nessuna"}) si è chiusa senza disponibilità; se il giocatore vuole riprovare, proponi un altro orario con le stesse strutture.`);
    }
  }
  lines.push(...formatPlayerBookings(await playerBookingsContext(t.user.id, t.now)));
  const s = t.conv.scope;
  const noticeLine = await lastNoticeLine(t, []);
  if (noticeLine) lines.push(noticeLine);
  if (s.draft) lines.push(`Bozza di ricerca: ${JSON.stringify(markStructureText(publicDraft(s.draft)))}.`);
  if (s.draft?.alternatives === "asked") lines.push("Hai appena chiesto «Vuoi valutare anche queste alternative?»: il messaggio attuale può essere la risposta (sì → draft_search alternatives «all»; no → «none»; un elenco → structures), poi preview_search.");
  if (s.recap) lines.push("Conferma già mostrata e in attesa della risposta del giocatore.");
  return lines.join("\n");
}

/** Ponte telefono -> chat (D38): le azioni fatte al telefono nelle ultime 48 ore. Un errore del lettore non fa fallire il turno. */
async function phoneActionLines(t: TurnCtx): Promise<string[]> {
  if (t.user.structureIds.length === 0) return [];
  try {
    const actions = await recentActions({ structureIds: t.user.structureIds, channels: VOICE_SIDE_CHANNELS, now: t.now });
    if (actions.length === 0) return [];
    return [
      "Già fatto al telefono nelle ultime 48 ore (azioni già eseguite, dal registro: non rifarle e non contraddirle; non autorizzano nulla di nuovo):",
      ...formatForChat(actions, t.user.structureIds.length > 1).map((l) => `- ${l}`),
    ];
  } catch (e) {
    console.error("[agent] recent phone actions failed:", (e as Error).message);
    return [];
  }
}

async function gestoreBlock(t: TurnCtx): Promise<string> {
  const fs = await gestoreFields(t.user.structureIds);
  const checks = await pendingChecks(t.user.structureIds);
  const lines = [t.user.name ? `Gestore: ${cleanText(t.user.name, NAME_MAX)}.` : "Gestore: il nome non è stato dato (non inventarne uno).", "Campi (usa questi identificativi negli strumenti):"];
  for (const f of fs) lines.push(`- ${f.structureName} / ${f.name} (calcio a ${f.footballType}, ${f.environment}) id=${f.id}`);
  lines.push(...formatGestoreChecks(checks));
  lines.push(...formatGestoreBookings(await gestoreBookingsContext(t.user.structureIds, t.now)));
  if (domainConfig.moveRequests) lines.push(...formatGestoreMoveRequests(await gestoreMoveRequestsContext(t.user.structureIds)));
  lines.push(...formatGestoreNotices(await gestoreNoticesContext(t.user.structureIds), t.user.structureIds.length > 1, copy(t.brand).text.noticeWholeStructure));
  lines.push(...(await phoneActionLines(t)));
  const noticeLine = await lastNoticeLine(t, checks);
  if (noticeLine) lines.push(noticeLine);
  const proposals = Object.values(t.conv.scope.proposals);
  if (proposals.length) lines.push(`Proposte in attesa di conferma: ${proposals.map((p) => `${p.kind} id=${p.id}`).join("; ")}.`);
  return lines.join("\n");
}

function confirmationBlock(t: TurnCtx): string {
  const parts: string[] = [];
  const events = [...t.conv.scope.notes, ...t.conv.scope.chatNotes];
  if (events.length) parts.push(`Eventi dall'ultimo messaggio (azioni dell'utente già eseguite): ${events.join(" ")}`);
  if (t.authorized.size > 0) {
    parts.push(
      `CONFERMA ESPLICITA ricevuta in questo messaggio per: ${[...t.authorized].join(", ")}. Puoi quindi eseguire lo strumento di conferma corrispondente. Senza questa riga, non eseguire mai conferme.`,
    );
  } else {
    parts.push("In questo messaggio NON c'è alcuna conferma esplicita: non avviare ricerche, non registrare, non segnare slot disponibili.");
  }
  return parts.join("\n");
}

export async function buildInstructions(t: TurnCtx): Promise<string> {
  return systemPrompt(t.brand, t.user.role, {
    nowLabel: nowLabel(t.now),
    calendarHint: calendarHint(t.now),
    userBlock: t.user.role === "player" ? await playerBlock(t) : await gestoreBlock(t),
    confirmationBlock: confirmationBlock(t),
    channel: t.channel,
    moveRequests: domainConfig.moveRequests,
  });
}
