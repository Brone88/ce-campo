/** Errore di un provider; `retryable` = solo errori tecnici (rete, 429, 5xx). */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly provider: string,
    public readonly retryable: boolean,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
