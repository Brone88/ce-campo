/**
 * Template delle notifiche (italiano) per NotificationKind. Il testo viene da docs/03 §2/§4; i nomi di agente e servizio vengono SEMPRE da `brand`.
 *
 * Chiavi di payload attese dal dominio (lette in modo difensivo, tutte opzionali):
 *   check.request / check.fallback_call: checkId, structureName, footballType, startAt, endAt (ISO)
 *                                        (fallback: fieldsList, phase 'ask' | 'choose_field', singleField)
 *   booking.notice: bookingId, code (#CC-xxxx), structureName, fieldName, startAt, endAt, bookedAt,
 *                   player: { firstName, lastName, phone } | playerName/playerFirstName/playerLastName/playerPhone
 *   player.*:      bookingId, optionId, searchId, structureName, fieldName, startAt, endAt, priceCents
 *   player.conflict / gestore.conflict_ack: bookingId, code, reason
 */
import type { NotificationKind } from "../domain/ports";
import { brand as defaultBrand, env } from "../config/env";
import { euro } from "../agent/format";
import { planCopy } from "../agent/copy";
import { NAME_MAX, PLACE_MAX, cleanText } from "../agent/untrusted";

type Brand = typeof defaultBrand;
type Payload = Record<string, unknown>;

export interface TemplateButton {
  /** Stesso id per WhatsApp (reply.id) e Telegram (callback_data, max 64 byte). */
  id: string;
  title: string;
}

export interface Rendered {
  title: string;
  text: string;
  buttons: TemplateButton[];
  /** Variabili dinamiche per l'assistente vocale (solo canale telefono). */
  voiceVariables: Record<string, string>;
  /**
   * Template WhatsApp approvato da Meta (verifica, avvisi al gestore e notifiche al giocatore): gli stessi valori del testo di sessione,
   * nell'ordine dei segnaposto {{1}}.. del template; `quickReplies` sono i payload dei bottoni dei template ancora approvati con bottoni,
   * per indice (il dispatcher li invia solo per le chiavi di `TELNYX_WA_TEMPLATE_BUTTON_KEYS`, sempre per `check`).
   */
  waTemplate?: WaTemplate;
}

