/**
 * Modello dati (docs/01 §3/§9, 02 §7, 03, 06 §7, 07).
 *
 * Le invarianti che Drizzle non esprime (EXCLUDE gist, indici unici parziali, extension btree_gist)
 * stanno nella migrazione SQL scritta a mano `src/db/migrations/*_invariants.sql` (docs/04 §5).
 * Non riportarle qui: drizzle-kit le duplicherebbe alla prossima `generate`.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  ACTOR_ROLES,
  BOOKING_STATUSES,
  DATA_MODES,
  ENVIRONMENTS,
  FIELD_STATUSES,
  type FootballType,
  OPERATION_CHANNELS,
  OPERATION_OUTCOMES,
  OPERATION_TYPES,
  OPTION_STATES,
  PLAYER_PLANS,
  SEARCH_MODES,
  SEARCH_STATUSES,
  SERVICE_STATES,
  SLOT_STATES,
  STRUCTURE_STATUSES,
  SESSION_BLOCK_REASONS,
  SESSION_END_REASONS,
  SESSION_KINDS,
  SESSION_PERTINENCES,
  USAGE_PROVIDERS,
  USER_ROLES,
} from "@cecampo/shared";

const PROFILE_NAME_UQ = "player_structure_profiles_name_uq";

const id = () => uuid("id").primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();

/** Colonna tstzrange (letta come stringa, es. `["2026-11-02 18:00+00","2026-11-02 19:30+00")`). */
const tstzrange = customType<{ data: string }>({
  dataType: () => "tstzrange",
});

/* ───────────────────────── Utenti e accesso ───────────────────────── */

export const users = pgTable(
  "users",
  {
    id: id(),
    role: text("role", { enum: USER_ROLES }).notNull().default("player"),
    /** Nome completo (nome e cognome): serve a identificare il giocatore; per rivolgersi a lui si usa `firstName`. */
    name: text("name").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    email: text("email").notNull(),
    emailVerifiedAt: ts("email_verified_at"),
    phoneE164: text("phone_e164"),
    phoneVerifiedAt: ts("phone_verified_at"),
    identityVerifiedAt: ts("identity_verified_at"),
    identityMethod: text("identity_method", { enum: ["SPID", "CIE"] as const }),
    identityHash: text("identity_hash"),
    termsAcceptedAt: ts("terms_accepted_at"),
    termsVersion: text("terms_version"),
    /** Richiesta di eliminazione account: scade qui (periodo di grazia); null = nessuna richiesta. */
    deletionDueAt: ts("deletion_due_at"),
    /** Piano del giocatore (Trello #115): prova -> gratuito alla scadenza, a pagamento con l'abbonamento. */
    playerPlan: text("player_plan", { enum: PLAYER_PLANS }).notNull().default("trial"),
    /** Inizio della prova del giocatore; null per gestore e admin. */
    playerTrialStartedAt: ts("player_trial_started_at"),
    /** Fine della prova, fissata all'inizio (start + giorni di allora): cambiare l'impostazione non muove le prove in corso. */
    playerTrialEndsAt: ts("player_trial_ends_at"),
    playerPlanChangedAt: ts("player_plan_changed_at"),
    /** Tutorial al primo accesso (Trello #64): se valorizzato, non si apre da solo all'apertura dell'app. */
    tutorialHiddenAt: ts("tutorial_hidden_at"),
    /** Cliente Stripe (Trello #116): creato al primo Checkout, serve anche al portale. */
    stripeCustomerId: text("stripe_customer_id").unique(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("users_email_uq").on(t.email),
    uniqueIndex("users_identity_hash_uq").on(t.identityHash),
    check("users_email_lower", sql`${t.email} = lower(${t.email})`),
    check("users_player_plan_valid", sql`${t.playerPlan} in ('trial','free','paid')`),
  ],
);

export const authMethods = pgTable(
  "auth_methods",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["password", "google"] as const }).notNull(),
    passwordHash: text("password_hash"),
    googleSub: text("google_sub"),
    label: text("label"),
    createdAt: createdAt(),
    lastUsedAt: ts("last_used_at"),
  },
  (t) => [
    index("auth_methods_user_idx").on(t.userId),
    uniqueIndex("auth_methods_google_sub_uq").on(t.googleSub),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    /** Hash (sha256) del cookie di sessione. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    userAgent: text("user_agent"),
    /** Ultima conferma d'identita' (password o codice) di questa sessione: serve a cambiare i recapiti. */
    reauthAt: ts("reauth_at"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: id(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["email_otp", "phone_otp", "identity", "password_reset", "reauth_otp"] as const,
    }).notNull(),
    target: text("target"),
    codeHash: text("code_hash"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    expiresAt: ts("expires_at").notNull(),
    consumedAt: ts("consumed_at"),
    lastSentAt: ts("last_sent_at"),
    method: text("method"),
    meta: jsonb("meta"),
    createdAt: createdAt(),
  },
  (t) => [index("verifications_user_kind_idx").on(t.userId, t.kind)],
);

