/**
 * Cancello in codice per le due scritture che il modello del gestore fa senza conferma: la risposta a una verifica (`answer_check`) e il
 * rifiuto di uno spostamento (`answer_move_request` decline). Il nome e il messaggio di un giocatore arrivano allo stesso modello: un testo
 * malevolo non deve far rispondere a una verifica di cui il gestore non ha parlato. Non interpreta la risposta (quella resta al modello,
 * D43): controlla solo che il messaggio scritto possa riguardarla. Se non passa, il gestore vede la scheda coi pulsanti.
 */
import { norm } from "../domain/names";
import { addDays, isoWeekday, utcToLocal } from "../domain/time";
import { gestoreFields, playerMoveNotes, type pendingChecks } from "./queries";
import { BOOKING_FRESH_MS, hasNotice, isFresh } from "./state";
import type { TurnCtx } from "./turn";

type PendingCheck = Awaited<ReturnType<typeof pendingChecks>>[number];

const WEEKDAYS = ["lunedi", "martedi", "mercoledi", "giovedi", "venerdi", "sabato", "domenica"];
const CHECK_WORDS = /\b(verific\w*|controll\w*|liber\w*|occup\w*|disponibil\w*|chius\w*|chiud\w*|pien\w*|impegnat\w*|prenotat\w*|posto)\b/;
const REFUSAL = /\b(no|non|nemmeno|neanche|rifiut\w*|declin\w*|impossibil\w*|niente|neg\w*|purtroppo|spiace|lasci\w*|rest\w*|tien\w*|annull\w*)\b/;
const ANSWER = /^(si|no|ok|okay|certo|confermo|va bene|perfetto)\b/;

/** Il messaggio nomina il giorno o l'ora di quello slot (ora italiana). */
function mentionsSlot(text: string, s: { startAt: Date; endAt: Date }, now: Date): boolean {
  const a = utcToLocal(s.startAt);
  const b = utcToLocal(s.endAt);
  const has = (w: string) => new RegExp(`\\b${w}\\b`).test(text);
  if (has(WEEKDAYS[isoWeekday(a) - 1]!)) return true;
  const today = utcToLocal(now);
  const sameDay = (n: number) => {
    const d = addDays(today, n);
    return d.year === a.year && d.month === a.month && d.day === a.day;
  };
  if (sameDay(0) && has("(oggi|stasera|stanotte|stamattina|pomeriggio)")) return true;
  if (sameDay(1) && has("domani")) return true;
  if (sameDay(2) && has("dopodomani")) return true;
  const numbers = new Set((text.match(/\b\d{1,2}\b/g) ?? []).map(Number));
  return [a.day, a.hour, b.hour, a.hour % 12, b.hour % 12].some((n) => numbers.has(n));
}

/** Una parola di almeno 3 lettere del nome compare nel messaggio, oppure il nome intero. */
const mentionsName = (text: string, name: string | null): boolean => {
  const n = norm(name ?? "");
  if (!n) return false;
  return ` ${text} `.includes(` ${n} `) || n.split(" ").some((w) => w.length >= 3 && w !== "campo" && ` ${text} `.includes(` ${w} `));
};

/** Il modello può registrare la risposta a questa verifica in questo turno? `pending`: le verifiche in attesa del gestore. */
export async function checkAnswerAllowed(t: TurnCtx, c: PendingCheck, pending: PendingCheck[]): Promise<boolean> {
  if (!t.userText) return false; // solo un messaggio scritto dal gestore in questo turno
  const scope = t.conv.scope;
  if (scope.lastNotice?.checkId === c.id) return true;
  const text = norm(t.userText);
  // scheda o selettore di questa verifica appena mostrati (le azioni silenziose di un avviso non hanno `group`), mai in questo stesso turno
  const shown = Object.values(scope.pending).filter((p) => p.group && String(p.args.checkId ?? "") === c.id && Date.parse(p.createdAt) < t.now.getTime());
  if (shown.some((p) => isFresh(p.createdAt, t.now, BOOKING_FRESH_MS))) return true;
  if (mentionsSlot(text, c, t.now) || mentionsName(text, c.structureName)) return true;
  const fields = (await gestoreFields(t.user.structureIds)).filter((f) => f.structureId === c.structureId && f.footballType === c.footballType);
  if (fields.some((f) => ` ${text} `.includes(` ${norm(f.name)} `))) return true;
  if (pending.length > 1 && shown.length === 0 && !hasNotice(scope, `check:${c.id}`)) return false;
  // nessun messaggio di un giocatore nel contesto: decide il modello, come sempre
  const notes = await playerMoveNotes(t.user.structureIds, t.now);
  if (!notes.written) return true;
  return CHECK_WORDS.test(text) || (!notes.waiting && ANSWER.test(text));
}

/** Il modello può rifiutare questa richiesta di spostamento? `pendingCount`: le richieste in attesa del gestore. */
export function moveDeclineAllowed(t: TurnCtx, b: { code: string; playerName: string | null; startAt: Date; endAt: Date }, requestId: string, pendingCount: number): boolean {
  if (!t.userText) return false;
  if (pendingCount === 1 || t.conv.scope.lastNotice?.requestId === requestId) return true;
  const text = norm(t.userText);
  return REFUSAL.test(text) || text.includes(norm(b.code)) || mentionsName(text, b.playerName) || mentionsSlot(text, b, t.now);
}