export interface WaTemplate {
  key: "check" | "notice" | "booked" | "option" | "optionAlternative" | "conflict" | "conflictCancelled" | "conflictCancelledRetry" | "exhausted" | "note" | "cancelled" | "moveRequest" | "moveRequestPlayer" | "moveRequestPlayerCancel" | "moveResult" | "trialEnded";
  bodyParams: string[];
  quickReplies: string[];
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const date = (v: unknown): Date | undefined => {
  const s = str(v);
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

const TZ = "Europe/Rome";
const dayFmt = new Intl.DateTimeFormat("it-IT", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const timeFmt = new Intl.DateTimeFormat("it-IT", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

export function formatSlot(start?: Date, end?: Date): string {
  if (!start) return "";
  const base = `${dayFmt.format(start)} alle ${timeFmt.format(start)}`;
  return end ? `${base} (fino alle ${timeFmt.format(end)})` : base;
}

function playerOf(p: Payload) {
  const pl = (p.player ?? {}) as Payload;
  const first = str(pl.firstName) ?? str(p.playerFirstName);
  const last = str(pl.lastName) ?? str(p.playerLastName);
  const full = str(pl.name) ?? str(p.playerName) ?? [first, last].filter(Boolean).join(" ");
  // `spoken`: il nome per l'assistente vocale (variabili e apertura); `name` è quello che si legge a schermo
  return { name: full || "", spoken: cleanText(full, NAME_MAX), phone: str(pl.phone) ?? str(pl.phoneE164) ?? str(p.playerPhone) ?? "" };
}

/** «calcio a 5» dal payload di una verifica (footballType), se noto. */
export const formatLabel = (p: Payload): string | undefined => {
  const n = typeof p.footballType === "number" ? p.footballType : Number(p.footballType);
  return Number.isFinite(n) && n > 0 ? `calcio a ${n}` : undefined;
};
/** «un campo da calcio a 5» (o «un campo» se il formato non è noto). */
const formatArticle = (p: Payload): string => {
  const f = formatLabel(p);
  return f ? `un campo da ${f}` : "un campo";
};

/** Come si dice un campo a voce: «il Campo B» (il nome inizia già con «campo»), «il campo Arena 1» altrimenti. */
const spokenField = (name: string): string => (/^campo\b/i.test(name) ? `il ${name}` : `il campo ${name}`);

/** Parametro di template: mai vuoto (Meta lo rifiuta). */
const param = (v: string | undefined): string => v?.replace(/\s+/g, " ").trim() || "—";

/** Sesta variabile dei template di spostamento: il messaggio di chi chiede; senza messaggio «nessuna» (mai «—»). */
const noteParam = (v: string | undefined): string => v?.replace(/\s+/g, " ").trim() || "nessuna";

/** Motivo di un problema sulla prenotazione, in parole: mai il codice dell'enum. */
const CONFLICT_REASON: Record<string, string> = { already_busy: "Già occupato", closure: "Chiusura", other: "Altro" };
/** Massimo di caratteri del motivo scritto dal gestore nel template (Meta limita la lunghezza dei parametri). */
const CONFLICT_DETAILS_MAX = 300;

/** Spazi compattati e taglio per punti di codice (mai a metà di una coppia surrogata). */
const cut = (v: string | undefined): string | undefined => (v === undefined ? v : Array.from(v.replace(/\s+/g, " ").trim()).slice(0, CONFLICT_DETAILS_MAX).join(""));

/** Domanda dell'avviso di problema sulla prenotazione (template e chat). */
export const CONFLICT_QUESTION = "Vuoi che cerchi un'alternativa con gli stessi vincoli? Se rispondi no, la prenotazione viene annullata.";
/** Avviso di un problema senza alternative: la prenotazione si è già chiusa. */
export const CONFLICT_CANCELLED = "Prenotazione annullata.";
/** Proposta di riprovare (ricerca chiusa senza disponibilità, problema senza alternative): stessa frase della chat. */
export const retryProposal = (b: { agentName: string }) =>
  `${b.agentName} non ha trovato campi disponibili per la tua ricerca. Vuoi riprovare con un altro orario?`;
/** Conferma dopo «Annulla la prenotazione» (il giocatore ha rifiutato ogni alternativa) e proposta di riprovare. */
export const declineProposal = () => "Prenotazione annullata. Vuoi riprovare con un altro orario?";

/** Etichette dei due bottoni dell'avviso di problema (template WhatsApp `pcf:` e chat della PWA). */
export const CONFLICT_YES_LABEL = "Sì, cerca";
export const CONFLICT_NO_LABEL = "No, grazie";
/** Etichette dei bottoni dei template di spostamento (`pmv:` al giocatore, `gmv:` al gestore). */
export const MOVE_PLAYER_YES_LABEL = "Sì, va bene";
export const MOVE_PLAYER_NO_LABEL = "No, resta così";
/** «No» della proposta della struttura quando il rifiuto annulla la prenotazione (Trello #111). */
export const MOVE_PLAYER_NO_CANCEL_LABEL = "No, annulla";
export const MOVE_GESTORE_YES_LABEL = "Sì, accetto";
export const MOVE_GESTORE_NO_LABEL = "No, rifiuto";

/** Etichetta del motivo «già occupato» lato gestore (al giocatore resta «Già occupato», vedi CONFLICT_REASON). */
export const GESTORE_REASON_EXTERNAL = "Prenotazione esterna";
/** «Altro» senza motivo: il gestore lo scrive, il giocatore lo legge. */
export const ASK_CANCEL_REASON = "Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore.";
/** Offerta dopo l'annullamento della struttura (S3b): nuova ricerca per lo stesso orario con le altre strutture della ricerca d'origine. */
export const RETRY_OFFER_QUESTION = "Vuoi che cerchi un altro campo alla stessa ora?";
/** Avvisi in uscita senza bottoni (S8): si risponde scrivendo all'agente. */
export const VARIATION_BY_REPLY = "Se devi segnalare una variazione scrivimelo.";
export const OPTION_REPLY = "Lo prenotiamo? Dimmi sì, oppure no e continuo a cercare.";
export const LOST_REPLY = "Se vuoi che cerchi ancora, scrivimelo.";
export const CONFLICT_REPLY = "Dimmi sì o no.";
export const EXHAUSTED_REPLY = "Se vuoi riproviamo con un altro orario: scrivimelo.";
/** In prima persona: parla l'agente, il nome non serve (`_b` resta per i chiamanti). */
export const exhaustedText = (_b?: { agentName: string }) => `Non ho trovato campi liberi per la tua ricerca, purtroppo. ${EXHAUSTED_REPLY}`;
/** In testo libero (WhatsApp, Telegram) si risponde scrivendo. */
export const RETRY_REPLY = "Dimmi sì e parto.";
/** Nell'email non si risponde scrivendo: via «Dimmi sì e parto.». «Dimmi sì o no.» vale solo come riga intera: dentro «Ti va bene? Dimmi sì o no. …» (richiesta di spostamento) resta com'è. */
export const emailTextOf = (text: string): string =>
  text
    .replace(` ${RETRY_REPLY}`, "")
    .replace(OPTION_REPLY, "Apri l'app per prenotare.")
    .split("\n")
    .map((l) => (l === CONFLICT_REPLY ? "Apri l'app per decidere." : l))
    .join("\n")
    .replace(LOST_REPLY, "Apri l'app per vedere altre disponibilità.")
    .replace(EXHAUSTED_REPLY, "Apri l'app per riprovare con un altro orario.")
    .replace(VARIATION_BY_REPLY, "Per segnalare una variazione apri l'app.");
export const RETRY_OFFER_TEXT = `${RETRY_OFFER_QUESTION} ${RETRY_REPLY}`;
/** Pulsante della scheda in chat e della pagina della prenotazione. */
export const RETRY_YES_LABEL = "Cerca un altro campo";
/** Conferma prima dell'annullamento (irreversibile): il motivo è quello che legge il giocatore («Già occupato», «Chiusura» o il testo del gestore). */
export const conflictConfirmText = (code: string, p: { reason: string; details?: string | null; where?: string }) =>
  `Annullo la prenotazione #${code.replace(/^#/, "")}${p.where ? ` (${p.where})` : ""}. Motivo per il giocatore: «${conflictReasonOf({ reason: p.reason, details: p.details ?? null }) ?? ""}»`;
/** Risposta al tocco su «Segnala variazione» (`cfl:`): si scrive all'agente (avviso al giocatore o annullamento). */
export const WHAT_CHANGED = "Che cosa è cambiato? Puoi avvisare il giocatore di un problema o annullare la prenotazione. Scrivimelo.";
/** Sui canali testuali (WhatsApp, Telegram) la conferma è un «sì» scritto. */
export const CONFIRM_BY_REPLY = "Dimmi sì per confermare.";
/** Contesto per il modello quando il gestore sceglie «Altro» su un bottone: va chiesto il motivo. */
export const otherReasonContext = (code: string) =>
  `(Il gestore ha scelto "Altro" per la prenotazione #${code.replace(/^#/, "")} e gli è stato chiesto il motivo e se si può giocare lo stesso: il suo prossimo messaggio risponde. Se non si può giocare usa cancel_booking con reason other e il motivo in details; se si può giocare usa add_booking_note con il motivo. Se non è chiaro, chiediglielo.)`;

/** Il motivo di un problema in parole: il testo del gestore se c'è, altrimenti l'etichetta (mai il codice dell'enum). */
export const conflictReasonOf = (p: Payload): string | undefined => cut(str(p.details) ?? CONFLICT_REASON[str(p.reason) ?? ""]);

/** Il motivo senza prefisso; vuoto senza motivo e per «Altro» senza testo (l'etichetta non dice nulla). */
export const visibleReasonOf = (p: Payload): string => {
  if (!str(p.details) && str(p.reason) === "other") return "";
  return conflictReasonOf(p) ?? "";
};

/** «Chiuso · Ferie» (o «Chiuso») dell'opzione persa per una chiusura della struttura; vuota per gli altri motivi. */
export const closedLineOf = (p: Payload): string => (str(p.reason) === "closed" ? ["Chiuso", cut(str(p.closedNote))].filter(Boolean).join(" · ") : "");

/** «Motivo: …» per i corpi brevi (push, scheda in chat); vuota senza motivo e per «Altro» senza testo (l'etichetta non dice nulla). */
export const reasonLineOf = (p: Payload): string => {
  const reason = visibleReasonOf(p);
  return reason ? `Motivo: ${reason}` : "";
};

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
const where = (p: Payload) => [str(p.structureName), str(p.fieldName)].filter(Boolean).join(" · ");
/** «Struttura · Campo» del payload. */
export const placeOf = where;
export const codeOf = (p: Payload) => {
  const c = str(p.code) ?? "";
  return c.startsWith("#") || !c ? c : `#${c}`;
};

export interface FieldChoiceInput {
  checkId: string;
  structureName?: string;
  footballType?: number;
  startAt?: string;
  endAt?: string;
  choices: { ord: number; name: string }[];
}

/**
 * Titoli dei bottoni (WhatsApp: max 20 caratteri, righe lista 24). Un nome troppo lungo si taglia in coda; se i tagli
 * di più nomi coincidono si tiene la parte finale («…campo numero 1» / «…campo numero 2»), e solo se anche quella
 * coincide si aggiunge l'ordinale.
 */
function uniqueTitles(names: { ord: number; name: string }[], max: number): string[] {
  const clean = names.map((n) => n.name.trim());
  const head = clean.map((n) => (n.length > max ? n.slice(0, max) : n));
  const collides = (list: string[], t: string) => list.filter((x) => x.toLowerCase() === t.toLowerCase()).length > 1;
  const tail = clean.map((n, i) => (head[i] !== n && collides(head, head[i]!) ? `…${n.slice(-(max - 1)).trimStart()}` : head[i]!));
  return tail.map((t, i) => {
    if (!collides(tail, t)) return t;
    const suffix = ` ${names[i]!.ord}`;
    return `${t.slice(0, max - suffix.length).trimEnd()}${suffix}`;
  });
}

/** «Quale campo è libero?» dopo il sì del gestore, con struttura, formato e orario; un bottone `chf:<checkId>:<ord>` per campo. */
export function checkFieldChoice(n: FieldChoiceInput): { text: string; buttons: TemplateButton[] } {
  const titles = uniqueTitles(n.choices, 20);
  const start = date(n.startAt);
  const end = date(n.endAt);
  const context = [
    str(n.structureName),
    n.footballType ? `calcio a ${n.footballType}` : undefined,
    start ? formatSlot(start, end) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    text: ["Quale campo è libero?", context].filter(Boolean).join("\n"),
    buttons: n.choices.map((c, i) => ({ id: `chf:${n.checkId}:${c.ord}`, title: titles[i]! })),
  };
}

/** Come `checkFieldChoice` ma con titoli di riga lista WhatsApp (max 24 caratteri). */
export function checkFieldChoiceRows(n: FieldChoiceInput): TemplateButton[] {
  const titles = uniqueTitles(n.choices, 24);
  return n.choices.map((c, i) => ({ id: `chf:${n.checkId}:${c.ord}`, title: titles[i]! }));
}

/** Risposta chat dopo la segnalazione di un problema sulla prenotazione (bottone `cfr:`). */
export function conflictReportReply(r: { status: string; reason?: string }, b: Brand = defaultBrand): string {
  if (r.status === "applied") return `Prenotazione annullata. ${b.agentName} avvisa il giocatore.`;
  if (r.status === "duplicate") return "Prenotazione già annullata.";
  if (r.reason === "details_required") return ASK_CANCEL_REASON;
  if (r.reason === "booking_not_active") return "Questa prenotazione non è più attiva: non c'è nulla da segnalare.";
  if (r.reason === "forbidden") return "Non puoi segnalare un problema su questa prenotazione.";
  if (r.reason === "not_found") return "Non trovo la prenotazione.";
  return "Non riesco a registrare la segnalazione per questa prenotazione.";
}

/** Saluto iniziale dell'assistente vocale, uguale in tutte le modalità. */
function introLine(b: Brand): string {
  return `Buongiorno, sono ${b.agentNameMid}, l'assistente virtuale di ${b.serviceName}.`;
}

/** Codice prenotazione detto lettera per lettera: `#CC-7K4M` -> `C, C, 7, K, 4, M` (senza `#` e `-`). */
export function spellCode(code: string): string {
  return [...code.replace(/[#\-\s]/g, "")].join(", ");
}

export function openingLine(b: Brand = defaultBrand, callMode: string = "inbound"): string {
  const intro = introLine(b);
  if (callMode === "availability_check") return `${intro} Ti chiamo per sapere se un campo è libero.`;
  if (callMode === "booking_notice") return `${intro} Ti chiamo per avvisarti di una nuova prenotazione.`;
  if (callMode === "booking_cancelled") return `${intro} Ti chiamo per avvisarti che una prenotazione è stata annullata dal giocatore.`;
  if (callMode === "move_request") return `${intro} Ti chiamo per una richiesta di spostamento di una prenotazione.`;
  if (callMode === "move_result") return `${intro} Ti chiamo per comunicarti l'esito di una richiesta di spostamento.`;
  return `${intro} Come posso aiutarti?`;
}

const todayFmt = new Intl.DateTimeFormat("it-IT", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
const isoDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/** Data di oggi in Europe/Rome per l'assistente vocale, es. `venerdì 13 novembre 2026 (2026-11-13)`. */
export function todayForVoice(now: Date = new Date()): string {
  return `${todayFmt.format(now)} (${isoDayFmt.format(now)})`;
}

/**
 * Variabili base dell'assistente vocale (anche per l'inizializzazione di una chiamata in ingresso).
 * Le chiavi opzionali hanno sempre default "" così Telnyx non lascia mai `{{x}}` letterale nel prompt;
 * i template specifici (check.fallback_call, booking.notice) le sovrascrivono.
 */
export function baseVoiceVariables(callMode: string, b: Brand = defaultBrand): Record<string, string> {
  return {
    service_name: b.serviceName,
    agent_name: b.agentName,
    agent_name_mid: b.agentNameMid,
    call_mode: callMode,
    call_purpose: callMode === "availability_check" ? "check" : callMode === "booking_notice" || callMode === "booking_cancelled" || callMode === "move_request" || callMode === "move_result" ? callMode : "inbound",
    opening_line: openingLine(b, callMode),
    structure_name: "",
    fields_list: "",
    // verifica aperta: tutti i campi del formato della verifica (per «su tutti i campi» di un orario libero alternativo, #99)
    format_fields_list: "",
    // azioni dei gestori fatte in chat o dall'app (D38): solo chiamate in ingresso di un chiamante riconosciuto
    recent_actions: "",
    // verifiche di disponibilità in attesa delle strutture (esclusa quella della chiamata): chiamate con un gestore (Trello #136)
    pending_checks: "",
    field_name: "",
    football_type: "",
    slot: "",
    question: "",
    booking_code: "",
    player_name: "",
    player_phone: "",
    // richiesta di spostamento (call_mode move_request): a chi si parla, chi chiede, nuovo orario ed eventuale nuovo campo
    callee_role: "",
    callee_name: "",
    counterpart_name: "",
    new_slot: "",
    new_field_name: "",
  };
}

/** Il campo di arrivo, solo se e' diverso da quello della prenotazione. */
const movedField = (p: Payload): string | undefined => {
  const to = str(p.toFieldName) ?? str(p.newFieldName);
  // by id when the payload carries both ids, by name otherwise
  const fromId = str(p.fieldId) ?? str(p.fromFieldId);
  const toId = str(p.toFieldId);
  if (fromId && toId) return fromId !== toId ? to : undefined;
  return to && to !== str(p.fieldName) ? to : undefined;
};

/** Il prezzo nuovo («€ 90»), solo se la richiesta lo cambia (un altro campo ha un altro prezzo). */
const priceChange = (p: Payload, spoken = false): string | undefined => {
  const from = Number(p.fromPriceCents ?? p.priceCents);
  const to = Number(p.toPriceCents);
  if (p.toPriceCents == null || !Number.isFinite(from) || !Number.isFinite(to) || to === from) return undefined;
  // spoken: «95 euro» (a text-to-speech reads «€ 95» badly)
  return spoken ? `${Number.isInteger(to / 100) ? to / 100 : (to / 100).toFixed(2).replace(".", ",")} euro` : euro(to);
};

/**
 * Come diventa il vecchio orario dopo un rifiuto che annulla (Trello #111): occupato da terzi / chiuso (con la nota: «chiuso · {nota}») / disponibile / da verificare (esito non dato).
 * A voce la nota segue dopo una virgola.
 */
export function oldSlotState(p: Payload, spoken = false): string {
  const o = str(p.oldSlotOutcome);
  if (o === "busy") return "occupato da terzi";
  if (o === "closed") {
    const n = str(p.oldSlotNote);
    return n ? `chiuso${spoken ? "," : " ·"} ${n}` : "chiuso";
  }
  if (o === "open") return "disponibile";
  return "da verificare"; // nessun esito dato: lo slot torna «Da verificare»
}

/** Payload dei due bottoni di una richiesta di spostamento: `<prefisso>:<requestId>:y|n` (nessuno se la richiesta non è nel payload). */
function movePayloads(prefix: "pmv" | "gmv", p: Payload): string[] {
  const id = str(p.requestId);
  return id ? [`${prefix}:${id}:y`, `${prefix}:${id}:n`] : [];
}

export function renderNotification(kind: NotificationKind, p: Payload, b: Brand = defaultBrand): Rendered {
  const start = date(p.startAt);
  const end = date(p.endAt);
  const slot = formatSlot(start, end);
  const place = where(p);
  const checkId = str(p.checkId) ?? "";
  const bookingId = str(p.bookingId) ?? "";

  switch (kind) {
    case "check.request": {
      const text = [
        // stessa apertura del template WhatsApp approvato `richiesta_disponibilita` (Utility)
        str(p.structureName) ? `Nuova richiesta di prenotazione per ${str(p.structureName)}.` : "Nuova richiesta di prenotazione.",
        formatLabel(p) && `Campo: ${formatLabel(p)}`,
        slot && `Quando: ${slot}`,
        "Hai un campo libero?",
      ]
        .filter(Boolean)
        .join("\n");
      return {
        title: "Verifica disponibilità",
        text,
        buttons: [
          { id: `chk:${checkId}:y`, title: "Sì, libero" },
          { id: `chk:${checkId}:n`, title: "No, occupato" },
        ],
        voiceVariables: {},
        waTemplate: {
          key: "check",
          bodyParams: [str(p.structureName), formatLabel(p), slot].map(param),
          quickReplies: [`chk:${checkId}:y`, `chk:${checkId}:n`],
        },
      };
    }
    case "check.fallback_call": {
      // un solo campo possibile: la domanda lo nomina, così un «sì» non richiede altro (Trello #74)
      const single = str(p.singleField);
      const ref = single ? spokenField(single) : "";
      const question = (
        p.phase === "choose_field"
          ? single
            ? `Mi avevi detto che ${formatArticle(p)} è libero ${slot}: è ${ref}?`
            : `Mi avevi detto che ${formatArticle(p)} è libero ${slot}: quale?`
          : single
            ? `Hai libero ${ref} ${slot}?`
            : `Hai ${formatArticle(p)} libero ${slot}?`
      ).replace(/\s+/g, " ");
      return {
        title: "Verifica disponibilità",
        text: `Chiamata di verifica: ${[str(p.structureName), formatLabel(p)].filter(Boolean).join(" · ")} ${slot}`.trim(),
        buttons: [],
        voiceVariables: {
          ...baseVoiceVariables("availability_check", b),
          structure_name: str(p.structureName) ?? "",
          football_type: formatLabel(p) ?? "",
          fields_list: str(p.fieldsList) ?? "",
          slot: slot,
          question,
          // apertura diretta: la domanda segue subito il saluto, senza preambolo
          opening_line: `${introLine(b)} ${question}`,
        },
      };
    }
    case "booking.notice": {
      const pl = playerOf(p);
      const code = codeOf(p);
      const fieldName = str(p.fieldName) ?? "";
      const spelled = spellCode(code);
      // apertura diretta con i dati della prenotazione; le parti vuote saltano senza lasciare punteggiatura
      const what = [fieldName, slot].filter(Boolean).join(", ");
      const detail = pl.spoken && what ? `: ${pl.spoken} ha prenotato ${what}` : pl.spoken || what ? `: ${pl.spoken || what}` : "";
      const opening = `${introLine(b)} Ti avviso di una nuova prenotazione${detail}.${spelled ? ` Codice ${spelled}.` : ""} È tutto a posto?`;
      const lines = [
        "Prenotazione effettuata",
        code,
        place && `Campo: ${place}`,
        slot && `Quando: ${slot}`,
        pl.name && `Giocatore: ${pl.name}${pl.phone ? ` · ${pl.phone}` : ""}`,
        `Origine: ${b.serviceName}`,
        "Se è tutto corretto non devi fare nulla.",
        VARIATION_BY_REPLY,
      ];
      return {
        title: "Prenotazione effettuata",
        text: lines.filter(Boolean).join("\n"),
        buttons: [],
        voiceVariables: {
          ...baseVoiceVariables("booking_notice", b),
          opening_line: opening,
          // letto a voce lettera per lettera; testo WhatsApp e parametri template restano `code`
          booking_code: spelled,
          field_name: fieldName,
          structure_name: str(p.structureName) ?? "",
          slot,
          player_name: pl.spoken,
          player_phone: pl.phone,
        },
        waTemplate: {
          key: "notice",
          bodyParams: [code, place, slot, pl.name && `${pl.name}${pl.phone ? ` · ${pl.phone}` : ""}`, b.serviceName].map(param),
          quickReplies: [`cfl:${bookingId}`],
        },
      };
    }
    case "player.booked":
      return {
        title: "Prenotazione effettuata",
        text: [`Campo prenotato! ${codeOf(p)}`.trim(), [place, slot].filter(Boolean).join(", "), "Buona partita!"].filter(Boolean).join("\n"),
        buttons: [],
        voiceVariables: {},
        // template `prenotazione_confermata` (Utility, senza bottoni)
        waTemplate: { key: "booked", bodyParams: [codeOf(p), [place, slot].filter(Boolean).join(", ")].map(param), quickReplies: [] },
      };
    case "player.option_available": {
      const altAt = date(p.alternativeTo);
      const quickReplies = [`pop:${str(p.optionId) ?? ""}:y`, `pop:${str(p.optionId) ?? ""}:n`];
      return {
        // proposta della struttura a un altro orario (Trello #99, #126): la prima riga dice a che ora non c'era posto
        title: altAt ? "La struttura propone un altro orario" : "Vuoi prenotare?",
        text: [altAt ? `Alle ${timeFmt.format(altAt)} non c'è posto, ma la struttura propone un altro orario.` : "Ho trovato un campo libero!", [place, slot].filter(Boolean).join(", "), OPTION_REPLY].filter(Boolean).join("\n"),
        buttons: [],
        voiceVariables: {},
        // proposta: template `proposta_orario_alternativo` (senza bottoni, risposta scritta sì/no; senza env il dispatcher usa `option` con [luogo, slot]).
        // Altrimenti `campo_disponibile` (bottoni «Sì, prenota» / «No, continua» finché la chiave `option` è in TELNYX_WA_TEMPLATE_BUTTON_KEYS)
        waTemplate: altAt
          ? { key: "optionAlternative", bodyParams: [timeFmt.format(altAt), place, slot].map(param), quickReplies }
          : { key: "option", bodyParams: [place, slot].map(param), quickReplies },
      };
    }
    case "player.option_lost":
      return {
        title: "Opzione non più disponibile",
        text: [`Peccato, quel campo non è più libero${[place, slot].filter(Boolean).length ? `: ${[place, slot].filter(Boolean).join(", ")}` : ""}.`, closedLineOf(p), LOST_REPLY].filter(Boolean).join("\n"),
        buttons: [],
        voiceVariables: {},
      };
    case "player.search_exhausted":
      return {
        title: "Nessuna disponibilità",
        text: exhaustedText(b),
        buttons: [],
        voiceVariables: {},
        // template `nessuna_disponibilita` (bottone «Sì, riproviamo» finché la chiave `exhausted` è in TELNYX_WA_TEMPLATE_BUTTON_KEYS)
        waTemplate: { key: "exhausted", bodyParams: [formatSlot(start)].map(param), quickReplies: [`pex:${str(p.searchId) ?? ""}`] },
      };
    case "player.conflict":
      // la struttura ha annullato la prenotazione (S3b): motivo e, se c'è altro da provare, l'offerta di una nuova ricerca
      if (p.stage === "cancelled") {
        return {
          title: "Prenotazione annullata",
          text: [`${`Mi dispiace, la struttura ha annullato la tua prenotazione ${codeOf(p)}`.trim()}.`, conflictReasonOf(p) && `Motivo: ${conflictReasonOf(p)}`, p.retryOffer === true ? RETRY_OFFER_TEXT : ""].filter(Boolean).join("\n"),
          buttons: [],
          voiceVariables: {},
          // con l'offerta: template `prenotazione_annullata_v2` (la domanda è nel corpo, si risponde «sì»); se la sua env è vuota il dispatcher
          // ripiega su `prenotazione_annullata` (corpo fisso) e l'offerta segue come messaggio di sessione. Bottoni «Sì, cerca» / «No, grazie»
          // (`prt:`) finché la chiave `conflictCancelledRetry` è in TELNYX_WA_TEMPLATE_BUTTON_KEYS
          waTemplate: {
            key: p.retryOffer === true ? "conflictCancelledRetry" : "conflictCancelled",
            bodyParams: [codeOf(p), place, slot, conflictReasonOf(p)].map(param),
            quickReplies: p.retryOffer === true && bookingId ? [`prt:${bookingId}:y`, `prt:${bookingId}:n`] : [],
          },
        };
      }
      return {
        title: "Problema segnalato dalla struttura",
        // senza alternative con gli stessi vincoli non si chiede «cerco un'alternativa?»: si propone una nuova ricerca
        text: [
          `${`La struttura ha segnalato un problema sulla tua prenotazione ${codeOf(p)}`.trim()}.`,
          conflictReasonOf(p) && `Motivo: ${conflictReasonOf(p)}`,
          ...(p.alternatives === 0 ? [CONFLICT_CANCELLED, exhaustedText(b)] : [CONFLICT_QUESTION, CONFLICT_REPLY]),
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: [],
        voiceVariables: {},
        // template `problema_prenotazione` (bottoni «Sì, cerca» / «No, grazie» finché la chiave `conflict` è elencata); il motivo è il testo del gestore, altrimenti l'etichetta
        // senza alternative la prenotazione è già annullata: template `prenotazione_annullata`, stessi parametri, nessun bottone
        waTemplate: {
          key: p.alternatives === 0 ? "conflictCancelled" : "conflict",
          bodyParams: [
            codeOf(p),
            place,
            slot,
            conflictReasonOf(p),
          ].map(param),
          quickReplies: p.alternatives === 0 ? [] : [`pcf:${bookingId}:y`, `pcf:${bookingId}:n`],
        },
      };
    case "player.booking_note":
      return {
        title: "Comunicazione dalla struttura",
        text: [
          `${`Messaggio dalla struttura per la tua partita ${codeOf(p)}`.trim()}${str(p.text) ? ":" : "."}`,
          str(p.text) && `«${str(p.text)}»`,
          [place, slot].filter(Boolean).join(", "),
          "La prenotazione resta valida. Se vuoi cambiare qualcosa, scrivimelo.",
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: [],
        voiceVariables: {},
        // template `comunicazione_prenotazione` (Utility, senza bottoni): codice, luogo, slot, messaggio
        waTemplate: { key: "note", bodyParams: [codeOf(p), place, slot, str(p.text)].map(param), quickReplies: [] },
      };
    case "gestore.booking_cancelled": {
      const pl = playerOf(p);
      const code = codeOf(p);
      const fieldName = str(p.fieldName) ?? "";
      const spelled = spellCode(code);
      // chiamata informativa (gestore con il telefono come canale principale): la apertura dice già tutto, senza tool
      const what = [fieldName, slot].filter(Boolean).join(", ");
      const subject = [spelled && `La prenotazione ${spelled}`, pl.spoken && `di ${pl.spoken}`].filter(Boolean).join(" ");
      const opening = `${introLine(b)} ${[subject || "Una prenotazione", what].filter(Boolean).join(", ")}${what ? "," : ""} è stata annullata dal giocatore. L'orario è di nuovo disponibile in calendario. Buona giornata.`;
      return {
        title: "Prenotazione annullata",
        text: [
          `Prenotazione annullata dal giocatore ${code}`.trim(),
          place && `Campo: ${place}`,
          slot && `Quando: ${slot}`,
          pl.name && `Giocatore: ${pl.name}`,
          "L'orario è di nuovo disponibile in calendario.",
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: [],
        voiceVariables: {
          ...baseVoiceVariables("booking_cancelled", b),
          opening_line: opening,
          booking_code: spelled,
          field_name: fieldName,
          structure_name: str(p.structureName) ?? "",
          slot,
          player_name: pl.spoken,
        },
        // template `annullamento_prenotazione` (Utility, senza bottoni): codice, luogo, slot, giocatore
        waTemplate: { key: "cancelled", bodyParams: [code, place, slot, pl.name].map(param), quickReplies: [] },
      };
    }
    case "gestore.move_request": {
      const code = codeOf(p);
      const who = str(p.counterpartName) ?? "";
      const toSlot = formatSlot(date(p.toStartAt), date(p.toEndAt));
      const note = str(p.note);
      return {
        title: "Richiesta di spostamento",
        text: [
          `Richiesta di spostamento ${code}`.trim(),
          who && `Da: ${who}`,
          place && `Campo: ${place}`,
          slot && `Orario attuale: ${slot}`,
          toSlot && `Nuovo orario proposto: ${toSlot}`,
          note && `Messaggio: «${note}»`,
          "Rispondimi sì o no. Finché non rispondi la prenotazione resta com'è.",
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: [],
        // nessuna variabile vocale: la chiamata e' la riga `move.fallback_call` (S6b)
        voiceVariables: {},
        // template `richiesta_spostamento_gestore_nota` (bottoni «Sì, accetto» / «No, rifiuto» finché la chiave `moveRequest` è elencata): codice,
        // richiedente, campo, orario attuale, nuovo orario, messaggio («nessuna» se manca)
        waTemplate: { key: "moveRequest", bodyParams: [...[code, who, place, slot, toSlot].map(param), noteParam(note)], quickReplies: movePayloads("gmv", p) },
      };
    }
    case "player.move_request": {
      const code = codeOf(p);
      const who = str(p.counterpartName) ?? str(p.structureName) ?? "";
      const toSlot = formatSlot(date(p.toStartAt), date(p.toEndAt));
      const newField = movedField(p);
      const priceLine = priceChange(p);
      const note = str(p.note);
      // Trello #111: la proposta del gestore con `cancel` avvisa che un «no» annulla la prenotazione (solo l'ultima riga cambia)
      const cancel = p.onDecline === "cancel";
      return {
        title: "Richiesta di spostamento",
        text: [
          `${`${who || "La struttura"} chiede di spostare la tua partita ${code}`.trim()}.`,
          [place, slot].filter(Boolean).length > 0 && `Adesso: ${[place, slot].filter(Boolean).join(", ")}`,
          (toSlot || newField) && `Nuova proposta: ${[toSlot, newField].filter(Boolean).join(", ")}`,
          priceLine && `Il prezzo diventa ${priceLine}.`,
          note && `Ti scrivono: «${note}»`,
          cancel ? "Se non accetti, la prenotazione viene annullata. Dimmi sì o no. Finché non rispondi resta tutto com'è." : "Ti va bene? Dimmi sì o no. Finché non rispondi resta tutto com'è.",
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: [],
        voiceVariables: {},
        // template `richiesta_spostamento_giocatore_nota` (bottoni «Sì, va bene» / «No, resta così» finché la chiave `moveRequestPlayer` è elencata;
        // env vuota: nessun template, mai quello del gestore, messaggio di sessione): codice, richiedente, campo, orario attuale, nuovo orario, messaggio («nessuna» se manca).
        // Il corpo e' fisso: il nuovo campo e il nuovo prezzo viaggiano nel parametro del nuovo orario
        // con `cancel`: template `richiesta_spostamento_giocatore_annulla` («Sì, va bene» / «No, annulla»), stessi parametri; senza la sua env il dispatcher usa quello di sopra
        waTemplate: {
          key: cancel ? "moveRequestPlayerCancel" : "moveRequestPlayer",
          bodyParams: [...[code, who, place, slot, [toSlot, newField, priceLine && `prezzo ${priceLine}`].filter(Boolean).join(" · ")].map(param), noteParam(note)],
          quickReplies: movePayloads("pmv", p),
        },
      };
    }
    case "gestore.move_result": {
      const code = codeOf(p);
      const outcome = str(p.outcome);
      const pl = playerOf(p);
      const text =
        outcome === "accepted"
          ? `Spostamento accettato ${code}. La prenotazione ora è ${slot}, ${place}.`
          : outcome === "declined_cancelled"
            ? `${pl.name ? `${pl.name} ha` : "Il giocatore ha"} rifiutato lo spostamento ${code}: la prenotazione di ${slot} è stata annullata. L'orario è ora ${oldSlotState(p)}.`
            : outcome === "expired"
            ? `Nessuna risposta alla richiesta di spostamento ${code}. La prenotazione resta ${slot}.`
            : outcome === "unavailable"
              ? `Lo spostamento ${code} non è più possibile: il nuovo orario non è più libero. La prenotazione resta ${slot}.`
              : `Il giocatore non ha accettato lo spostamento ${code}. La prenotazione resta ${slot}. Se devi annullarla scrivimelo.`;
      const esito = outcome === "accepted" ? "accettata" : outcome === "expired" ? "scaduta senza risposta" : outcome === "unavailable" ? "non più possibile" : outcome === "declined_cancelled" ? "rifiutata, prenotazione annullata" : "rifiutata";
      // chiamata informativa (gestore con il telefono come canale principale): l'apertura dice tutto, senza tool
      const spelled = spellCode(code);
      const fieldName = str(p.fieldName) ?? "";
      const subject = [spelled && `prenotazione ${spelled}`, pl.spoken && `di ${pl.spoken}`].filter(Boolean).join(" ") || "prenotazione";
      const verdict =
        outcome === "accepted"
          ? `Il giocatore ha accettato lo spostamento della ${subject}: ora è ${[fieldName, slot].filter(Boolean).join(", ")}.`
          : outcome === "declined_cancelled"
            ? `Il giocatore ha rifiutato lo spostamento della ${subject}: la prenotazione è stata annullata e l'orario è ora ${oldSlotState(p, true)}.`
            : outcome === "expired"
            ? `Il giocatore non ha risposto alla richiesta di spostamento della ${subject}: resta ${slot}.`
            : outcome === "unavailable"
              ? `Lo spostamento della ${subject} non è più possibile perché il nuovo orario non è più libero: resta ${slot}.`
              : `Il giocatore non ha accettato lo spostamento della ${subject}: resta ${slot}. Se devi annullarla puoi farlo dall'app o scrivendomi.`;
      return {
        title: "Esito dello spostamento",
        text: text.replace(/\s+/g, " "),
        buttons: [],
        voiceVariables: {
          ...baseVoiceVariables("move_result", b),
          opening_line: `${introLine(b)} ${verdict} Buona giornata.`.replace(/\s+/g, " "),
          booking_code: spelled,
          field_name: fieldName,
          structure_name: str(p.structureName) ?? "",
          slot,
          player_name: pl.spoken,
        },
        // template `esito_spostamento` (Utility, senza bottoni): codice, esito, campo, orario della prenotazione
        waTemplate: { key: "moveResult", bodyParams: [code, esito, place, slot].map(param), quickReplies: [] },
      };
    }
    case "move.fallback_call": {
      // chiamata di ripiego: la richiesta di spostamento e' ancora senza risposta. Al gestore (chiede il giocatore) o al giocatore (chiede la struttura).
      const recipientRole = str(p.recipientRole) === "player" ? "player" : "gestore";
      // chi chiede è scritto dall'altra parte: il nome del giocatore, o quello della struttura
      const who = cleanText(str(p.counterpartName), recipientRole === "player" ? PLACE_MAX : NAME_MAX);
      const spelled = spellCode(codeOf(p));
      const fieldName = cleanText(str(p.fieldName), PLACE_MAX);
      const newField = cleanText(movedField(p), PLACE_MAX);
      const toSlot = formatSlot(date(p.toStartAt), date(p.toEndAt));
      let opening: string;
      if (recipientRole === "player") {
        const callee = cleanText(str(p.calleeName), NAME_MAX);
        const price = priceChange(p, true);
        const sentence = [
          `${who || "La struttura"} chiede di spostare la tua partita${slot ? ` da ${slot}` : ""}${toSlot ? ` a ${toSlot}` : ""}${newField ? `, ${/^campo\b/i.test(newField) ? `sul ${newField}` : `sul campo ${newField}`}` : ""}.`,
          price ? `Il prezzo diventa ${price}.` : "",
          // Trello #111: con `cancel` la chiamata avvisa che un rifiuto annulla la prenotazione
          p.onDecline === "cancel" ? "Se non accetti, la prenotazione viene annullata. Ti va bene lo spostamento?" : "Ti va bene?",
        ]
          .filter(Boolean)
          .join(" ");
        opening = `Buongiorno${callee ? ` ${callee}` : ""}, sono ${b.agentNameMid}, l'assistente virtuale di ${b.serviceName}. ${sentence}`;
      } else {
        const what = [spelled ? `la prenotazione ${spelled}` : "la prenotazione", fieldName].filter(Boolean).join(", ");
        const move = [slot && `da ${slot}`, toSlot && `a ${toSlot}`].filter(Boolean).join(" ");
        opening = `${introLine(b)} ${who || "Un giocatore"} chiede di spostare ${what}${move ? `, ${move}` : ""}. Va bene?`;
      }
      return {
        title: "Richiesta di spostamento",
        text: `Chiamata per una richiesta di spostamento: ${[codeOf(p), place, toSlot].filter(Boolean).join(" · ")}`.trim(),
        buttons: [],
        voiceVariables: {
          ...baseVoiceVariables("move_request", b),
          opening_line: opening,
          booking_code: spelled,
          field_name: fieldName,
          structure_name: cleanText(str(p.structureName), PLACE_MAX),
          slot,
          player_name: recipientRole === "player" ? "" : who,
          callee_role: recipientRole,
          callee_name: cleanText(str(p.calleeName), NAME_MAX),
          counterpart_name: who,
          new_slot: toSlot,
          new_field_name: newField,
        },
      };
    }
    case "player.move_result": {
      const code = codeOf(p);
      const outcome = str(p.outcome);
      const c = code ? ` ${code}` : "";
      const stays = slot ? `La partita resta ${slot}.` : "La partita resta com'è.";
      // la proposta della struttura chiusa senza una risposta del giocatore (ritirata, nuovo orario occupato, scaduta)
      if (p.requestedBy === "gestore") {
        const [text, esito] =
          outcome === "withdrawn"
            ? [`La struttura ha ritirato la proposta di spostamento${c}. Non cambia niente: ${lowerFirst(stays)}`, "ritirata dalla struttura"]
            : outcome === "unavailable"
              ? [`Lo spostamento${c} è saltato: il nuovo orario non è più libero. ${stays}`, "non più possibile"]
              : [`La proposta di spostamento${c} è scaduta senza una risposta. ${stays}`, "scaduta senza risposta"];
        return {
          title: "Esito dello spostamento",
          text: text.replace(/\s+/g, " "),
          buttons: [],
          voiceVariables: {},
          waTemplate: { key: "moveResult", bodyParams: [code, esito, place, slot].map(param), quickReplies: [] },
        };
      }
      const text =
        outcome === "accepted"
          ? `La struttura ha detto sì: partita${c} spostata. Ora giochi ${[slot, place].filter(Boolean).join(", ")}.`
          : outcome === "expired"
            ? `La struttura non ha risposto alla richiesta di spostamento${c}. ${stays}`
            : `La struttura ha detto no allo spostamento${c}, mi dispiace. ${stays}`;
      const esito = outcome === "accepted" ? "accettata" : outcome === "expired" ? "scaduta senza risposta" : "rifiutata";
      return {
        title: "Esito dello spostamento",
        text: text.replace(/\s+/g, " "),
        buttons: [],
        voiceVariables: {},
        // template `esito_spostamento` (Utility, senza bottoni): codice, esito, campo, orario della prenotazione
        waTemplate: { key: "moveResult", bodyParams: [code, esito, place, slot].map(param), quickReplies: [] },
      };
    }
    case "player.trial_ended": {
      const movedTo = p.movedFromWhatsApp === true ? (p.newPrimary === "telegram" ? "telegram" : "pwa") : null;
      const r = planCopy(b).playerTrialEnded(movedTo);
      // template `player_trial_ended` (Utility, senza bottoni): nome, servizio, nuovo canale («su Telegram» / «nell'app»), link al piano
      const via = movedTo === "telegram" ? "su Telegram" : "nell'app";
      const planUrl = `${env.WEB_BASE_URL.replace(/\/$/, "")}/account/piano`;
      return {
        title: r.title,
        text: r.text,
        buttons: [],
        voiceVariables: {},
        waTemplate: { key: "trialEnded", bodyParams: [str(p.firstName), b.serviceName, via, planUrl].map(param), quickReplies: [] },
      };
    }
    case "gestore.trial_ending": {
      const r = planCopy(b).gestoreTrialEnding(b.serviceName, typeof p.daysLeft === "number" ? p.daysLeft : 3);
      return { title: r.title, text: r.text, buttons: [], voiceVariables: {} };
    }
    case "gestore.trial_expired": {
      const r = planCopy(b).gestoreTrialExpired(b.serviceName);
      return { title: r.title, text: r.text, buttons: [], voiceVariables: {} };
    }
    case "player.payment_failed":
    case "gestore.payment_failed": {
      const c = planCopy(b);
      const r = kind === "player.payment_failed" ? c.paymentFailedPlayer() : c.paymentFailedGestore();
      return { title: r.title, text: r.text, buttons: [], voiceVariables: {} };
    }
    case "player.subscription_ended": {
      const movedTo = p.movedFromWhatsApp === true ? (p.newPrimary === "telegram" ? "telegram" : "pwa") : null;
      const r = planCopy(b).subEndedPlayer(movedTo);
      return { title: r.title, text: r.text, buttons: [], voiceVariables: {} };
    }
    case "gestore.subscription_ended": {
      const r = planCopy(b).subEndedGestore();
      return { title: r.title, text: r.text, buttons: [], voiceVariables: {} };
    }
    case "player.price_change":
    case "gestore.price_change": {
      const c = planCopy(b);
      const args = [str(p.date) ?? "", str(p.oldPrice) ?? "", str(p.newPrice) ?? ""] as const;
      const r = kind === "player.price_change" ? c.priceChangePlayer(...args) : c.priceChangeGestore(...args);
      return { title: r.title, text: r.text, buttons: [], voiceVariables: {} };
    }
    case "gestore.conflict_ack":
      return {
        title: "Segnalazione ricevuta",
        text: (p.stage === "cancelled" ? `Prenotazione annullata ${codeOf(p)}. ${b.agentName} avvisa il giocatore.` : `Segnalazione ricevuta ${codeOf(p)}. ${b.agentName} avvisa il giocatore.`).replace(/\s+/g, " "),
        buttons: [],
        voiceVariables: {},
      };
  }
}
