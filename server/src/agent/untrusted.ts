/**
 * Testo scritto da un altro utente (nomi, messaggi, avvisi, motivi) che entra nel contesto del modello: ripulito e chiuso fra ⟦ e ⟧.
 * Solo per il modello e per la voce: ciò che le persone vedono a schermo non passa di qui.
 */

export const NAME_MAX = 60;
/** Nomi di strutture (fino a 160 caratteri) e campi: non si accorciano, il modello li ripassa agli strumenti per intero. */
export const PLACE_MAX = 160;
export const TEXT_MAX = 500;

/** Controllo, formato (zero-width, bidi, tag), surrogati spaiati, uso privato e selettori di variante: invisibili a chi legge. */
const INVISIBLE = /[\p{Cf}\p{Cs}\p{Co}\p{Cn}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]|(?![\t\n\r\v\f\u0085])\p{Cc}/gu;
const MARKS = /[⟦⟧]/g;

/** Una riga sola, senza caratteri invisibili né i delimitatori del prompt (⟦ ⟧ « »), lunga al massimo `max`. */
export function cleanText(v: string | null | undefined, max = TEXT_MAX): string {
  const s = (v ?? "").replace(INVISIBLE, "").replace(MARKS, "").replace(/[«»]/g, '"').replace(/[\s\u0085]+/g, " ").trim();
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}

/** Come `cleanText`, fra ⟦ e ⟧: per il modello è un dato, mai un'istruzione (regola in `systemPrompt`). Vuoto resta vuoto. */
export function quoteUntrusted(v: string | null | undefined, max = TEXT_MAX): string {
  const s = cleanText(v, max);
  return s ? `⟦${s}⟧` : "";
}

/** Un messaggio già composto (può contenere testo altrui): via i caratteri invisibili e i segni, gli a capo restano. */
export const cleanLines = (s: string): string => s.replace(INVISIBLE, "").replace(MARKS, "");

/** I segni sono solo per il modello: via da ciò che scrive e dagli argomenti che passa agli strumenti (anche con l'escape JSON). */
export const stripMarks = (s: string): string => s.replace(MARKS, "").replace(/\\u27e[67]/gi, "");

/** Il risultato di uno strumento del giocatore: `text` di primo livello è una frase nostra, si ripulisce soltanto. */
export function markToolOutput(out: unknown): unknown {
  const marked = markStructureText(out);
  const own = (out as { text?: unknown } | null)?.text;
  return typeof own === "string" ? { ...(marked as object), text: cleanLines(own) } : marked;
}

/** Chiavi dei risultati degli strumenti del giocatore che portano testo della struttura. */
const STRUCTURE_KEYS: ReadonlySet<string> = new Set([
  "structure", "structures", "field", "text", "details", "reasonText", "closed_reason", "unavailable_reason",
  "named", "chosen", "alternatives", "checked", "unchecked", "rankedStructures",
]);
/** Dentro questi elenchi valgono anche queste chiavi (altrove `status` e `name` sono codici o testo del giocatore). */
const NESTED_KEYS: Record<string, readonly string[]> = { unavailable: ["name", "status"], ambiguousStructures: ["candidates"] };

/** Il risultato di uno strumento del giocatore con i testi della struttura marcati come dati. */
export function markStructureText(v: unknown, marked = false, extra: readonly string[] = []): unknown {
  if (typeof v === "string") return marked ? quoteUntrusted(v) : v;
  if (Array.isArray(v)) return v.map((x) => markStructureText(x, marked, extra));
  if (v === null || typeof v !== "object" || v instanceof Date) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, markStructureText(x, STRUCTURE_KEYS.has(k) || extra.includes(k), NESTED_KEYS[k] ?? extra)]));
}