export const channelLinks = pgTable(
  "channel_links",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["telegram", "whatsapp", "email"] as const }).notNull(),
    status: text("status", { enum: ["active", "revoked"] as const })
      .notNull()
      .default("active"),
    externalUserId: text("external_user_id"),
    chatId: text("chat_id"),
    serviceChannelId: text("service_channel_id"),
    isPrimary: boolean("is_primary").notNull().default(false),
    linkedAt: ts("linked_at").notNull().defaultNow(),
    revokedAt: ts("revoked_at"),
    /** Ultimo messaggio ricevuto dal numero (solo WhatsApp): apre la finestra di 24 ore di Meta, D36. */
    lastInboundAt: ts("last_inbound_at"),
  },
  (t) => [index("channel_links_user_idx").on(t.userId)],
);

export const channelLinkRequests = pgTable(
  "channel_link_requests",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["telegram", "whatsapp"] as const }).notNull(),
    status: text("status", {
      enum: ["pending", "claimed", "completed", "expired", "cancelled", "used", "revoked"] as const,
    })
      .notNull()
      .default("pending"),
    tokenHash: text("token_hash"),
    codeHash: text("code_hash"),
    claimedExternalId: text("claimed_external_id"),
    claimedDisplay: text("claimed_display"),
    expiresAt: ts("expires_at").notNull(),
    consumedAt: ts("consumed_at"),
    attemptCount: integer("attempt_count").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("channel_link_requests_user_idx").on(t.userId)],
);

/** Dedupe e audit degli eventi in ingresso dai provider. */
export const channelEvents = pgTable(
  "channel_events",
  {
    id: id(),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    kind: text("kind"),
    receivedAt: ts("received_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("channel_events_provider_event_uq").on(t.provider, t.eventId)],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastOkAt: ts("last_ok_at"),
    /** Ultima push da confermare (verifica/spostamento) inviata a questo dispositivo, e ultima conferma ricevuta (Trello #113). */
    lastAlertSentAt: ts("last_alert_sent_at"),
    lastAckAt: ts("last_ack_at"),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_uq").on(t.endpoint),
    index("push_subscriptions_user_idx").on(t.userId),
  ],
);

/* ───────────────────────── Strutture e campi ───────────────────────── */

export const structures = pgTable(
  "structures",
  {
    id: id(),
    name: text("name").notNull(),
    street: text("street"),
    streetNumber: text("street_number"),
    city: text("city"),
    province: text("province"),
    postalCode: text("postal_code"),
    country: text("country").notNull().default("IT"),
    entranceNotes: text("entrance_notes"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    coordinatesVerified: boolean("coordinates_verified").notNull().default(false),
    status: text("status", { enum: STRUCTURE_STATUSES }).notNull().default("draft"),
    serviceState: text("service_state", { enum: SERVICE_STATES }).notNull().default("setup"),
    serviceStateChangedAt: ts("service_state_changed_at"),
    trialStartedAt: ts("trial_started_at"),
    /** Fine della prova, fissata all'inizio. */
    trialEndsAt: ts("trial_ends_at"),
    managerUserId: uuid("manager_user_id").references(() => users.id, { onDelete: "set null" }),
    contactName: text("contact_name"),
    contactPhoneE164: text("contact_phone_e164"),
    /** Canale preferito per verifiche e notifiche (docs/06 §6.1). */
    preferredChannel: text("preferred_channel", { enum: ["whatsapp", "telegram", "email"] as const }),
    cancellationFreeWindowMinutes: integer("cancellation_free_window_minutes"),
    /** Apertura configurata, ora locale HH:MM (griglia da 90 minuti). */
    openingTime: text("opening_time").notNull().default("14:00"),
    closingTime: text("closing_time").notNull().default("23:00"),
    timezone: text("timezone").notNull().default("Europe/Rome"),
    /** Calendario visibile ai giocatori nella tab «Calendario» (D58). */
    playerCalendarVisible: boolean("player_calendar_visible").notNull().default(true),
    operationalAuthorizationAt: ts("operational_authorization_at"),
    internalNotes: text("internal_notes"),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("structures_status_idx").on(t.status), uniqueIndex("structures_name_uq").on(t.name)],
);

export const structureMembers = pgTable(
  "structure_members",
  {
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "staff"] as const })
      .notNull()
      .default("owner"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.structureId, t.userId] })],
);

export const fields = pgTable(
  "fields",
  {
    id: id(),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id),
    name: text("name").notNull(),
    footballType: smallint("football_type").notNull().$type<FootballType>(),
    environment: text("environment", { enum: ENVIRONMENTS }).notNull(),
    surface: text("surface"),
    price90Cents: integer("price90_cents").notNull(),
    currency: text("currency").notNull().default("EUR"),
    status: text("status", { enum: FIELD_STATUSES }).notNull().default("active"),
    /** Chiave del file in UPLOADS_DIR (`<uuid>.webp`); null = nessuna foto. */
    photoKey: text("photo_key"),
    /** Campo preferito del formato nella struttura: dà la foto mostrata al giocatore. Uno solo per (struttura, formato). */
    preferred: boolean("preferred").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("fields_structure_name_uq").on(t.structureId, t.name),
    uniqueIndex("fields_preferred_uq").on(t.structureId, t.footballType).where(sql`${t.preferred}`),
    // deve coincidere con FOOTBALL_TYPES (packages/shared/src/domain.ts): cambiarlo richiede una migrazione
    check("fields_football_type", sql`${t.footballType} in (5,7,8,9,11)`),
    check("fields_price_nonneg", sql`${t.price90Cents} >= 0`),
  ],
);

