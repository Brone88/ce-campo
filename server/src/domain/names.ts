/** Name matching shared by the voice tools and the chat agent. */

export const norm = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Nome detto a voce -> elementi della lista: prima il nome uguale (senza maiuscole, accenti e punteggiatura), poi quelli
 * che contengono quanto detto. Mai il verso opposto: «Campo 10» non è «Campo 1». Più di un risultato = ambiguo.
 */
export function matchByName<T extends { name: string }>(list: T[], spoken: string): T[] {
  const wanted = norm(spoken);
  if (!wanted) return [];
  const exact = list.filter((f) => norm(f.name) === wanted);
  if (exact.length > 0) return exact;
  return list.filter((f) => ` ${norm(f.name)} `.includes(` ${wanted} `));
}

const LEADING = /^(?:(?:al|allo|alla|all|ai|agli|alle|a|il|lo|la|l|i|gli|le|del|dello|della|dell|presso|da|dal|dalla|dall|dallo|dai|dagli|dalle|nel|nello|nella|nell|nei|negli|nelle|di|dei|degli|delle|sul|sullo|sulla|sull)(?:['’]\s*|\s+))+/i;

/** «all'Antistadio» -> «Antistadio»: toglie articoli e preposizioni in testa; se non resta nulla, il testo com'era. */
export function stripLeadingArticles(spoken: string): string {
  const rest = spoken.trim().replace(LEADING, "").trim();
  return rest || spoken.trim();
}
