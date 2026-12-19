/**
 * Accesso all'API per tutta la PWA.
 * - `api`: client tipizzato di @cecampo/shared (cookie di sessione con credentials: "include",
 *   base da VITE_API_BASE_URL; vuoto = stessa origine tramite proxy di Vite).
 * - `chatApi`: i tre endpoint della chat, che il client condiviso non copre.
 */
import {
  ApiError,
  ChatDraftSchema,
  ChatHistoryResponseSchema,
  ChatPostResponseSchema,
  ChatTranscribeResponseSchema,
  type ChatPostBody,
} from "@cecampo/shared";
import { api } from "../config/ConfigProvider";

export { api, ApiError };

const base = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

async function request(method: string, path: string, init: { json?: unknown; form?: FormData } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    credentials: "include",
    headers: init.json !== undefined ? { "content-type": "application/json" } : undefined,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.form,
  });
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, body, path);
  return body;
}

export const chatApi = {
  history: async (opts: { limit?: number } = {}) =>
    ChatHistoryResponseSchema.parse(await request("GET", `/api/chat/history${opts.limit ? `?limit=${opts.limit}` : ""}`)),
  draft: async () => ChatDraftSchema.parse(await request("GET", "/api/chat/draft")),
  post: async (body: ChatPostBody) => ChatPostResponseSchema.parse(await request("POST", "/api/chat/messages", { json: body })),
  reset: async () => {
    await request("POST", "/api/chat/reset");
  },
  transcribe: async (audio: Blob) => {
    const form = new FormData();
    form.append("audio", audio, "dettatura.webm");
    return ChatTranscribeResponseSchema.parse(await request("POST", "/api/chat/transcribe", { form }));
  },
};

/** Chiave di idempotenza per le azioni che prenotano (generata una volta per tentativo, riusata nei retry). */
export const newIdempotencyKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export const errorCode = (e: unknown): string | undefined => (e instanceof ApiError ? e.code : undefined);
export const errorBody = <T extends object>(e: unknown): T | undefined => (e instanceof ApiError && e.body && typeof e.body === "object" ? (e.body as T) : undefined);
/** Il campo che il server ha rifiutato per i caratteri del nome (400 `invalid_request` con la segnalazione `invalid_name`), se c'è. */
export const invalidNameField = (e: unknown): string | undefined => {
  const issues = errorBody<{ issues?: unknown }>(e)?.issues;
  if (!Array.isArray(issues)) return undefined;
  const hit = issues.find((i): i is { path: string; message: string } => !!i && typeof i === "object" && (i as { message?: unknown }).message === "invalid_name" && typeof (i as { path?: unknown }).path === "string");
  return hit?.path;
};

/** URL assoluto di un percorso del server (per i link di navigazione, non per fetch): base da VITE_API_BASE_URL, vuoto = stessa origine. */
export const apiUrl = (path: string): string => `${base}${path}`;
