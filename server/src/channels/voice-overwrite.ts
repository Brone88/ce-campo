/**
 * Prenotazioni sovrascritte, parlate al telefono (Trello #103, D43): i testi di V1-V7 stanno tutti qui.
 * Mai codice, nome o telefono del giocatore: una prenotazione si nomina solo con campo, giorno e orario (come `find-booking`, #101).
 * V1-V7 approvati; si cambiano solo qui.
 */
import { brand } from "../config/env";
import { spoken } from "./voice-calendar";
import type { VoiceContext } from "./voice-context";

export interface SpokenBooking {
  fieldName: string;
  startAt: Date;
  endAt: Date;
}

/** Al massimo 3 prenotazioni a voce, poi «e altre k». */
const MAX_SPOKEN = 3;

const dayOf = (d: Date, tz: string) => {
  const label = new Intl.DateTimeFormat("it-IT", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(d);
  return label;
};

/** B: «{campo}, {giorno} dalle 19 alle 20:30». */
export const spokenBooking = (b: SpokenBooking, tz: string): string => `${b.fieldName}, ${dayOf(b.startAt, tz)} dalle ${spoken(b.startAt, tz)} alle ${spoken(b.endAt, tz, true)}`;

/** «giovedì 7 gennaio» nel fuso della struttura. */
export const spokenDayOf = (d: Date, tz: string): string => dayOf(d, tz);
/** «giovedì 7 gennaio dalle 21 alle 22:30». */
export const spokenSlot = (start: Date, end: Date, tz: string): string => `${dayOf(start, tz)} dalle ${spoken(start, tz)} alle ${spoken(end, tz, true)}`;

/** Periodo a voce: stesso giorno «giovedì 17 dicembre dalle 14 alle 15:30», giorni diversi «da giovedì 17 dicembre alle 14 a venerdì 18 dicembre alle 20». */
export const spokenPeriod = (start: Date, end: Date, tz: string): string =>
  dayOf(start, tz) === dayOf(end, tz) ? spokenSlot(start, end, tz) : `da ${dayOf(start, tz)} alle ${spoken(start, tz)} a ${dayOf(end, tz)} alle ${spoken(end, tz, true)}`;

const agent = () => brand.agentNameMid;

/** Risposta a una richiesta di spostamento del giocatore fuori dalla chiamata di spostamento (Trello #136). */
export const VOICE_MOVE_ANSWER = {
  none: "Non ci sono richieste di spostamento in attesa di una tua risposta.",
  /** Più richieste: fino a 3 a voce («campo, giorno dalle … alle …»), oltre si chiede giorno e orario. */
  several: (items: string[]): string =>
    items.length > MAX_SPOKEN
      ? `Ci sono ${items.length} richieste di spostamento in attesa. Dimmi il giorno e l'orario della prenotazione.`
      : `Ci sono ${items.length} richieste di spostamento in attesa: ${items.join("; ")}. Di quale parli?`,
  /** Domanda prima di accettare: mai codice, nome o telefono del giocatore. */
  confirm: (current: string, newSlot: string, newField?: string): string =>
    `Il giocatore chiede di spostare la prenotazione: ${current}. Nuovo orario: ${newSlot}${newField ? `, su ${newField}` : ""}. Se accetti la sposto subito. Confermi?`,
  /** Rifiuto senza prenotazione scelta né giorno: si rilegge la richiesta prima di rifiutare. */
  confirmDecline: (current: string, newSlot: string, newField?: string): string =>
    `Il giocatore chiede di spostare la prenotazione: ${current}. Nuovo orario: ${newSlot}${newField ? `, su ${newField}` : ""}. Se rifiuti la prenotazione resta com'è. Confermi il rifiuto?`,
  /** La prenotazione scelta non ha richieste di spostamento; `others` = altre richieste in attesa (fino a 3, «campo, giorno dalle … alle … → nuovo orario»). */
  noneForSelected: (others: string[]): string =>
    others.length === 0
      ? "Per questa prenotazione non c'è nessuna richiesta di spostamento in attesa."
      : `Per questa prenotazione non c'è nessuna richiesta di spostamento in attesa. In attesa ci sono: ${others.slice(0, MAX_SPOKEN).join("; ")}. A quale rispondi? Dimmi il giorno e l'orario.`,
} as const;

export const VOICE_OVERWRITE = {
  /** V1 (e V2 con «Le prenotazioni sono cambiate. » davanti): la domanda di conferma. */
  question(list: SpokenBooking[], tz: string, changed = false): string {
    const items = list.slice(0, MAX_SPOKEN).map((b) => spokenBooking(b, tz));
    if (list.length > MAX_SPOKEN) items.push(`e altre ${list.length - MAX_SPOKEN}`);
    const one = list.length === 1;
    const body = one
      ? `In quell'orario c'è una prenotazione: ${items[0]}. Se confermi la annullo e ${agent()} avvisa il giocatore. Confermi?`
      : `In quell'orario ci sono ${list.length} prenotazioni: ${items.join("; ")}. Se confermi le annullo e ${agent()} avvisa i giocatori. Confermi?`;
    return changed ? `Le prenotazioni sono cambiate. ${body}` : body;
  },
  /** V3: in coda alla frase di una scrittura che ha annullato le prenotazioni. */
  cancelledTail: (n: number) =>
    n === 1 ? ` In quell'orario c'era una prenotazione: ${agent()} avvisa il giocatore.` : ` In quell'orario c'erano ${n} prenotazioni: ${agent()} avvisa i giocatori.`,
  /** V4: l'intervallo non tocca lo slot della verifica. */
  badInterval: "Non ho capito l'orario. Da che ora a che ora è occupato?",
  /** V5: il gestore dice no (la frase la dice l'assistente, dal prompt). */
  declined: "Va bene, non cambio nulla.",
  partial: (what: string, n: number) =>
    n === 1 ? `Perfetto, ho segnato ${what}, tranne l'orario della prenotazione, che resta valida.` : `Perfetto, ho segnato ${what}, tranne gli orari delle prenotazioni, che restano valide.`,
  partialCheck: (n: number) => (n === 1 ? "Risposta registrata. La prenotazione resta valida." : "Risposta registrata. Le prenotazioni restano valide."),
  nothingLeft: (n: number) =>
    `${n === 1 ? "Tolto l'orario della prenotazione non resta nulla da registrare." : "Tolti gli orari delle prenotazioni non resta nulla da registrare."} Confermi l'annullamento?`,
};

/** «Segna disponibile» al telefono (Trello #103, fase 4): la prima chiamata non scrive mai, chiede sempre conferma. */
export const VOICE_OPEN = {
  /** Nessuna prenotazione da annullare: `what` = «{campo} {slot}». Con prenotazioni la domanda e' V1/V2. */
  question: (what: string) => `Segno disponibile ${what}: ${agent()} può prenotarlo subito, senza chiederti conferma. Confermi?`,
  done: (field: string, slot: string) => `Perfetto, ho segnato ${field} disponibile ${slot}.`,
  none: "Nessun orario da segnare disponibile.",
  noGrid: "Quell'orario è fuori dagli orari di gioco della struttura. Da che ora a che ora è disponibile?",
  /** Gli orari si segnano alla mezz'ora (Trello #123). */
  notHalfHour: "Posso segnare solo orari che iniziano e finiscono all'ora esatta o alla mezza, per esempio dalle 18 alle 19 e 30. Da che ora a che ora è disponibile?",
  failed: "Non riesco a segnare disponibile questo orario.",
  // --- ricorrenza settimanale (Trello #136): non sovrascrive mai, salta le mezz'ore chiuse, occupate o prenotate ---
  /** `weekdays` = «giovedì» o «martedì e giovedì»; `until` = «31 marzo». */
  recurringQuestion: (field: string, weekdays: string, from: string, to: string, until: string, skipped = 0) =>
    `Ogni ${weekdays} dalle ${from} alle ${to}, ${field}, fino al ${until}: ${agent()} lo prenota subito, senza chiederti conferma.${
      skipped > 0 ? " Salto gli orari già occupati o chiusi." : ""
    } Confermi?`,
  recurringDone: (field: string, weekdays: string, from: string, to: string, until: string, skipped = 0) =>
    `Perfetto, ho segnato ${field} disponibile ogni ${weekdays} dalle ${from} alle ${to}, fino al ${until}.${
      skipped > 0 ? " Ho saltato gli orari già occupati o chiusi." : ""
    }`,
  /** Manca la data di fine. */
  missingEnd: "Fino a quando? Dimmi una data, per esempio fino a fine marzo.",
  /** La data di fine è prima dell'inizio o già passata. */
  endInPast: "Quella data è già passata. Fino a quando lo segno disponibile?",
  /** Oltre 400 giorni: `max` = «20 gennaio 2028». */
  periodTooLong: (max: string) => `Posso arrivare al massimo fino al ${max}. Fino a quando lo segno disponibile?`,
  /** Tutte le mezz'ore sono già disponibili, occupate o chiuse. */
  recurringNone: "In quei giorni non c'è nessun orario da segnare disponibile: sono già disponibili, occupati o chiusi.",
};

/** Al massimo 3 voci a voce, separate da «;» (come V1). */
const upTo3 = (items: string[]) => items.slice(0, MAX_SPOKEN).join("; ");

/** Liberare un'occupazione o riaprire una chiusura al telefono (Trello #136). */
export const VOICE_RELEASE = {
  /** Un solo evento: `what` = «{campo}, {giorno} dalle … alle …». */
  questionOne: (what: string, closed: boolean) => `${closed ? "Riapro" : "Libero"} ${what}: torna disponibile e ${agent()} può prenotarlo subito. Confermi?`,
  /** Chiusura di tutta la struttura: `when` = «sabato 9 gennaio» o «sabato 9 gennaio dalle 18 alle 23». */
  questionStructure: (when: string) => `Riapro tutta la struttura ${when}: i campi tornano disponibili e ${agent()} può prenotarli subito. Confermi?`,
  /** Ricorrenza da una data in poi: `what` = «{campo}, ogni giovedì dalle 21 alle 22:30»; `fromDay` = «giovedì 7 gennaio». */
  questionSeries: (what: string, fromDay: string, closed: boolean) =>
    `${closed ? "Riapro" : "Libero"} ${what}, da ${fromDay} in poi: quegli orari tornano disponibili e ${agent()} può prenotarli subito. Le date prima restano come sono. Confermi?`,
  /** L'evento fa parte di una ricorrenza e il gestore non ha detto se una o tutte. */
  oneOrSeries: (day: string) => `Si ripete ogni settimana. Libero solo ${day} o anche tutte le date dopo?`,
  /** Più eventi possibili (fino a 3): ogni opzione «{campo}, {giorno} dalle … alle …». */
  which: (options: string[]) => `Ho più di un orario occupato o chiuso: ${upTo3(options)}. Quale intendi?`,
  /** Più di 3. */
  tooMany: (n: number) => `Ci sono ${n} orari occupati o chiusi. Dimmi il campo e l'orario.`,
  none: "Non trovo orari occupati o chiusi da liberare. Vuoi controllare un altro giorno?",
  doneOne: (what: string) => `Perfetto, ${what} è di nuovo disponibile.`,
  doneStructure: (when: string) => `Perfetto, la struttura è di nuovo disponibile ${when}.`,
  doneSeries: (what: string, fromDay: string) => `Perfetto, ho liberato ${what}, da ${fromDay} in poi.`,
  failed: "Non riesco a liberare questo orario.",
};

/** Avvisi della struttura al telefono (Trello #136): li vede chi cerca e chi ha prenotato. */
export const VOICE_NOTICE = {
  /** `target` = «Campo B» oppure «tutta la struttura». */
  addQuestion: (text: string, target: string, period?: string) => `Pubblico questo avviso per ${target}${period ? `, ${period}` : ""}: «${text}». Lo vede chi cerca un campo e chi ha già prenotato. Confermi?`,
  addDone: (target: string) => `Perfetto, l'avviso per ${target} è pubblicato. Quando è risolto dimmelo e lo tolgo.`,
  /** Più campi e il gestore non ha detto a cosa si riferisce. */
  whichTarget: "L'avviso vale per un solo campo o per tutta la struttura?",
  removeQuestion: (text: string, target: string) => `Tolgo l'avviso per ${target}: «${text}». Confermi?`,
  removeDone: "Perfetto, ho tolto l'avviso.",
  /** Più avvisi attivi (fino a 3): ogni opzione «{campo o "tutta la struttura"}: {testo}». */
  which: (options: string[]) => `Ci sono più avvisi: ${upTo3(options)}. Quale tolgo?`,
  none: "In questo momento non ci sono avvisi pubblicati.",
  tooShort: "Non ho capito il testo dell'avviso. Cosa devo scrivere?",
  tooLong: "L'avviso è troppo lungo. Dimmelo in una frase breve.",
  badPeriod: "Non ho capito il periodo dell'avviso. Dimmi da che ora a che ora, e il giorno.",
  pastPeriod: "Quel periodo è già passato. Per quando vale l'avviso?",
  /** Lo stesso testo è già pubblicato su quel campo o sulla struttura. */
  duplicate: "Questo avviso è già pubblicato.",
  failed: "Non riesco a salvare l'avviso.",
};

/** Il gestore chiede al giocatore di spostare una prenotazione (Trello #136). */
export const VOICE_MOVE = {
  /** Come `report-conflict` senza prenotazione scelta. */
  needBooking: "Prima devo trovare la prenotazione. Di che giorno parli?",
  missingSlot: "A che giorno e a che ora la vuoi spostare?",
  /** Non si sceglie mai al posto del gestore. */
  onDecline: "E se il giocatore rifiuta: la prenotazione resta com'è o la annullo?",
  /** `booking` = «{campo}, {giorno} dalle … alle …»; `newSlot` = «{giorno} dalle … alle …». */
  question: (booking: string, newSlot: string, newField: string | null, onDecline: "keep" | "cancel") =>
    `Chiedo al giocatore di spostare la prenotazione: ${booking}. Nuovo orario: ${newSlot}${newField ? `, su ${newField}` : ""}. Se rifiuta, ${
      onDecline === "cancel" ? "la prenotazione viene annullata" : "la prenotazione resta com'è"
    }. Confermi?`,
  sent: `Ho inviato la richiesta al giocatore. La prenotazione non cambia finché non risponde: appena lo fa, ${agent()} ti avvisa.`,
  inPast: "Quell'orario è già passato. A che giorno e a che ora la spostiamo?",
  notHalfHour: "Le partite iniziano all'ora esatta o alla mezza. A che ora la spostiamo?",
  /** L'inizio cade fuori dagli orari di apertura; `from`/`to` = «14» o «14:30», la chiusura a mezzanotte è «24». */
  outsideHours: (from: string, to: string) => `Quell'orario è fuori dagli orari di apertura della struttura: le partite devono iniziare tra le ${from} e le ${to}. A che ora la spostiamo?`,
  sameSlot: "È lo stesso orario di adesso. A che giorno e a che ora la spostiamo?",
  /** Il nuovo orario non è libero su quel campo. */
  slotTaken: "In quell'orario il campo non è libero. Vuoi provare un altro orario?",
  alreadyPending: "Per questa prenotazione c'è già una richiesta di spostamento in attesa di risposta: non ne invio un'altra.",
  /** Campo non valido: `fields` = i campi dello stesso formato della stessa struttura. */
  invalidField: (fields: string[]) =>
    fields.length > 0
      ? `Su quel campo non posso spostarla: serve un campo dello stesso tipo. Puoi scegliere tra: ${fields.join(", ")}. Quale?`
      : "Su quel campo non posso spostarla: non ci sono altri campi dello stesso tipo. La lascio sullo stesso campo?",
  notActive: "Questa prenotazione non è più attiva: non posso chiedere di spostarla.",
  noPlayer: "Per questa prenotazione non ho un giocatore a cui chiederlo: non posso inviare la richiesta.",
  failed: "Non riesco a inviare la richiesta di spostamento.",
};

/** Risposta a un'altra verifica in attesa, diversa da quella della chiamata (Trello #136). */
export const VOICE_PENDING_CHECK = {
  /** Più verifiche per quel giorno e quell'orario (fino a 3): ogni opzione «{formato} dalle … alle …». */
  which: (day: string, options: string[]) => `Per ${day} ho più richieste in attesa: ${upTo3(options)}. Di quale parli?`,
  /** Nessuna per quel giorno e orario, ma altre in attesa (fino a 3): «{formato}, {giorno} dalle … alle …». */
  noneThere: (options: string[]) => `Per quel giorno e quell'orario non ho richieste in attesa. In attesa ci sono: ${upTo3(options)}. Parli di una di queste?`,
  /** Più verifiche con lo stesso orario: ogni opzione «calcio a N al/alla {struttura}»; si dice formato o campo. */
  whichSame: (day: string, options: string[]) => `Per ${day} a quell'orario ho più richieste in attesa: ${upTo3(options)}. Dimmi il formato o il campo.`,
  /** I filtri formato/campo non lasciano nessuna verifica: si elencano quelle di quell'orario. */
  noMatch: (options: string[]) => `Nessuna richiesta in attesa corrisponde a quel formato o campo. A quell'orario ci sono: ${upTo3(options)}. Dimmi il formato o il campo giusto.`,
  none: "Non ci sono altre richieste di disponibilità in attesa di una tua risposta.",
  /** È la verifica di questa chiamata: si risponde con record_structure_response. */
  sameAsCall: "È la richiesta di questa chiamata: dimmi pure se il campo è libero.",
  /** Nel frattempo ha già avuto risposta o è scaduta. */
  notPending: "Quella richiesta non è più in attesa: non serve più rispondere.",
  /** Prima di scrivere la risposta a un'altra verifica si ripete al gestore cosa si sta per rispondere: `what` = «calcio a 5 giovedì 7 gennaio dalle 21 alle 22:30». */
  confirmAvailable: (what: string) => `Rispondo che ${what} è libero. Confermi?`,
  confirmUnavailable: (what: string) => `Rispondo che ${what} non è libero. Confermi?`,
};

/** La domanda di conferma vale 10 minuti (come la prenotazione scelta con `find-booking`). */
export const OVERWRITE_TTL_MS = 10 * 60_000;

/** L'elenco in attesa di risposta, solo se e' per gli stessi dati (stessa chiave) e fresco. */
export type PendingSlot = "pendingOverwrite" | "pendingCheckOverwrite";
export function pendingOverwriteFor(
  ctx: VoiceContext | null,
  key: string,
  slot: PendingSlot = "pendingOverwrite",
): { token: string; at: string; bookings?: number; reason?: "closure" | "other" | "maintenance"; note?: string } | null {
  const p = ctx?.[slot];
  if (!p || p.key !== key || !p.at || Date.now() - new Date(p.at).getTime() > OVERWRITE_TTL_MS) return null;
  return {
    token: p.token,
    at: p.at,
    ...(p.bookings !== undefined ? { bookings: p.bookings } : {}),
    ...(p.reason ? { reason: p.reason } : {}),
    ...(p.note ? { note: p.note } : {}),
  };
}

/** `true`/`false` anche come testo; assente = false; qualsiasi altra cosa e' un parametro non valido (undefined). */
export function flagOf(v: unknown): boolean | undefined {
  if (v == null || v === "") return false;
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}