/** Fasce di contatto del telefono fallback. `exceptionDate` valorizzata = eccezione per data. */
export const callWindows = pgTable(
  "call_windows",
  {
    id: id(),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id, { onDelete: "cascade" }),
    /** 1 = lunedì … 7 = domenica (ISO). */
    dayOfWeek: smallint("day_of_week"),
    exceptionDate: date("exception_date"),
    startMinute: smallint("start_minute").notNull(),
    endMinute: smallint("end_minute").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Nota interna dell'amministratore: solo sulle eccezioni per data. */
    note: text("note"),
  },
  (t) => [
    index("call_windows_structure_idx").on(t.structureId),
    check(
      "call_windows_range",
      sql`${t.startMinute} >= 0 and ${t.endMinute} <= 1440 and ${t.endMinute} > ${t.startMinute}`,
    ),
  ],
);

/* ───────────────────────── Giocatore: preferenze e ricerche ───────────────────────── */

export const playerPrefs = pgTable(
  "player_prefs",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Array ordinato di structureId (preferenza persistente). */
    orderedStructureIds: jsonb("ordered_structure_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    excludedStructureIds: jsonb("excluded_structure_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    automaticBookingDefault: boolean("automatic_booking_default").notNull().default(false),
    footballType: smallint("football_type"),
    radiusKm: integer("radius_km").notNull().default(10),
    environment: text("environment", { enum: ENVIRONMENTS }),
    maxPriceCents: integer("max_price_cents"),
    homeLat: doublePrecision("home_lat"),
    homeLng: doublePrecision("home_lng"),
    homeLabel: text("home_label"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("player_prefs_radius", sql`${t.radiusKm} between 0 and 48`)],
);

/** Profili con nome (es. «gruppo calcetto giovedì»): solo ordine ed esclusioni delle strutture; formato, raggio e prezzo restano personali. */
export const playerStructureProfiles = pgTable(
  "player_structure_profiles",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    orderedStructureIds: jsonb("ordered_structure_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    excludedStructureIds: jsonb("excluded_structure_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("player_structure_profiles_user_idx").on(t.userId),
    uniqueIndex(PROFILE_NAME_UQ).on(t.userId, sql`lower(${t.name})`),
  ],
);

export const searches = pgTable(
  "searches",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    snapshot: jsonb("snapshot").notNull(),
    effectiveFirstChoiceStructureId: uuid("effective_first_choice_structure_id").references(() => structures.id),
    /** Quando le chat sono state ripulite all'orario della partita (migrazione 0016); null = non ancora. */
    sessionCleanedAt: ts("session_cleaned_at"),
    /** Messaggio di stato su Telegram (D70): «chatId:messageId»; «chatId:0» = ancora da inviare, null = nessun messaggio vivo. */
    telegramStatusRef: text("telegram_status_ref"),
    /** Ultimo testo inviato nel messaggio di stato (per non richiamare Telegram a testo invariato). */
    telegramStatusText: text("telegram_status_text"),
    mode: text("mode", { enum: SEARCH_MODES }).notNull(),
    status: text("status", { enum: SEARCH_STATUSES }).notNull().default("SEARCHING"),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("searches_user_idx").on(t.userId, t.createdAt)],
);

/** Stato noto di un intervallo di un campo. `version` cresce a ogni evento (docs/04 §5). */
export const slotStates = pgTable(
  "slot_states",
  {
    id: id(),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => fields.id),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    state: text("state", { enum: SLOT_STATES }).notNull().default("UNKNOWN"),
    version: integer("version").notNull().default(1),
    source: text("source"),
    sourceRef: text("source_ref"),
    declaredAt: ts("declared_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("slot_states_slot_uq").on(t.fieldId, t.startAt, t.endAt),
    check("slot_states_range", sql`${t.endAt} > ${t.startAt}`),
  ],
);

export const availabilityChecks = pgTable(
  "availability_checks",
  {
    id: id(),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id),
    /** Il campo e' noto solo a risposta data (la verifica e' per struttura e formato: candidati in availability_check_fields). */
    fieldId: uuid("field_id").references(() => fields.id),
    footballType: smallint("football_type").notNull().$type<FootballType>(),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    status: text("status", {
      enum: ["CHECKING", "ANSWERED", "EXPIRED", "CANCELLED"] as const,
    })
      .notNull()
      .default("CHECKING"),
    channel: text("channel"),
    answer: text("answer", { enum: ["yes", "no"] as const }),
    occupiedFrom: ts("occupied_from"),
    occupiedTo: ts("occupied_to"),
    reason: text("reason"),
    providerRef: text("provider_ref"),
    phoneAttempts: integer("phone_attempts").notNull().default(0),
    /** Versione dello slot (slot_states.version) quando la verifica e' stata aperta: guardia anti risposte obsolete. */
    slotVersion: integer("slot_version"),
    fallbackAt: ts("fallback_at"),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    answeredAt: ts("answered_at"),
    /** «Si» ricevuto ma campo ancora da scegliere (lo stato resta CHECKING). */
    yesAt: ts("yes_at"),
  },
  (t) => [index("availability_checks_slot_idx").on(t.fieldId, t.startAt)],
);

