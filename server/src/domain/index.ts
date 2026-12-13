/**
 * Booking domain engine (task 3). Pure services: no HTTP. Importing this module installs the real
 * implementations behind `domainCommands` (src/domain/commands.ts).
 */
import { installDomainCommands } from "./commands";
import { answerCheck } from "./answer";
import { reportConflict } from "./conflict";
import { expireFallbackNoWindow, recordCallOutcome } from "./phone";

installDomainCommands({
  answerCheck,
  reportConflict,
  recordCallOutcome: (input) => recordCallOutcome(input),
  expireFallbackNoWindow: (input) => expireFallbackNoWindow(input),
});

export * from "./commands";
export * from "./ports";
export { domainConfig, setDomainConfig, SLOT_MINUTES } from "./config";
export * from "./time";
export * from "./catalog";
export { previewSearch, createSearch, cancelSearch, getSearch, getActiveSearch, getLastSearch, getRecentNoAvailability, verificationMissing } from "./search";
export type {
  SearchDraft,
  SearchOverrides,
  SearchPreview,
  SearchView,
  SearchStructureOption,
  SearchLeg,
  CreateSearchResult,
  CreateSearchOptions,
} from "./search";
export { evaluateSearch, evaluateOptionTx, evaluateGroupTx, ensureCheck, sweepOrphanLegs, sweepExhaustedSearches } from "./availability";
export { answerCheck, previewCheckNo } from "./answer";
export { recordCheckAlternative, type RecordAlternativeResult } from "./checkAlternative";
export { bookedOn, bookingsToken, minusBookings, overwriteGate } from "./overwrite";
export type { PreviewBooking } from "./overwrite";
export { arbitrateSlotTx, acceptOption, declineOption } from "./arbitration";
export type { AcceptResult } from "./arbitration";
export { recordExternalEvent, recordExternalEvents, previewExternalEvents, removeExternalEvent, updateExternalEvent } from "./external";
export { closeStructure, closurePreviewToken, previewClosure, reopenClosure, dayRange, eventFlags, groupRuns, isWholeDay, normalizeRanges, mergeRanges, subtractRanges } from "./closure";
export type { ClosureRange, ClosureRun, ClosurePreviewBooking } from "./closure";
export { previewOpenSlots, openSlots, revokeDelegation } from "./delegation";
export { previewRecurringEvents, createRecurringEvents } from "./recurring-events";
export type { RecurringEventsSpec, RecurringPreview, RecurringCreateResult } from "./recurring-events";
export type { DelegationSpec, DelegationPreview, PreviewSlot, OpenPreview, OpenSlotsOptions, OpenSlotsResult, ExclusionReason } from "./delegation";
export { reportConflict, proposeAlternatives, acceptAlternative, declineConflict, sweepExpiredConflicts } from "./conflict";
export { releaseBooking, cancelBookingByPlayer, freeBookedSlotInTx } from "./booking";
export type { CancelByPlayerResult } from "./booking";
export {
  requestMove,
  answerMoveRequest,
  cancelMoveRequest,
  closePendingRequestInTx,
  sweepExpiredChangeRequests,
  pendingMoveRequestOf,
  pendingMoveRequestsOf,
  pendingRequestRow,
  pendingTargetFields,
  MOVE_NOTE_MAX,
} from "./change-requests";
export type { RequestMoveInput, RequestMoveResult, AnswerMoveInput, AnswerMoveResult, CancelMoveResult, MoveRequestView } from "./change-requests";
export { addBookingNote, removeBookingNote, activeNotesOf, addStructureNotice, removeStructureNotice, activeStructureNotices, NOTE_MIN, NOTE_MAX } from "./notes";
export type { StructureNotice } from "./notes";
export { fieldsCalendar, getCalendar, playerCalendar, type FieldCalendar } from "./calendar";
export { resolvePreferredChannel, pickChannel } from "./channels";
export type { ResolvedChannel, PreferredChannel } from "./channels";
export { nextCallTime, nextWindowTime, nextDefaultCallTime, isWithinCallWindow, runCheckFallback, sweepDueFallbacks, runChangeRequestFallback, sweepDueChangeRequestFallbacks, recordCallOutcome } from "./phone";
export { deleteUserAccount, requestAccountDeletion, sweepDueAccountDeletions, cancelPendingDeletion, completeAccountDeletion } from "./account";
export { installScheduler } from "./scheduler";
