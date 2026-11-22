/**
 * Port to the job runner. The domain only asks for a delayed callback; src/jobs wires pg-boss.
 * Without a runner (tests) scheduling is a no-op and handlers are invoked directly.
 */
export interface Scheduler {
  scheduleCheckFallback(checkId: string, at: Date): Promise<void>;
  /** Chiamata di ripiego di una richiesta di spostamento senza risposta (S6b). */
  scheduleChangeRequestFallback(requestId: string, at: Date): Promise<void>;
  /** Riaggancio di sicurezza di una chiamata vocale: `reason` distingue le scadenze (esito registrato, durata massima). */
  scheduleVoiceHangup(callControlId: string, peerPhone: string | undefined, at: Date, reason: string): Promise<void>;
}

export const scheduler: Scheduler = {
  async scheduleCheckFallback() {
    /* replaced by src/jobs/index.ts */
  },
  async scheduleChangeRequestFallback() {
    /* replaced by src/jobs/index.ts */
  },
  async scheduleVoiceHangup() {
    /* replaced by src/jobs/index.ts */
  },
};

export function installScheduler(impl: Partial<Scheduler>): void {
  Object.assign(scheduler, impl);
}