/** Campi candidati di una verifica; `ord` e' l'indice stabile usato dai bottoni di scelta del campo. */
export const availabilityCheckFields = pgTable(
  "availability_check_fields",
  {
    checkId: uuid("check_id")
      .notNull()
      .references(() => availabilityChecks.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => fields.id),
    ord: smallint("ord").notNull(),
    /** Versione dello slot (slot_states.version) del campo quando e' diventato candidato. */
    slotVersion: integer("slot_version").notNull(),
    droppedAt: ts("dropped_at"),
    droppedReason: text("dropped_reason"),
  },
  (t) => [primaryKey({ columns: [t.checkId, t.fieldId] }), index("availability_check_fields_field_idx").on(t.fieldId)],
);

export const searchOptions = pgTable(
  "search_options",
  {
    id: id(),
    searchId: uuid("search_id")
      .notNull()
      .references(() => searches.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => fields.id),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    rank: integer("rank").notNull(),
    state: text("state", { enum: OPTION_STATES }).notNull().default("pending"),
    priceCents: integer("price_cents").notNull(),
    checkId: uuid("check_id").references(() => availabilityChecks.id),
    slotVersion: integer("slot_version"),
    /** Valorizzata quando il giocatore risponde NO alla proposta «Vuoi prenotare?» (la ricerca continua). */
    declinedAt: ts("declined_at"),
    /** Gamba proposta da un «no» con un orario alternativo libero (Trello #99): l'inizio richiesto dalla verifica; mai prenotata in automatico. */
    alternativeTo: ts("alternative_to"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("search_options_uq").on(t.searchId, t.fieldId, t.startAt)],
);

export const bookings = pgTable(
  "bookings",
  {
    id: id(),
    /** Codice leggibile `CC-xxxx`. */
    code: text("code").notNull(),
    searchId: uuid("search_id").references(() => searches.id),
    userId: uuid("user_id").references(() => users.id),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => fields.id),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    /** Generata da start_at/end_at: usata dal vincolo EXCLUDE (migrazione invariants). */
    period: tstzrange("period").generatedAlwaysAs(sql`tstzrange(start_at, end_at, '[)')`),
    status: text("status", { enum: BOOKING_STATUSES }).notNull().default("BOOKED"),
    origin: text("origin", { enum: ["cecampo", "external"] as const })
      .notNull()
      .default("cecampo"),
    priceCents: integer("price_cents").notNull(),
    /** Snapshot alla conferma: modifiche successive non agiscono retroattivamente. */
    snapshot: jsonb("snapshot"),
    cancellationFreeWindowMinutes: integer("cancellation_free_window_minutes"),
    /** Audit dell'annullamento (migrazione 0014): quando, da chi, perche'. */
    cancelledAt: ts("cancelled_at"),
    cancelledBy: text("cancelled_by", { enum: ["player", "gestore", "system"] as const }),
    cancelReason: text("cancel_reason", { enum: ["player", "conflict", "replaced", "structure"] as const }),
    /** Quando le chat sono state ripulite all'orario della partita (migrazione 0016); null = non ancora. */
    sessionCleanedAt: ts("session_cleaned_at"),
    /** Campanella del gestore: null = nessun gestore della struttura ha ancora visto la prenotazione (migrazione 0029, Trello #119). */
    gestoreSeenAt: ts("gestore_seen_at"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bookings_code_uq").on(t.code),
    uniqueIndex("bookings_search_uq").on(t.searchId),
    // griglia ancorata (Trello #117): prenotazioni di un campo in una finestra di tempo
    index("bookings_field_start_idx").on(t.fieldId, t.startAt),
    index("bookings_user_idx").on(t.userId),
    // campanella del gestore: conteggio delle prenotazioni nuove per struttura (migrazione 0029, Trello #119)
    index("bookings_gestore_unseen_idx").on(t.structureId).where(sql`${t.gestoreSeenAt} IS NULL AND ${t.origin} = 'cecampo'`),
    check("bookings_range", sql`${t.endAt} > ${t.startAt}`),
  ],
);

/* ───────────────────────── Gestore: occupazioni, deleghe, conflitti ───────────────────────── */

export const externalEvents = pgTable(
  "external_events",
  {
    id: id(),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => fields.id),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    kind: text("kind", { enum: ["busy", "closed"] as const })
      .notNull()
      .default("busy"),
    source: text("source"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    releasedAt: ts("released_at"),
    note: text("note"),
    /** Motivo «Altro» (migrazione 0035, Trello #125): il testo che chiunque cerchi quell'orario legge come «Non disponibile · {motivo}». Scritto solo dalla risposta «no» con motivo `other`, mai dalle note del calendario. */
    publicNote: text("public_note"),
    /** Ricorrenza (migrazione 0031, Trello #112): le righe con lo stesso `series_id` sono le occorrenze della stessa serie. */
    seriesId: uuid("series_id"),
    createdAt: createdAt(),
  },
  (t) => [index("external_events_field_idx").on(t.fieldId, t.startAt), index("external_events_series_idx").on(t.seriesId, t.startAt)],
);

export const delegations = pgTable("delegations", {
  id: id(),
  structureId: uuid("structure_id")
    .notNull()
    .references(() => structures.id),
  createdByUserId: uuid("created_by_user_id").references(() => users.id),
  kind: text("kind", { enum: ["single", "multiple", "recurring"] as const }).notNull(),
  /** Regola di ricorrenza / selezione (campo, giorni, orario, periodo, eccezioni). */
  rule: jsonb("rule"),
  status: text("status", { enum: ["active", "revoked"] as const })
    .notNull()
    .default("active"),
  createdAt: createdAt(),
  revokedAt: ts("revoked_at"),
});

/** Occorrenze espanse di una delega. */
export const delegationSlots = pgTable(
  "delegation_slots",
  {
    id: id(),
    delegationId: uuid("delegation_id")
      .notNull()
      .references(() => delegations.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => fields.id),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    status: text("status", { enum: ["included", "excluded", "revoked"] as const })
      .notNull()
      .default("included"),
    exclusionReason: text("exclusion_reason"),
  },
  (t) => [
    index("delegation_slots_field_idx").on(t.fieldId, t.startAt),
    index("delegation_slots_delegation_idx").on(t.delegationId),
  ],
);

export const conflicts = pgTable("conflicts", {
  id: id(),
  bookingId: uuid("booking_id")
    .notNull()
    .references(() => bookings.id),
  reportedByUserId: uuid("reported_by_user_id").references(() => users.id),
  occupiedFrom: ts("occupied_from"),
  occupiedTo: ts("occupied_to"),
  reason: text("reason"),
  /** Motivo strutturato (closure | already_busy | other) e testo libero del gestore; `reason` resta scritta per compatibilita'. */
  reasonCode: text("reason_code"),
  details: text("details"),
  status: text("status", {
    enum: ["open", "replacement_offered", "replaced", "declined"] as const,
  })
    .notNull()
    .default("open"),
  replacementBookingId: uuid("replacement_booking_id").references(() => bookings.id),
  reportedAt: ts("reported_at").notNull().defaultNow(),
  resolvedAt: ts("resolved_at"),
});

/**
 * Avvisi della struttura (Trello #79, pensati anche per #63): testo libero che non annulla nulla.
 * Oggi solo con `booking_id` (avviso sulla prenotazione); `field_id` NULL = tutta la struttura. Rimozione logica con `removed_at`.
 */
export const notices = pgTable(
  "notices",
  {
    id: id(),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id),
    fieldId: uuid("field_id").references(() => fields.id),
    bookingId: uuid("booking_id").references(() => bookings.id),
    text: text("text").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: createdAt(),
    removedAt: ts("removed_at"),
    removedByUserId: uuid("removed_by_user_id").references(() => users.id),
    /** Periodo del problema (Trello #145): entrambi NULL = nessun intervallo; altrimenti `ends_at > starts_at`. */
    startsAt: ts("starts_at"),
    endsAt: ts("ends_at"),
  },
  (t) => [
    check("notices_interval_valid", sql`(${t.startsAt} IS NULL AND ${t.endsAt} IS NULL) OR (${t.startsAt} IS NOT NULL AND ${t.endsAt} IS NOT NULL AND ${t.endsAt} > ${t.startsAt})`),
    index("notices_booking_active_idx").on(t.bookingId).where(sql`${t.removedAt} IS NULL`),
    index("notices_structure_active_idx").on(t.structureId).where(sql`${t.removedAt} IS NULL AND ${t.bookingId} IS NULL`),
  ],
);

