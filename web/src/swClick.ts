/**
 * Clic su una notifica push (#104), separato da sw.ts per poterlo provare: `clients`, timer e id sono passati da fuori.
 * Sceglie una finestra dell'app (meglio una del gestore visibile o con il focus), la porta in primo piano e le manda
 * l'indirizzo; se conferma entro `ACK_TIMEOUT_MS` ha aperto lei la pagina (nell'app, senza ricaricare). Senza conferma,
 * o senza finestre, il comportamento è quello di prima: si naviga la finestra o se ne apre una nuova.
 */
export const ACK_TIMEOUT_MS = 1500;

export interface ClickWindow {
  url: string;
  visibilityState?: string;
  focused?: boolean;
  focus: () => Promise<unknown>;
  postMessage: (message: unknown) => void;
  navigate?: (url: string) => Promise<unknown>;
}

export interface ClickDeps {
  origin: string;
  windows: () => Promise<ClickWindow[]>;
  openWindow: (url: string) => Promise<unknown>;
  /** Ascolta i messaggi che arrivano dalle pagine; restituisce l'annullamento. */
  listen: (fn: (data: unknown) => void) => () => void;
  newId: () => string;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/** Solo la stessa origine: qualsiasi altro indirizzo (o non valido) apre la home. */
export function sameOriginUrl(raw: string | undefined, origin: string): string {
  try {
    const u = new URL(raw ?? "/", origin);
    return u.origin === origin ? u.href : `${origin}/`;
  } catch {
    return `${origin}/`;
  }
}

function pathOf(url: string): string | null {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

/** Una pagina del gestore visibile o con il focus, poi una qualsiasi dell'app. */
export function pickWindow(all: ClickWindow[], origin: string): ClickWindow | undefined {
  const mine = all.filter((c) => {
    try {
      return new URL(c.url).origin === origin;
    } catch {
      return false;
    }
  });
  const gestore = (c: ClickWindow) => (pathOf(c.url) ?? "").startsWith("/gestore");
  return mine.find((c) => (c.visibilityState === "visible" || c.focused) && gestore(c)) ?? mine[0];
}

export async function handleNotificationClick(raw: string | undefined, deps: ClickDeps): Promise<void> {
  const url = sameOriginUrl(raw, deps.origin);
  const target = pickWindow(await deps.windows(), deps.origin);
  if (!target) {
    await deps.openWindow(url);
    return;
  }
  const id = deps.newId();
  // si ascolta prima di scrivere: la conferma può arrivare subito
  const acked = new Promise<boolean>((resolve) => {
    let stop: () => void = () => undefined;
    const done = (v: boolean) => {
      stop();
      deps.clearTimer(timer);
      resolve(v);
    };
    stop = deps.listen((data) => {
      const m = data as { type?: unknown; id?: unknown } | null;
      if (m?.type === "open-url-ack" && m.id === id) done(true);
    });
    const timer = deps.setTimer(() => done(false), ACK_TIMEOUT_MS);
  });
  try {
    await target.focus();
  } catch {
    /* il focus può essere rifiutato: la pagina si apre comunque */
  }
  target.postMessage({ type: "open-url", id, url });
  if (await acked) return;
  // vecchia pagina o nessun ascolto: come prima (una conferma tardiva ora non trova più l'ascoltatore)
  if (target.navigate) await target.navigate(url);
  else await deps.openWindow(url);
}
