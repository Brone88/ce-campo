/**
 * Job runner (pg-boss on the same Postgres, docs/04 §1). The handlers live in the domain
 * (`runCheckFallback`, `sweepDueFallbacks`); this file only schedules and invokes them.
 */
import { PgBoss } from "pg-boss";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { runVoiceHangup } from "../channels/voice-hangup";
import { ReconcileBusyError, reconcileTelnyxCosts } from "../metering/reconcile-telnyx";
import { ProviderError } from "../metering/providers/errors";
import { installPriceChangeEnqueuer, runPriceChange, type PriceChangeJob } from "../billing/price-change";
import { sweepExpiredPlayerTrials, sweepStructureTrials } from "../domain/plans";
import { recordConflictClosed } from "../agent/orchestrator";
import { sweepSessionCleanups } from "../agent/cleanup";
import { drainLegacyConversations } from "../agent/memory";
import { classifySessionById, installClassifyScheduler } from "../agent/classify";
import { sweepIdleSessions } from "../agent/sessions";
import { installScheduler, runChangeRequestFallback, runCheckFallback, sweepDueAccountDeletions, sweepDueChangeRequestFallbacks, sweepDueFallbacks, sweepExhaustedSearches, sweepExpiredChangeRequests, sweepExpiredConflicts, sweepOrphanLegs } from "../domain";

export const QUEUE_CHECK_FALLBACK = "check-fallback";
export const QUEUE_CHANGE_REQUEST_FALLBACK = "change-request-fallback";
export const QUEUE_VOICE_HANGUP = "voice-hangup";
export const QUEUE_SWEEP = "check-fallback-sweep";
export const QUEUE_SESSION_CLEANUP = "session-cleanup-sweep";
export const QUEUE_ACCOUNT_DELETION = "account-deletion-sweep";
export const QUEUE_PLANS_SWEEP = "plans-sweep";
export const QUEUE_TELNYX_COST_RECONCILE = "telnyx-cost-reconcile";
export const QUEUE_SESSION_CLASSIFY = "session-classify";
export const QUEUE_BILLING_PRICE_CHANGE = "billing-price-change";

let boss: PgBoss | undefined;

