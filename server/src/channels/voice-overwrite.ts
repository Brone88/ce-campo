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

const agent = () => brand.agentNameMid;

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
};

/** La domanda di conferma vale 10 minuti (come la prenotazione scelta con `find-booking`). */
export const OVERWRITE_TTL_MS = 10 * 60_000;

/** L'elenco in attesa di risposta, solo se e' per gli stessi dati (stessa chiave) e fresco. */
export function pendingOverwriteFor(
  ctx: VoiceContext | null,
  key: string,
): { token: string; at: string; bookings?: number; reason?: "closure" | "other" | "maintenance"; note?: string } | null {
  const p = ctx?.pendingOverwrite;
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
