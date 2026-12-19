const tails = new Map<string, Promise<unknown>>();

/**
 * Serializza i turni della stessa PERSONA (coda per `personKey`, D76): la memoria del Joker è una sola, quindi due chat della stessa
 * persona non girano insieme. Mai un `enqueue` dentro un lavoro già in coda (attesa infinita): ciò che gira dentro un turno usa
 * le funzioni interne senza coda.
 */
export function enqueue<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const current = prev.catch(() => undefined).then(run);
  const settled = current.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, settled);
  void settled.then(() => {
    if (tails.get(key) === settled) tails.delete(key);
  });
  return current;
}