/**
 * Richieste di spostamento (Trello #79/#80, docs/01 §8): una sola `pending` per prenotazione. La prenotazione resta com'e'
 * finche' la controparte non accetta; il nuovo orario e' bloccato da una riga `external_events` (`source='move_hold'`).
 */
export const changeRequests = pgTable(
  "change_requests",
  {
    id: id(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => bookings.id),
    structureId: uuid("structure_id")
      .notNull()
      .references(() => structures.id),
    requestedBy: text("requested_by", { enum: ["player", "gestore"] as const }).notNull(),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id),
    fromFieldId: uuid("from_field_id")
      .notNull()
      .references(() => fields.id),
    fromStartAt: ts("from_start_at").notNull(),
    fromEndAt: ts("from_end_at").notNull(),
    toFieldId: uuid("to_field_id")
      .notNull()
      .references(() => fields.id),
    toStartAt: ts("to_start_at").notNull(),
    toEndAt: ts("to_end_at").notNull(),
    toPriceCents: integer("to_price_cents").notNull(),
    note: text("note"),
    status: text("status", { enum: ["pending", "accepted", "declined", "expired", "cancelled"] as const })
      .notNull()
      .default("pending"),
    declineReason: text("decline_reason"),
    holdEventId: uuid("hold_event_id").references(() => externalEvents.id),
    /** Quando parte la chiamata di ripiego alla controparte (S6b); `phoneAttempts` conta i tentativi. */
    fallbackAt: ts("fallback_at"),
    phoneAttempts: integer("phone_attempts").notNull().default(0),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
    resolvedAt: ts("resolved_at"),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id),
    resolvedChannel: text("resolved_channel"),
    /** Esito del vecchio orario scelto dal gestore che propone lo spostamento (Trello #103); NULL = proposta di prima del rilascio o del giocatore. */
    oldSlotOutcome: text("old_slot_outcome", { enum: ["busy", "closed", "open"] as const }),
    oldSlotNote: text("old_slot_note"),
    /** Che cosa succede se il giocatore rifiuta la proposta del gestore (Trello #111): `cancel` annulla la prenotazione, `keep` la lascia com'è. */
    onDecline: text("on_decline", { enum: ["keep", "cancel"] as const }).notNull().default("keep"),
  },
  (t) => [
    uniqueIndex("change_requests_pending_uq").on(t.bookingId).where(sql`${t.status} = 'pending'`),
    index("change_requests_status_idx").on(t.status, t.expiresAt),
    // griglia ancorata (Trello #117): gli spostamenti di una prenotazione
    index("change_requests_booking_idx").on(t.bookingId),
  ],
);

