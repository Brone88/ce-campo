/** Enum di dominio come const array + union type. Nessuna dipendenza da DOM o Node. */

/** Esito del vecchio orario quando il gestore propone uno spostamento (Trello #103): occupato da terzi, chiuso con nota, aperto. */
export const OLD_SLOT_OUTCOMES = ["busy", "closed", "open"] as const;
export type OldSlotOutcome = (typeof OLD_SLOT_OUTCOMES)[number];
/** Che cosa succede alla prenotazione se il giocatore rifiuta lo spostamento proposto dal gestore (Trello #111). */
export const MOVE_ON_DECLINE = ["keep", "cancel"] as const;
export type MoveOnDecline = (typeof MOVE_ON_DECLINE)[number];

export const SLOT_STATES = [
  "UNKNOWN",
  "CHECKING",
  "VERIFIED_FREE",
  "EXTERNAL_BUSY",
  "CLOSED",
  "DELEGATED_FREE",
] as const;
export type SlotState = (typeof SLOT_STATES)[number];

export const BOOKING_STATUSES = ["BOOKED", "CONFLICT_REPORTED", "CANCELLED"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const SEARCH_STATUSES = ["SEARCHING", "OPTIONS_AVAILABLE", "NO_AVAILABILITY", "COMPLETED", "CANCELLED"] as const;
export type SearchStatus = (typeof SEARCH_STATUSES)[number];

export const OPTION_STATES = [
  "pending",
  "available",
  "booked",
  "unavailable",
  "lost",
  "external",
  "conflict",
] as const;
export type OptionState = (typeof OPTION_STATES)[number];

/** Gli stati come li vede il giocatore: `declined` (rifiutato dal giocatore) esiste solo nella vista, non nel DB. */
export const VIEW_OPTION_STATES = [...OPTION_STATES, "declined"] as const;
export type ViewOptionState = (typeof VIEW_OPTION_STATES)[number];

export const FOOTBALL_TYPES = [5, 7, 8, 9, 11] as const;
export type FootballType = (typeof FOOTBALL_TYPES)[number];

export const ENVIRONMENTS = ["indoor", "outdoor"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const SERVICE_STATES = ["setup", "trial", "ending", "active", "expired"] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];
/** Piano del giocatore (Trello #115): prova, gratuito (senza WhatsApp, con tetto di token), a pagamento. */
export const PLAYER_PLANS = ["trial", "free", "paid"] as const;
export type PlayerPlan = (typeof PLAYER_PLANS)[number];

export const STRUCTURE_STATUSES = ["draft", "active", "suspended", "archived"] as const;
export type StructureStatus = (typeof STRUCTURE_STATUSES)[number];

export const FIELD_STATUSES = ["active", "unavailable", "disabled"] as const;
export type FieldStatus = (typeof FIELD_STATUSES)[number];

export const CHANNELS = ["whatsapp", "telegram", "email", "phone", "pwa"] as const;
export type Channel = (typeof CHANNELS)[number];

export const USER_ROLES = ["player", "gestore"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const SEARCH_MODES = ["auto", "manual"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export const APP_MODES = ["dev", "staging", "production"] as const;
export type AppMode = (typeof APP_MODES)[number];

/** Tipi di operazione (docs/07 §2.1). */
export const OPERATION_TYPES = [
  "search",
  "availability_check",
  "booking_commit",
  "booking_notice",
  "conflict",
  "delegation",
  "external_event",
  "gestore_command",
  "conversation_free",
  "linking",
  "verification",
  "session_review",
] as const;
export type OperationType = (typeof OPERATION_TYPES)[number];

export const OPERATION_OUTCOMES = ["open", "completed", "not_completed", "no_booking"] as const;
export type OperationOutcome = (typeof OPERATION_OUTCOMES)[number];

export const ACTOR_ROLES = ["player", "gestore", "system", "admin"] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

export const OPERATION_CHANNELS = ["pwa", "whatsapp", "telegram", "voice", "email", "system"] as const;
export type OperationChannel = (typeof OPERATION_CHANNELS)[number];

export const USAGE_PROVIDERS = [
  "openai",
  "telnyx_voice",
  "elevenlabs_voice",
  "telnyx_whatsapp",
  "telnyx_verify",
  "telegram",
  "resend",
  "push",
  "spid",
] as const;
export type UsageProvider = (typeof USAGE_PROVIDERS)[number];

/** Sessioni dell'utente con l'agente (docs/07, Trello #72). */
export const SESSION_KINDS = ["chat", "voice"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];
/** Perche' l'agente ha smesso di rispondere: tetto orario/giornaliero, errore del turno, assistente vocale non partito, chiamata chiusa alla durata massima. */
export const SESSION_BLOCK_REASONS = ["rate_limit_hour", "rate_limit_day", "agent_error", "voice_start_failed", "voice_max_duration", "plan_daily_cap"] as const;
export type SessionBlockReason = (typeof SESSION_BLOCK_REASONS)[number];
export const SESSION_END_REASONS = ["idle", "reset", "hangup", "cleanup"] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];
export const SESSION_PERTINENCES = ["pending", "relevant", "not_relevant"] as const;
export type SessionPertinence = (typeof SESSION_PERTINENCES)[number];

export const DATA_MODES = ["demo", "real"] as const;
export type DataMode = (typeof DATA_MODES)[number];

/** Il nome con cui ci si rivolge al giocatore: `firstName`, altrimenti la prima parola del nome completo. */
export function firstNameOf(u: { firstName?: string | null; name?: string | null }): string {
  const first = u.firstName?.trim();
  if (first) return first;
  return (u.name ?? "").trim().split(/\s+/)[0] ?? "";
}
