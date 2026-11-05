/**
 * Hook Web Push. L'implementazione reale (web-push, VAPID) e' del task 5: qui un no-op finche'
 * VAPID_* non e' configurato, cosi' il dispatcher puo' chiamarlo sempre.
 */
export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}
export type PushSender = (userId: string, payload: PushPayload) => Promise<void>;

let sender: PushSender | null = null;

/** Il task 5 registra qui il sender reale. */
export function setPushSender(s: PushSender | null) {
  sender = s;
}

export async function sendPush(userId: string, payload: PushPayload): Promise<void> {
  if (!sender) return;
  await sender(userId, payload);
}