/* ───────────────────────── Notifiche, audit, idempotenza ───────────────────────── */

export const notificationsOutbox = pgTable(
  "notifications_outbox",
  {
    id: id(),
    kind: text("kind").notNull(),
    userId: uuid("user_id").references(() => users.id),
    structureId: uuid("structure_id").references(() => structures.id),
    bookingId: uuid("booking_id").references(() => bookings.id),
    channel: text("channel"),
    payload: jsonb("payload"),
    status: text("status", { enum: ["pending", "sent", "failed", "dry_run"] as const })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    providerRef: text("provider_ref"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    sentAt: ts("sent_at"),
  },
  (t) => [
    index("notifications_outbox_due_idx").on(t.status, t.nextAttemptAt),
    // Avanzamento per scheda (domain/progress.ts): righe di una verifica lette a ogni getSearch.
    index("notifications_outbox_check_idx").on(sql`(${t.payload}->>'checkId')`),
  ],
);

export const eventsAudit = pgTable(
  "events_audit",
  {
    id: id(),
    type: text("type").notNull(),
    actorUserId: uuid("actor_user_id"),
    actorRole: text("actor_role", { enum: ACTOR_ROLES }),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    payload: jsonb("payload"),
    operationId: uuid("operation_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("events_audit_entity_idx").on(t.entityType, t.entityId),
    index("events_audit_type_idx").on(t.type, t.createdAt),
  ],
);

export const idempotencyKeys = pgTable("idempotency_keys", {
  key: text("key").primaryKey(),
  scope: text("scope"),
  response: jsonb("response"),
  createdAt: createdAt(),
  expiresAt: ts("expires_at"),
});

/* ───────────────────────── Conversazioni e chat PWA ───────────────────────── */

export const conversations = pgTable(
  "conversations",
  {
    id: id(),
    channel: text("channel").notNull(),
    /** Chiave esterna del canale (chat id Telegram, numero WhatsApp, sessione PWA…). */
    externalKey: text("external_key").notNull(),
    userId: uuid("user_id").references(() => users.id),
    role: text("role", { enum: USER_ROLES }),
    /** Ambito (es. structureId per il gestore). */
    scope: jsonb("scope"),
    createdAt: createdAt(),
    lastActivityAt: ts("last_activity_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("conversations_channel_key_uq").on(t.channel, t.externalKey)],
);

/** Memoria del Joker: una per persona e ruolo, condivisa da tutte le sue chat (app, WhatsApp, Telegram). Trello #160. */
export const agentMemories = pgTable(
  "agent_memories",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: USER_ROLES }).notNull(),
    openaiConversationId: text("openai_conversation_id"),
    /** Canale dell'ultimo messaggio entrato in memoria: al cambio entra un segno di sistema. */
    lastChannel: text("last_channel"),
    /** Avvisi già raccontati al modello (massimo 50): due chat non li ripetono. */
    noticeKeys: jsonb("notice_keys").$type<string[]>().notNull().default([]),
    /** Pulizia di fine partita rimandata (qualche chat non quieta): la riprende il job. */
    cleanupDue: boolean("cleanup_due").notNull().default(false),
    /** Memoria da azzerare appena possibile (recupero account): note svuotate al prossimo uso. */
    resetDue: boolean("reset_due").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("agent_memories_user_role_uq").on(t.userId, t.role)],
);

/** Conversazioni OpenAI da cancellare (D76): la riga sparisce solo quando OpenAI conferma. Nessun riferimento alla persona. */
export const openaiDeletions = pgTable("openai_deletions", {
  openaiId: text("openai_id").primaryKey(),
  createdAt: createdAt(),
});

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["user", "assistant", "system"] as const }).notNull(),
    text: text("text"),
    widgets: jsonb("widgets"),
    /** Messaggio dell'utente: `tap` = pulsante o azione toccata (l'etichetta, non testo scritto). Nullo = scritto a mano. Serve alla pertinenza delle sessioni. */
    inputKind: text("input_kind", { enum: ["tap"] as const }),
    createdAt: createdAt(),
  },
  (t) => [index("chat_messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

/** Turni dell'agente che hanno chiamato il modello (tetto per account, finestre oraria e giornaliera). */
export const agentModelTurns = pgTable(
  "agent_model_turns",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [index("agent_model_turns_user_idx").on(t.userId, t.createdAt)],
);

/* ───────────────────────── Consumi (docs/07) ───────────────────────── */

/**
 * Sessione dell'utente con l'agente (docs/07, Trello #72): chat = messaggi di una conversazione senza pause oltre
 * `REPORT_CONVERSATION_IDLE_MIN`; voce = una chiamata (da `call.initiated` a `call.hangup`). Non e' un'operazione: la
 * `conversation_free` si chiude quando parte una ricerca e i consumi passano alla `search`, la sessione no.
 * Nessun testo dei messaggi: solo contatori, tempi e (fase D) pertinenza e spiegazione.
 */
export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: id(),
    kind: text("kind", { enum: SESSION_KINDS }).notNull(),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    actorRole: text("actor_role", { enum: ACTOR_ROLES }),
    channel: text("channel", { enum: OPERATION_CHANNELS }).notNull(),
    structureId: uuid("structure_id").references(() => structures.id, { onDelete: "set null" }),
    dataMode: text("data_mode", { enum: DATA_MODES }).notNull().default("demo"),
    /** Voce: id Call Control della chiamata (unico) e id di sessione Telnyx (detail records). */
    callControlId: text("call_control_id").unique(),
    telnyxSessionId: text("telnyx_session_id"),
    direction: text("direction", { enum: ["inbound", "outbound"] as const }),
    /** Voce: secondi di conversazione (da `answered` a `hangup`). */
    talkSeconds: integer("talk_seconds"),
    startedAt: ts("started_at").notNull().defaultNow(),
    lastActivityAt: ts("last_activity_at").notNull().defaultNow(),
    endedAt: ts("ended_at"),
    endReason: text("end_reason", { enum: SESSION_END_REASONS }),
    /** Contatori scritti al momento dei messaggi (il testo sparisce con `/nuova` e la pulizia D28). Voce: nullo finche' non letti dalla trascrizione. */
    messagesIn: integer("messages_in"),
    messagesOut: integer("messages_out"),
    /** L'agente ha smesso di rispondere: motivo e istante; un turno ammesso successivo li azzera. */
    blockedAt: ts("blocked_at"),
    blockReason: text("block_reason", { enum: SESSION_BLOCK_REASONS }),
    /** Fase D: pertinenza e spiegazione generata (mai citazioni dell'utente). */
    pertinence: text("pertinence", { enum: SESSION_PERTINENCES }).notNull().default("pending"),
    classifiedThrough: ts("classified_through"),
    explanation: text("explanation"),
    explanationSource: text("explanation_source", { enum: ["llm", "fallback"] as const }),
    explanationAt: ts("explanation_at"),
  },
  (t) => [
    // una sola sessione chat aperta per conversazione
    uniqueIndex("agent_sessions_open_conversation_uq").on(t.conversationId).where(sql`${t.endedAt} is null and ${t.conversationId} is not null`),
    index("agent_sessions_started_idx").on(t.startedAt),
    index("agent_sessions_user_idx").on(t.userId),
    index("agent_sessions_open_idx").on(t.lastActivityAt).where(sql`${t.endedAt} is null`),
  ],
);