/** Start pg-boss, register workers and plug the scheduler port into the domain. Idempotent. */
export async function startJobs(connectionString = env.DATABASE_URL): Promise<PgBoss> {
  if (boss) return boss;
  const b = new PgBoss(connectionString);
  b.on("error", (e) => console.error("[jobs] pg-boss error", e));
  await b.start();
  await b.createQueue(QUEUE_CHECK_FALLBACK);
  await b.createQueue(QUEUE_CHANGE_REQUEST_FALLBACK);
  await b.createQueue(QUEUE_VOICE_HANGUP);
  await b.createQueue(QUEUE_SWEEP);
  await b.createQueue(QUEUE_SESSION_CLEANUP);
  await b.createQueue(QUEUE_ACCOUNT_DELETION);
  await b.createQueue(QUEUE_PLANS_SWEEP);
  await b.createQueue(QUEUE_TELNYX_COST_RECONCILE);
  await b.createQueue(QUEUE_BILLING_PRICE_CHANGE);
  // policy "short": al massimo un job in coda per singletonKey (una sessione, un giro in attesa)
  await b.createQueue(QUEUE_SESSION_CLASSIFY, { policy: "short" });

  await b.work<{ checkId: string }>(QUEUE_CHECK_FALLBACK, async (jobs) => {
    for (const job of jobs) await runCheckFallback(job.data.checkId);
  });
  await b.work<{ requestId: string }>(QUEUE_CHANGE_REQUEST_FALLBACK, async (jobs) => {
    for (const job of jobs) await runChangeRequestFallback(job.data.requestId);
  });
  await b.work<{ callControlId: string; peerPhone?: string; reason?: string }>(QUEUE_VOICE_HANGUP, async (jobs) => {
    for (const job of jobs) {
      try {
        await runVoiceHangup(job.data.callControlId, job.data.peerPhone, job.data.reason);
      } catch (err) {
        console.error("[jobs] voice hangup failed", (err as Error).message);
        // errore transitorio di Telnyx (rete, 429, 5xx): pg-boss ritenta il job
        if (err instanceof ProviderError && err.retryable) throw err;
      }
    }
  });
  await b.work(QUEUE_SWEEP, async () => {
    try {
      await sweepDueFallbacks();
    } catch (err) {
      console.error("[jobs] fallback sweep failed", err);
    }
    await sweepDueChangeRequestFallbacks().catch((err) => console.error("[jobs] move-request fallback sweep failed", err));
    await sweepOrphanLegs().catch((err) => console.error("[jobs] orphan-legs sweep failed", err));
    await sweepExhaustedSearches().catch((err) => console.error("[jobs] exhausted-search sweep failed", err));
    // richieste di spostamento senza risposta: blocco rilasciato, esito al richiedente (prima dei conflitti e della pulizia delle sessioni)
    await sweepExpiredChangeRequests().catch((err) => console.error("[jobs] expired-move-request sweep failed", err));
    await sweepExpiredConflicts()
      .then(async (closed) => {
        // niente messaggio al giocatore: le sue chat perdono solo i pulsanti e il modello trova la nota
        for (const c of closed) if (c.userId) await recordConflictClosed(c.userId, c.bookingId, "auto").catch(console.error);
      })
      .catch((err) => console.error("[jobs] expired-conflict sweep failed", err));
  });
  // restart safety net: a delayed job lost with a crashed process is still honoured within a minute
  await b.schedule(QUEUE_SWEEP, "* * * * *");

  // coda a parte: un giro lento (cancellazioni OpenAI) non ritarda i fallback e la chiusura dei conflitti. Se la pulizia arriva
  // prima della chiusura di un conflitto scaduto, `recordConflictClosed` aggiunge solo una nota a una chat già pulita (innocuo).
  await b.work(QUEUE_SESSION_CLEANUP, async () => {
    await sweepSessionCleanups().catch((err) => console.error("[jobs] session-cleanup sweep failed", err));
    await sweepIdleSessions().catch((err) => console.error("[jobs] idle-session sweep failed", err));
    // conversazioni OpenAI vecchie (una per chat, prima della memoria unica) o la cui cancellazione non era stata confermata: 50 per giro
    await drainLegacyConversations().catch((err) => console.error("[jobs] legacy conversation drain failed", err));
  });
  await b.schedule(QUEUE_SESSION_CLEANUP, "* * * * *");

  await b.work(QUEUE_ACCOUNT_DELETION, async () => {
    await sweepDueAccountDeletions();
  });
  await b.schedule(QUEUE_ACCOUNT_DELETION, "0 * * * *");

  // prove scadute (Trello #115): giocatori -> piano gratuito, strutture -> in scadenza / scaduta
  await b.work(QUEUE_PLANS_SWEEP, async () => {
    await sweepExpiredPlayerTrials().catch(console.error);
    await sweepStructureTrials().catch(console.error);
  });
  await b.schedule(QUEUE_PLANS_SWEEP, "5 * * * *");

  // cambio di prezzo dei piani (Trello #116): gli abbonati passano al prezzo nuovo dal rinnovo successivo
  await b.work<PriceChangeJob>(QUEUE_BILLING_PRICE_CHANGE, async (jobs) => {
    for (const job of jobs) await runPriceChange(job.data);
  });
  installPriceChangeEnqueuer(async (job) => {
    await b.send(QUEUE_BILLING_PRICE_CHANGE, job, { retryLimit: 3, retryDelay: 30 });
  });

  // costi reali Telnyx (docs/07 §3): ogni ora, finestra di 48 ore; senza chiave Telnyx (dev) non c'e' nulla da leggere
  await b.work(QUEUE_TELNYX_COST_RECONCILE, async () => {
    if (!env.TELNYX_API_KEY) return;
    try {
      const r = await reconcileTelnyxCosts();
      // traccia dell'ultimo giro: «Costi aggiornati il…» del report delle sessioni
      await db.insert(schema.eventsAudit).values({ type: "report.reconcile", actorRole: "system", entityType: "report", payload: { updated: r.updated, matched: r.matched, unmatched: r.unmatched, priceVersion: r.priceVersion, scheduled: true } });
      console.log("[jobs] telnyx cost reconcile", { updated: r.updated, matched: r.matched, unmatched: r.unmatched, priceVersion: r.priceVersion, errors: r.errors });
    } catch (err) {
      if (err instanceof ReconcileBusyError) console.log("[jobs] telnyx cost reconcile skipped: another run in progress");
      else console.error("[jobs] telnyx cost reconcile failed", err);
    }
  });
  await b.schedule(QUEUE_TELNYX_COST_RECONCILE, "17 * * * *");

  // pertinenza e sommario delle sessioni (docs/07, fase D): un giro per sessione, 60 secondi dopo l'ultimo messaggio scritto
  await b.work<{ sessionId: string }>(QUEUE_SESSION_CLASSIFY, async (jobs) => {
    for (const job of jobs) await classifySessionById(job.data.sessionId); // un errore (modello) fa ritentare il job
  });
  installClassifyScheduler(async (sessionId) => {
    await b.send(QUEUE_SESSION_CLASSIFY, { sessionId }, { singletonKey: `classify:${sessionId}`, startAfter: 60, retryLimit: 2, retryDelay: 30 });
  });

  installScheduler({
    async scheduleCheckFallback(checkId, at) {
      await b.sendAfter(QUEUE_CHECK_FALLBACK, { checkId }, { singletonKey: `fallback:${checkId}` }, at);
    },
    async scheduleChangeRequestFallback(requestId, at) {
      await b.sendAfter(QUEUE_CHANGE_REQUEST_FALLBACK, { requestId }, { singletonKey: `cr-fallback:${requestId}` }, at);
    },
    async scheduleVoiceHangup(callControlId, peerPhone, at, reason) {
      await b.sendAfter(QUEUE_VOICE_HANGUP, { callControlId, peerPhone, reason }, { retryLimit: 3, retryDelay: 5 }, at);
    },
  });
  boss = b;
  return b;
}

export async function stopJobs(): Promise<void> {
  if (!boss) return;
  installClassifyScheduler(undefined);
  installPriceChangeEnqueuer(undefined);
  await boss.stop();
  boss = undefined;
}
