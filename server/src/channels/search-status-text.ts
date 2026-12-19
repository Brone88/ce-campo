/**
 * Testo del messaggio di stato di una ricerca su Telegram (D70): intestazione e una riga per struttura.
 * Funzione pura sulla vista della ricerca; gli stessi testi si ricalcolano a ogni cambio.
 */
import { dayLabel, hhmm } from "../agent/format";
import { sportLabel } from "../agent/widgets";
import { ACTIVE_SEARCH } from "../domain/slots";
import type { SearchView } from "../domain/search";

type View = SearchView;
type Option = View["options"][number];

/** Oltre questo limite si taglia su righe intere (Telegram accetta 4096, sendMessage spezza gia' a 4000). */
const MAX_LEN = 4000;

function progressLine(o: Option): string {
  const p = o.progress;
  switch (p?.step) {
    case "sending":
      return `⏳ ${o.structureName} · Invio della richiesta…`;
    case "sent":
      return `💬 ${o.structureName} · Messaggio inviato, in attesa di risposta`;
    case "callScheduled":
      return `📞 ${o.structureName} · Chiamata prevista alle ${p.at ? hhmm(new Date(p.at)) : "—"}`;
    case "calling":
      return `📞 ${o.structureName} · Tentativo di chiamata n. ${p.attempt ?? 1}`;
    case "noAnswerRetry":
      return `🔁 ${o.structureName} · Nessuna risposta, nuovo tentativo alle ${p.at ? hhmm(new Date(p.at)) : "—"}`;
    case "choosingField":
      return `⏳ ${o.structureName} · Campo libero, in attesa di sapere quale`;
    default:
      return `⏳ ${o.structureName} · Verifica in corso`;
  }
}

function optionLine(o: Option, closedSearch: boolean): string {
  const field = o.fieldName ?? sportLabel(o.footballType);
  switch (o.state) {
    case "pending":
      // una ricerca chiusa senza disponibilita' non ha piu' verifiche in corso
      return closedSearch ? `❌ ${o.structureName} · Non disponibile` : progressLine(o);
    case "available":
      return `🟢 ${o.structureName} · ${field} disponibile, non riservato${o.alternativeTo ? ` · orario proposto: ${hhmm(o.startAt)}` : ""}`;
    case "booked":
      return `✅ ${o.structureName} · ${field} prenotato`;
    case "lost":
      return `❌ ${o.structureName} · Assegnato ad altri`;
    case "external":
      return o.unavailableReason ? `❌ ${o.structureName} · Non disponibile · ${o.unavailableReason}` : `❌ ${o.structureName} · Già occupato`;
    case "declined":
      return `➖ ${o.structureName} · Rifiutato da te`;
    default:
      if (o.outcome === "closed") return `🚫 ${o.structureName} · Chiuso${o.closedReason ? ` · ${o.closedReason}` : ""}`;
      if (o.unavailableReason) return `❌ ${o.structureName} · Non disponibile · ${o.unavailableReason}`;
      if (o.outcome === "noAnswer") return `📵 ${o.structureName} · Nessuna risposta`;
      return `❌ ${o.structureName} · Non disponibile`;
  }
}

export function searchStatusText(s: View): { text: string; final: boolean } {
  const final = !(ACTIVE_SEARCH as readonly string[]).includes(s.status);
  const booked = s.options.find((o) => o.state === "booked");
  const when = (d: Date) => `${dayLabel(d)} · ${hhmm(d)}`;
  let head: string;
  let rows = s.options;
  if (s.status === "COMPLETED") {
    head = `✅ Prenotazione effettuata · ${when((booked ?? s).startAt)}`;
    if (booked) rows = [booked];
  } else if (s.status === "CANCELLED") {
    head = `⏹ Ricerca interrotta · ${when(s.startAt)}`;
    rows = [];
  } else if (s.status === "NO_AVAILABILITY") head = `📭 Nessuna disponibilità · ${when(s.startAt)}`;
  else head = `🔎 Ricerca in corso · ${when(s.startAt)}`;
  const lines = rows.map((o) => optionLine(o, s.status === "NO_AVAILABILITY"));
  let text = [head, ...(lines.length ? ["", ...lines] : [])].join("\n");
  if (text.length > MAX_LEN) {
    const kept: string[] = [];
    let len = head.length + 2 + 1; // intestazione, riga vuota e «…» finale
    for (const l of lines) {
      if (len + l.length + 1 > MAX_LEN) break;
      kept.push(l);
      len += l.length + 1;
    }
    text = [head, "", ...kept, "…"].join("\n");
  }
  return { text, final };
}