export const operations = pgTable(
  "operations",
  {
    id: id(),
    type: text("type", { enum: OPERATION_TYPES }).notNull(),
    outcome: text("outcome", { enum: OPERATION_OUTCOMES }).notNull().default("open"),
    structureId: uuid("structure_id").references(() => structures.id),
    userId: uuid("user_id").references(() => users.id),
    actorRole: text("actor_role", { enum: ACTOR_ROLES }),
    channel: text("channel", { enum: OPERATION_CHANNELS }),
    searchId: uuid("search_id"),
    bookingId: uuid("booking_id"),
    checkId: uuid("check_id"),
    delegationId: uuid("delegation_id"),
    parentOperationId: uuid("parent_operation_id"),
    dataMode: text("data_mode", { enum: DATA_MODES }).notNull().default("demo"),
    startedAt: ts("started_at").notNull().defaultNow(),
    endedAt: ts("ended_at"),
  },
  (t) => [
    index("operations_structure_idx").on(t.structureId, t.startedAt),
    index("operations_type_idx").on(t.type),
    // ciclo di prenotazione (docs/07 §11): ricerca per searchId, per (tipo, bookingId) e discendenti per parent
    index("operations_search_idx").on(t.searchId),
    index("operations_type_booking_idx").on(t.type, t.bookingId),
    index("operations_parent_idx").on(t.parentOperationId),
  ],
);

