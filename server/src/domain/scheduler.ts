/**
 * Port to the job runner. The domain only asks for a delayed callback; src/jobs wires pg-boss.
 * Without a runner (tests) scheduling is a no-op and handlers are invoked directly.
 */
export interface Scheduler {
  scheduleCheckFallback(checkId: string, at: Date): Promise<void>;
}

export const scheduler: Scheduler = {
  async scheduleCheckFallback() {
    /* replaced by src/jobs/index.ts */
  },
};

export function installScheduler(impl: Scheduler): void {
  Object.assign(scheduler, impl);
}
