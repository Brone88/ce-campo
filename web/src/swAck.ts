/**
 * Conferma di ricezione di una push (#113), separata da sw.ts per poterla provare: `fetch` è passato da fuori.
 * Il server manda `ackUrl` (assoluto, con un token) per le verifiche e le richieste di spostamento; il service worker lo
 * chiama solo DOPO che la notifica è stata mostrata (se non si mostra, non si conferma: il server ripiega sul canale principale).
 * Richiesta CORS «semplice»: POST senza corpo né intestazioni proprie, niente preflight; un tentativo in più dopo ~2 s
 * su errore di rete o risposta non 2xx. Non rifiuta mai.
 */
export interface AckData {
  ackUrl?: unknown;
}

export interface AckInit {
  method: "POST";
  credentials: "omit";
  keepalive: true;
  mode: "cors";
  signal?: AbortSignal;
}
export type AckFetch = (url: string, init: AckInit) => Promise<{ ok?: boolean } | unknown>;

export const ACK_TIMEOUT_MS = 10_000;
export const ACK_RETRY_MS = 2_000;

/** Solo https (http solo per localhost, in sviluppo). */
export function isAckUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function ackPush(data: AckData, doFetch: AckFetch, wait: (ms: number) => Promise<void> = sleep): Promise<void> {
  if (!isAckUrl(data.ackUrl)) return;
  const url = data.ackUrl;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await wait(ACK_RETRY_MS);
    try {
      const init: AckInit = { method: "POST", credentials: "omit", keepalive: true, mode: "cors" };
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") init.signal = AbortSignal.timeout(ACK_TIMEOUT_MS);
      const res = (await doFetch(url, init)) as { ok?: boolean } | undefined;
      if (res?.ok !== false) return;
    } catch {
      /* si riprova una volta */
    }
  }
}

/** Il payload di una push: sempre un oggetto, anche se il JSON è `null` o un valore semplice. */
export function pushData(read: () => unknown, text: () => string | undefined): Record<string, unknown> {
  try {
    const v = read();
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    return {};
  } catch {
    return { body: text() };
  }
}

/** Mostra la notifica e solo a notifica mostrata conferma; se `show` rifiuta, nessuna conferma. */
export async function showThenAck(data: AckData, show: () => Promise<unknown>, doFetch: AckFetch, wait?: (ms: number) => Promise<void>): Promise<void> {
  await show();
  await ackPush(data, doFetch, wait);
}