/** Una riga per voce di listino; `version` + `contentHash` identificano la versione (docs/07 §2.3). */
export const priceList = pgTable(
  "price_list",
  {
    id: id(),
    version: text("version").notNull(),
    contentHash: text("content_hash").notNull(),
    validFrom: ts("valid_from").notNull().defaultNow(),
    provider: text("provider", { enum: USAGE_PROVIDERS }).notNull(),
    metric: text("metric").notNull(),
    model: text("model").notNull().default(""),
    unit: text("unit").notNull(),
    unitPriceMicros: bigint("unit_price_micros", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("EUR"),
    source: text("source"),
  },
  (t) => [uniqueIndex("price_list_entry_uq").on(t.version, t.provider, t.metric, t.model)],
);

export const usageEvents = pgTable(
  "usage_events",
  {
    id: id(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operations.id),
    provider: text("provider", { enum: USAGE_PROVIDERS }).notNull(),
    metric: text("metric").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    unit: text("unit").notNull(),
    model: text("model"),
    priceVersionId: uuid("price_version_id").references(() => priceList.id),
    costMicros: bigint("cost_micros", { mode: "number" }),
    missing: boolean("missing").notNull().default(false),
    missingReason: text("missing_reason"),
    providerRef: text("provider_ref"),
    occurredAt: ts("occurred_at").notNull().defaultNow(),
    dataMode: text("data_mode", { enum: DATA_MODES }).notNull().default("demo"),
    /**
     * Costo reale dal fornitore (riconciliazione, docs/07 §3): `actualCostMicros` in micro-euro (cambio `usdEurRate`),
     * `actualNativeMicros` + `actualCurrency` il valore grezzo. La stima (`costMicros`, `priceVersionId`) non si sovrascrive mai.
     */
    actualCostMicros: bigint("actual_cost_micros", { mode: "number" }),
    actualNativeMicros: bigint("actual_native_micros", { mode: "number" }),
    actualCurrency: text("actual_currency"),
    actualSource: text("actual_source"),
    reconciledAt: ts("reconciled_at"),
    /** Identificativo di sessione del fornitore (Telnyx `call_session_id`): lega all'evento le gambe dei detail records. */
    providerSessionRef: text("provider_session_ref"),
    /** Sessione dell'utente (`agent_sessions`) cui il consumo appartiene: solo l'uso dentro un suo turno o legato alla sua chiamata. */
    sessionId: uuid("session_id").references(() => agentSessions.id, { onDelete: "set null" }),
  },
  (t) => [
    index("usage_events_operation_idx").on(t.operationId),
    index("usage_events_session_idx").on(t.sessionId),
    index("usage_events_session_ref_idx").on(t.providerSessionRef),
    uniqueIndex("usage_events_dedupe_uq").on(t.provider, t.providerRef, t.metric),
  ],
);

/**
 * Righe dei detail records di Telnyx (docs/07 §3): solo i campi della whitelist, mai numeri di telefono.
 * `usageEventId` e' nullo finche' la riga non trova il suo evento (non abbinata, contata in /report/quality).
 */
export const providerCostRecords = pgTable(
  "provider_cost_records",
  {
    id: id(),
    /** messaging | call-control | ai-voice-assistant | verify */
    recordType: text("record_type").notNull(),
    recordId: text("record_id").notNull(),
    telnyxSessionId: text("telnyx_session_id"),
    callControlId: text("call_control_id"),
    direction: text("direction"),
    billingType: text("billing_type"),
    /** Solo verify: id del record messaging dell'SMS inviato per la verifica (verify_channel_id). */
    channelRef: text("channel_ref"),
    currency: text("currency").notNull(),
    nativeMicros: bigint("native_micros", { mode: "number" }).notNull(),
    rateMicros: bigint("rate_micros", { mode: "number" }),
    billedSec: integer("billed_sec"),
    occurredAt: ts("occurred_at").notNull(),
    usageEventId: uuid("usage_event_id").references(() => usageEvents.id, { onDelete: "set null" }),
    fetchedAt: ts("fetched_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("provider_cost_records_uq").on(t.recordType, t.recordId),
    index("provider_cost_records_session_idx").on(t.telnyxSessionId),
    index("provider_cost_records_occurred_idx").on(t.occurredAt),
    index("provider_cost_records_event_idx").on(t.usageEventId),
    index("provider_cost_records_channel_idx").on(t.channelRef),
  ],
);

/** Impostazioni globali modificabili dall'admin senza deploy: riga singleton (id = 1), solo gli override rispetto all'env. */
export const adminSettings = pgTable(
  "admin_settings",
  {
    id: integer("id").primaryKey().default(1),
    values: jsonb("values").$type<Record<string, number>>().notNull().default({}),
    version: integer("version").notNull().default(1),
    /** Manutenzione per ruolo (Trello #130): ferma tutti i canali in ingresso di quel ruolo. */
    maintenancePlayer: boolean("maintenance_player").notNull().default(false),
    maintenanceGestore: boolean("maintenance_gestore").notNull().default(false),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("admin_settings_singleton", sql`${t.id} = 1`)],
);

/**
 * Abbonamenti Stripe (Trello #116): una riga per abbonamento, `subject` dice se paga il piano del giocatore o l'abbonamento
 * di una struttura. Lo stato e' quello di Stripe; il piano/servizio si deriva dal webhook (billing/apply.ts).
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: id(),
    subject: text("subject", { enum: ["player", "structure"] as const }).notNull(),
    /** Chi paga (il cliente Stripe). */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    structureId: uuid("structure_id").references(() => structures.id, { onDelete: "cascade" }),
    stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
    stripePriceId: text("stripe_price_id"),
    status: text("status").notNull(),
    priceCents: integer("price_cents"),
    currentPeriodEnd: ts("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    lastPaymentFailed: boolean("last_payment_failed").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("subscriptions_subject_valid", sql`${t.subject} in ('player','structure')`),
    index("subscriptions_subject_user_idx").on(t.subject, t.userId),
    index("subscriptions_structure_idx").on(t.structureId),
  ],
);

/** Prezzo mensile corrente per piano (Trello #116): il Price Stripe che corrisponde all'impostazione dell'admin. */
export const stripePrices = pgTable("stripe_prices", {
  plan: text("plan", { enum: ["player", "gestore"] as const }).primaryKey(),
  amountCents: integer("amount_cents").notNull(),
  stripePriceId: text("stripe_price_id").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
