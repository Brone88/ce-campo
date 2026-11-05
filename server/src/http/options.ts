/** Opzioni di `createApp`: `env` e' congelato all'import, i test devono poter cambiare questi flag. */
export interface AppOptions {
  /** Limitatori di frequenza (disattivabili nei test). */
  rateLimit: boolean;
}

export const resolveOptions = (o: Partial<AppOptions> = {}): AppOptions => ({
  rateLimit: o.rateLimit ?? true,
});
