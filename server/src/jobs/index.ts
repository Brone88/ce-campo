/**
 * Job runner (pg-boss on the same Postgres, docs/04 §1). The handlers live in the domain
 * (`runCheckFallback`, `sweepDueFallbacks`); this file only schedules and invokes them.
 */
import { PgBoss } from "pg-boss";
import { env } from "../config/env";
import { installScheduler, runCheckFallback, sweepDueAccountDeletions, sweepDueFallbacks, sweepOrphanLegs } from "../domain";

export const QUEUE_CHECK_FALLBACK = "check-fallback";
export const QUEUE_SWEEP = "check-fallback-sweep";
export const QUEUE_ACCOUNT_DELETION = "account-deletion-sweep";

let boss: PgBoss | undefined;

/** Start pg-boss, register workers and plug the scheduler port into the domain. Idempotent. */
export async function startJobs(connectionString = env.DATABASE_URL): Promise<PgBoss> {
  if (boss) return boss;
  const b = new PgBoss(connectionString);
  b.on("error", (e) => console.error("[jobs] pg-boss error", e));
  await b.start();
  await b.createQueue(QUEUE_CHECK_FALLBACK);
  await b.createQueue(QUEUE_SWEEP);
  await b.createQueue(QUEUE_ACCOUNT_DELETION);

  await b.work<{ checkId: string }>(QUEUE_CHECK_FALLBACK, async (jobs) => {
    for (const job of jobs) await runCheckFallback(job.data.checkId);
  });
  await b.work(QUEUE_SWEEP, async () => {
    try {
      await sweepDueFallbacks();
    } catch (err) {
      console.error("[jobs] fallback sweep failed", err);
    }
    await sweepOrphanLegs();
  });
  // restart safety net: a delayed job lost with a crashed process is still honoured within a minute
  await b.schedule(QUEUE_SWEEP, "* * * * *");

  await b.work(QUEUE_ACCOUNT_DELETION, async () => {
    await sweepDueAccountDeletions();
  });
  await b.schedule(QUEUE_ACCOUNT_DELETION, "0 * * * *");

  installScheduler({
    async scheduleCheckFallback(checkId, at) {
      await b.sendAfter(QUEUE_CHECK_FALLBACK, { checkId }, { singletonKey: `fallback:${checkId}` }, at);
    },
  });
  boss = b;
  return b;
}

export async function stopJobs(): Promise<void> {
  if (!boss) return;
  await boss.stop();
  boss = undefined;
}
