/**
 * Avanzamento del contatto con la struttura per le opzioni in attesa: dove sta la verifica (messaggio in coda / inviato,
 * chiamata prevista / in corso, richiamata, «sì» in attesa del campo) o come e' finita (nessuna risposta).
 * Si deriva da `availability_checks` e dalle righe outbox `check.request` / `check.fallback_call` (legate da `payload->>'checkId'`).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { OptionProgress } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { bus } from "./ports";
import { ACTIVE_SEARCH } from "./slots";

const { availabilityChecks, notificationsOutbox, searchOptions, searches } = schema;

export interface ProgressCheck {
  status: "CHECKING" | "ANSWERED" | "EXPIRED" | "CANCELLED";
  reason: string | null;
  yesAt: Date | null;
}

export interface ProgressRow {
  kind: "check.request" | "check.fallback_call";
  status: "pending" | "sent" | "failed" | "dry_run";
  nextAttemptAt: Date;
  createdAt: Date;
  lastError: string | null;
  payload: unknown;
}

const phoneAttemptOf = (r: ProgressRow): number | undefined => {
  const n = (r.payload as { phoneAttempt?: unknown } | null)?.phoneAttempt;
  return typeof n === "number" ? n : undefined;
};

/** Il gestore e' raggiunto solo al telefono: la richiesta non parte come messaggio (nota del dispatcher). */
const isPhonePrimary = (r: ProgressRow) => r.status !== "pending" && r.lastError === "phone_primary_pwa_only";

const byCreated = (a: ProgressRow, b: ProgressRow) => a.createdAt.getTime() - b.createdAt.getTime();

/** Avanzamento di una verifica ancora aperta; null se non c'e' niente da mostrare (verifica chiusa). */
export function deriveProgress(check: ProgressCheck, rows: ProgressRow[]): OptionProgress | null {
  if (check.status !== "CHECKING") return null;
  const calls = rows.filter((r) => r.kind === "check.fallback_call").sort(byCreated);
  const request = rows.filter((r) => r.kind === "check.request").sort(byCreated).at(-1);

  const queued = calls.filter((r) => r.status === "pending").at(-1);
  if (queued) {
    // «nessuna risposta» solo se una chiamata e' davvero andata a vuoto: una riga ritirata o una chiamata risposta (sì senza campo) non lo e'
    const retry = calls.some((r) => r !== queued && r.status === "failed" && r.lastError === "no_answer") || (phoneAttemptOf(queued) ?? 1) > 1;
    return { step: retry ? "noAnswerRetry" : "callScheduled", at: queued.nextAttemptAt.toISOString() };
  }
  const dialed = calls.at(-1);
  // la riga resta `sent` anche a chiamata finita: con un «sì» senza campo arrivato su una chiamata che chiedeva solo la disponibilita'
  // la chiamata e' chiusa (o superata) e si aspetta il campo
  const superseded = Boolean(check.yesAt) && (dialed?.payload as { phase?: unknown } | null)?.phase !== "choose_field";
  if (dialed && !superseded && (dialed.status === "sent" || dialed.status === "dry_run")) {
    return { step: "calling", attempt: phoneAttemptOf(dialed) ?? calls.filter((r) => r.status !== "pending").length };
  }
  if (check.yesAt) return { step: "choosingField" };
  // trattenuta in attesa della conferma della push al gestore (Trello #113): la richiesta e' gia' partita come push
  const pushHeld = request?.status === "pending" && (request.payload as { pushHold?: unknown } | null)?.pushHold === true;
  if (!request || (request.status === "pending" && !pushHeld) || request.status === "failed") return { step: "sending" };
  // telefono primario: nessun messaggio inviato, si aspetta la chiamata
  if (isPhonePrimary(request)) return { step: "sending" };
  return { step: "sent" };
}

/** Per ogni verifica: l'avanzamento (se aperta) o l'esito finale «nessuna risposta». */
export async function loadCheckProgress(checkIds: string[]): Promise<Map<string, { progress: OptionProgress | null; outcome: "noAnswer" | null }>> {
  const out = new Map<string, { progress: OptionProgress | null; outcome: "noAnswer" | null }>();
  if (checkIds.length === 0) return out;
  const checks = await db
    .select({ id: availabilityChecks.id, status: availabilityChecks.status, reason: availabilityChecks.reason, yesAt: availabilityChecks.yesAt })
    .from(availabilityChecks)
    .where(inArray(availabilityChecks.id, checkIds));
  const open = checks.filter((c) => c.status === "CHECKING").map((c) => c.id);
  const byCheck = new Map<string, ProgressRow[]>();
  if (open.length > 0) {
    const rows = await db
      .select({
        kind: notificationsOutbox.kind,
        status: notificationsOutbox.status,
        nextAttemptAt: notificationsOutbox.nextAttemptAt,
        createdAt: notificationsOutbox.createdAt,
        lastError: notificationsOutbox.lastError,
        payload: notificationsOutbox.payload,
      })
      .from(notificationsOutbox)
      .where(
        and(
          inArray(notificationsOutbox.kind, ["check.request", "check.fallback_call"]),
          sql`${notificationsOutbox.payload}->>'checkId' in (${sql.join(open.map((i) => sql`${i}`), sql`, `)})`,
        ),
      );
    for (const r of rows) {
      const id = (r.payload as { checkId?: string } | null)?.checkId;
      if (id) byCheck.set(id, [...(byCheck.get(id) ?? []), r as ProgressRow]);
    }
  }
  for (const c of checks) {
    out.set(c.id, {
      progress: deriveProgress(c, byCheck.get(c.id) ?? []),
      outcome: c.status === "EXPIRED" && c.reason === "no_answer" ? "noAnswer" : null,
    });
  }
  return out;
}

/**
 * Pubblica `search.updated` per ogni ricerca attiva con un'opzione in attesa su `checkId`: l'avanzamento di quell'opzione e' cambiato.
 * Da chiamare DOPO il commit (o dopo la scrittura, fuori transazione). Con `anyState` anche le opzioni gia' chiuse da quella verifica
 * (scadenza: l'opzione non e' piu' `pending`, ma la card deve mostrare l'esito).
 */
export async function publishCheckProgress(checkId: string, opts: { anyState?: boolean } = {}): Promise<void> {
  try {
    const rows = await db
      .selectDistinct({ userId: searches.userId, searchId: searches.id })
      .from(searchOptions)
      .innerJoin(searches, eq(searches.id, searchOptions.searchId))
      .where(
        and(
          eq(searchOptions.checkId, checkId),
          opts.anyState ? undefined : eq(searchOptions.state, "pending"),
          inArray(searches.status, [...ACTIVE_SEARCH]),
        ),
      );
    for (const r of rows) bus.publish({ type: "search.updated", userId: r.userId, searchId: r.searchId });
  } catch (err) {
    console.error("[progress] publish failed for check", checkId, err);
  }
}
