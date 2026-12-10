/**
 * Domain commands called by channels/webhooks (task 2), API routes (task 5) and agent tools (task 4).
 * Contract owned by task 3: signatures are fixed, implementations live in src/domain/*.
 * Every command is idempotent when `idempotencyKey` is given and serializes per slot internally.
 */
import type { OperationChannel } from "@cecampo/shared";

/** `maintenance` e' un valore vecchio: vale `other` (Trello #125, D56). */
export type BusyReason = "external" | "maintenance" | "closure" | "other";

export interface Actor {
  userId: string | null;
  role: "player" | "gestore" | "system" | "admin";
  channel: OperationChannel;
}

export interface AnswerCheckInput {
  checkId: string;
  answer: "yes" | "no";
  /** For "no": the interval actually busy (UC15). Defaults to the checked slot. */
  busyFrom?: Date;
  busyTo?: Date;
  reason?: BusyReason;
  /** For "no" with reason closure/other: the motivo players read (cancellation reason, «Chiuso · motivo»). */
  note?: string;
  /** For "yes": the field the gestore chose (by id or by the stable `ord` of the buttons) when several are candidates. */
  fieldId?: string;
  fieldOrd?: number;
  /** For "no": do not retract a «sì» already given (answer `stale`, reason `yes_given`). Ignored for "yes". */
  ifUnanswered?: boolean;
  /** For "no": refuse (`rejected`, reason `slot_booked`, nothing written, key not used up) when a booking is on the interval the «no» would busy. Ignored for "yes". */
  ifUnbooked?: boolean;
  /** For "no" (agent channels, Trello #103): with bookings on the interval, write only with the token of exactly those (`preview_required` / `preview_changed`). */
  requirePreview?: boolean;
  previewToken?: string;
  /** For "no", with the token: busy everything except the times of the listed bookings, which stay valid. */
  skipBooked?: boolean;
  /**
   * For "no" (Trello #99): the gestore says the slot is taken but this interval is free on these fields of the structure. It is written
   * as Disponibile (never over bookings, busy times or closures) and offered (Sì/No, never booked by itself) to the searches that waited
   * for the check. Rejected as `invalid_free_interval` when it does not make sense. Ignored for "yes".
   */
  freeSlot?: { fieldIds: string[]; from: Date; to: Date };
  actor: Actor;
  idempotencyKey?: string;
}
export type CommandResult = { status: "applied" | "duplicate" | "stale" | "rejected"; reason?: string };

/** «Si» without a field while several candidates are still wanted: the gestore must say which one. */
export interface NeedsField {
  checkId: string;
  structureName: string;
  footballType: number;
  startAt: string;
  endAt: string;
  choices: Array<{ ord: number; fieldId: string; name: string }>;
}
export type AnswerCheckResult = CommandResult & {
  needsField?: NeedsField;
  /** The «sì» booked the slot on the spot and no `booking.notice` goes out: the reply to the «sì» is the notice. */
  booked?: { bookingId: string };
  /** A «no» over bookings: the ones it really cancelled. */
  conflictBookingIds?: string[];
  /** A partial «no»: the bookings left valid. */
  skippedBookingIds?: string[];
  /** A «no» with `freeSlot`: the intervals really written as Disponibile and the searches that were offered the alternative time. */
  alternative?: { opened: Array<{ fieldId: string; from: Date; to: Date }>; offeredSearchIds: string[] };
};

export interface ReportConflictInput {
  bookingId: string;
  reason: "already_busy" | "closure" | "other";
  details?: string;
  actor: Actor;
  idempotencyKey?: string;
}

export interface CallOutcomeInput {
  outboxId: string;
  outcome: "answered" | "no_answer" | "failed";
  providerRef?: string;
  /** `failed`: motivo completo da conservare in last_error (default "provider_failure"). */
  reason?: string;
  /** `failed`: canale su cui e' fallito l'invio, per l'audit (default "phone"). */
  channel?: string;
}

export interface DomainCommands {
  answerCheck(input: AnswerCheckInput): Promise<AnswerCheckResult>;
  reportConflict(input: ReportConflictInput): Promise<CommandResult & { conflictId?: string }>;
  /** Phone notices/fallback calls: drives retry policy (docs/03 §4–5). */
  recordCallOutcome(input: CallOutcomeInput): Promise<void>;
  /** A fallback call row retired because no call window is enabled: the check expires (audited escalation). */
  expireFallbackNoWindow(input: { outboxId: string }): Promise<void>;
}

const notImplemented = (name: string) => () => {
  throw new Error(`domain.${name} not implemented yet (task 3)`);
};

/** Replaced by the real implementation in src/domain/index.ts (task 3). */
export const domainCommands: DomainCommands = {
  answerCheck: notImplemented("answerCheck"),
  reportConflict: notImplemented("reportConflict"),
  recordCallOutcome: notImplemented("recordCallOutcome"),
  expireFallbackNoWindow: notImplemented("expireFallbackNoWindow"),
};

/** Called once by src/domain/index.ts to install the implementation. */
export function installDomainCommands(impl: DomainCommands) {
  Object.assign(domainCommands, impl);
}
