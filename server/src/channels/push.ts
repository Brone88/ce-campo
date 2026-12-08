/**
 * Hook Web Push. L'implementazione reale (web-push, VAPID) e' in `http/push.ts`: qui un no-op finche'
 * VAPID_* non e' configurato, cosi' il dispatcher puo' chiamarlo sempre.
 * Sonda di presenza: `http/events.ts` registra `isVisible`, cosi' i canali non importano da `http/`.
 */
export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** Avviso da confermare (Trello #113): ogni dispositivo riceve un `ackUrl` firmato con cui il service worker conferma la ricezione. */
  ack?: { kind: "check" | "move"; id: string };
}
export type PushSender = (userId: string, payload: PushPayload) => Promise<void>;

let sender: PushSender | null = null;

/** Il task 5 registra qui il sender reale. */
export function setPushSender(s: PushSender | null) {
  sender = s;
}

/** true se c'e' un sender registrato (VAPID configurato o trasporto di test). */
export function hasPushSender(): boolean {
  return sender !== null;
}

export async function sendPush(userId: string, payload: PushPayload): Promise<void> {
  if (!sender) return;
  await sender(userId, payload);
}

let presenceProbe: ((userId: string) => boolean) | null = null;
/** `http/events.ts` registra qui la presenza «portale visibile». */
export function setPresenceProbe(fn: ((userId: string) => boolean) | null) {
  presenceProbe = fn;
}
/** true se l'utente ha il portale aperto e visibile su un dispositivo (default: no). */
export function isPortalVisible(userId: string): boolean {
  return presenceProbe?.(userId) ?? false;
}
