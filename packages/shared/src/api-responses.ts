/**
 * Schemi zod delle RISPOSTE HTTP (server e web). Le date viaggiano come stringhe ISO.
 * Un test di contratto del server (test/api/contract.test.ts) fa passare risposte reali da questi schemi.
 */
import { z } from "zod";
import { ENVIRONMENTS, FIELD_STATUSES, MOVE_ON_DECLINE, OLD_SLOT_OUTCOMES, PLAYER_PLANS, SEARCH_MODES, SEARCH_STATUSES, SERVICE_STATES, SESSION_BLOCK_REASONS, SESSION_END_REASONS, SESSION_KINDS, SESSION_PERTINENCES, SLOT_STATES, STRUCTURE_STATUSES, VIEW_OPTION_STATES } from "./domain";
import { FootballTypeSchema } from "./schemas";

const iso = z.string();
const footballType = FootballTypeSchema;
const missing = z.array(z.enum(["email", "phone", "identity"]));
const primaryChannel = z.enum(["telegram", "whatsapp", "email", "phone", "pwa"]);

/** Errore standard del giocatore/gestore: `{ error, ...extra }`. Le route admin usano `{ error: { code, message, fields? } }`. */
export const ApiErrorSchema = z
  .object({ error: z.union([z.string(), z.object({ code: z.string(), message: z.string().optional(), fields: z.unknown().optional() })]) })
  .passthrough();
export type ApiErrorBody = z.infer<typeof ApiErrorSchema>;

export const OkSchema = z.object({ ok: z.literal(true) });

export const GeocodeResponseSchema = z.object({
  results: z.array(
    z.object({
      label: z.string(),
      lat: z.number(),
      lng: z.number(),
      street: z.string().nullable(),
      houseNumber: z.string().nullable(),
      postalCode: z.string().nullable(),
      city: z.string().nullable(),
      province: z.string().nullable(),
    }),
  ),
});
export type GeocodeResponse = z.infer<typeof GeocodeResponseSchema>;

/* ───────────── Sessione e profilo ───────────── */

export const MeResponseSchema = z.object({
  user: z.object({ id: z.string().uuid(), name: z.string(), firstName: z.string().nullable().optional(), lastName: z.string().nullable().optional(), email: z.string(), role: z.enum(["player", "gestore"]), phone: z.string().nullable() }),
  verification: z.object({ email: z.boolean(), phone: z.boolean(), identity: z.boolean(), identityMethod: z.enum(["SPID", "CIE"]).nullable() }),
  missing,
  canBook: z.boolean(),
  primaryChannel,
  authMethods: z.array(z.object({ id: z.string(), type: z.enum(["password", "google"]), label: z.string().nullable(), createdAt: iso, lastUsedAt: iso.nullable() })),
  structures: z.array(z.object({ id: z.string().uuid(), name: z.string(), status: z.enum(STRUCTURE_STATUSES), serviceState: z.enum(SERVICE_STATES) })),
  /** Piano del giocatore (Trello #115); assente per gestore e admin. */
  playerPlan: z.enum(PLAYER_PLANS).nullable().optional(),
  /** Tutorial al primo accesso (Trello #64): true = l'utente ha scelto di non vederlo più all'apertura. */
  tutorialHidden: z.boolean(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** Risposta del login: `deletionCancelled` c'e' solo se la richiesta di eliminazione account pendente e' stata annullata. */
export const LoginResponseSchema = MeResponseSchema.extend({ deletionCancelled: z.boolean().optional() });
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

export const OtpRequestResponseSchema = z.object({ ok: z.literal(true), expiresAt: iso });
export type OtpRequestResponse = z.infer<typeof OtpRequestResponseSchema>;

export const ChannelsResponseSchema = z.object({
  channels: z.array(z.object({ provider: z.enum(["whatsapp", "telegram", "email"]), linked: z.boolean(), isPrimary: z.boolean(), linkedAt: iso.nullable(), available: z.boolean(), /** WhatsApp fuori dal piano del giocatore (Free): motivo distinto da `available`. */ planExcluded: z.boolean().optional() })),
  primary: primaryChannel,
  phone: z.object({ verified: z.boolean(), isPrimary: z.boolean() }).nullable(),
});
export type ChannelsResponse = z.infer<typeof ChannelsResponseSchema>;

export const TelegramLinkStartSchema = z.object({ status: z.literal("pending"), url: z.string(), expiresInSeconds: z.number() });
export const LinkStatusSchema = z.object({ status: z.string(), display: z.string().optional(), expiresAt: iso.optional() });
export const WhatsAppLinkStartSchema = z.object({ code: z.string(), linkUrl: z.string(), expiresAt: iso });

/* ───────────── Giocatore ───────────── */

export const CatalogResponseSchema = z.object({
  fields: z.array(
    z.object({
      fieldId: z.string().uuid(),
      fieldName: z.string(),
      structureId: z.string().uuid(),
      structureName: z.string(),
      footballType: z.number(),
      environment: z.enum(ENVIRONMENTS),
      priceCents: z.number(),
      lat: z.number().nullable(),
      lng: z.number().nullable(),
      city: z.string().nullable(),
      address: z.string().nullable(),
    }),
  ),
});
export type CatalogResponse = z.infer<typeof CatalogResponseSchema>;

/** Tab «Calendario» (D58): strutture attive con campi del formato, in ordine di preferenza del giocatore (le escluse in fondo). */
export const PlayerStructuresResponseSchema = z.object({
  structures: z.array(z.object({ id: z.string().uuid(), name: z.string(), calendarVisible: z.boolean() })),
});
export type PlayerStructuresResponse = z.infer<typeof PlayerStructuresResponseSchema>;

/** Stato di un inizio partita (90') per formato (D67): almeno un campo Disponibile, o non disponibile (occupato e sconosciuto non si distinguono). */
export const PLAYER_CALENDAR_STATES = ["available", "unavailable"] as const;
export type PlayerCalendarState = (typeof PLAYER_CALENDAR_STATES)[number];

/** Calendario di una struttura per formato, settimana lunedì–domenica (D58). Spento dal gestore → solo `visible: false`. */
export const PlayerCalendarResponseSchema = z.discriminatedUnion("visible", [
  z.object({ visible: z.literal(false) }),
  z.object({
    visible: z.literal(true),
    timezone: z.string(),
    /** Lunedì della settimana (YYYY-MM-DD, ora locale della struttura). */
    week: z.string(),
    /** Orari di gioco (HH:MM). */
    openingTime: z.string(),
    closingTime: z.string(),
    /** Inizi non passati, a :00/:30, da apertura a chiusura-90'. */
    starts: z.array(z.object({ startAt: z.string(), state: z.enum(PLAYER_CALENDAR_STATES) })),
  }),
]);
export type PlayerCalendarResponse = z.infer<typeof PlayerCalendarResponseSchema>;

/** Dove sta il contatto con la struttura per un'opzione in attesa (Trello: stato dinamico nelle card). */
export const OPTION_PROGRESS_STEPS = ["sending", "sent", "callScheduled", "calling", "noAnswerRetry", "choosingField"] as const;
export const OptionProgressSchema = z.object({
  step: z.enum(OPTION_PROGRESS_STEPS),
  /** Numero del tentativo di chiamata (`calling`). */
  attempt: z.number().optional(),
  /** Orario previsto della chiamata o della richiamata (`callScheduled`, `noAnswerRetry`). */
  at: iso.optional(),
});
export type OptionProgress = z.infer<typeof OptionProgressSchema>;

/** One row per structure (the legs of its fields, aggregated): the player chooses structures, not fields. */
export const SearchOptionSchema = z.object({
  structureId: z.string().uuid(),
  structureName: z.string(),
  rank: z.number(),
  state: z.enum(VIEW_OPTION_STATES),
  /** The leg to accept or decline (state `available`); null otherwise. */
  optionId: z.string().uuid().nullable(),
  /** The assigned field (available or booked); null until the manager has chosen. */
  fieldId: z.string().uuid().nullable(),
  fieldName: z.string().nullable(),
  fieldCount: z.number(),
  /** Ids dei campi della struttura nella ricerca (per mostrare gli avvisi di campo). */
  fieldIds: z.array(z.string().uuid()),
  /** Price of the assigned field; null while a range applies. */
  priceCents: z.number().nullable(),
  priceMinCents: z.number(),
  priceMaxCents: z.number(),
  footballType: z.number(),
  /** Foto del campo assegnato, o del campo che rappresenta il formato nella struttura; null = nessuna foto. */
  photoUrl: z.string().nullable(),
  /** Stato del contatto con la struttura mentre l'opzione e' `pending`; null altrimenti. */
  progress: OptionProgressSchema.nullable(),
  /** Esito finale di un'opzione non disponibile: struttura che non ha risposto (`noAnswer`) o chiusa (`closed`); null altrimenti. */
  outcome: z.enum(["noAnswer", "closed"]).nullable(),
  /** Motivo scritto dal gestore per la chiusura (solo `closed`, nota unica); null altrimenti. */
  closedReason: z.string().nullable(),
  /** Motivo «Altro» scritto dal gestore per un'occupazione (Trello #125, D56): lo legge chiunque cerchi quell'orario; null (o assente, server piu' vecchio) altrimenti. */
  unavailableReason: z.string().nullish(),
  startAt: iso,
  endAt: iso,
  /** Orario alternativo proposto da un «no» della struttura (Trello #99): l'inizio richiesto; null (o assente, server piu' vecchio) per una proposta normale. */
  alternativeTo: iso.nullish(),
});
export const SearchViewSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(SEARCH_STATUSES),
  mode: z.enum(SEARCH_MODES),
  startAt: iso,
  endAt: iso,
  createdAt: iso,
  effectiveFirstChoiceStructureId: z.string().nullable(),
  snapshot: z.unknown(),
  exhausted: z.boolean(),
  bookingId: z.string().nullable(),
  options: z.array(SearchOptionSchema),
});
export type SearchView = z.infer<typeof SearchViewSchema>;
export const SearchResponseSchema = z.object({ search: SearchViewSchema });
export const ActiveSearchResponseSchema = z.object({ search: SearchViewSchema.nullable() });

export const StructureProfileSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  orderedStructureIds: z.array(z.string()),
  excludedStructureIds: z.array(z.string()),
});
export type StructureProfile = z.infer<typeof StructureProfileSchema>;
export const StructureProfilesResponseSchema = z.object({ profiles: z.array(StructureProfileSchema) });
export type StructureProfilesResponse = z.infer<typeof StructureProfilesResponseSchema>;

export const SearchPreviewResponseSchema = z.object({
  /** Profilo di strutture usato come base; null = preferenza personale. */
  profile: z.object({ id: z.string(), name: z.string() }).nullable(),
  startAt: iso,
  endAt: iso,
  mode: z.enum(SEARCH_MODES),
  criteria: z.object({
    footballType: z.number().nullable().optional(),
    environment: z.enum(ENVIRONMENTS).nullable().optional(),
    maxPriceCents: z.number().nullable().optional(),
    radiusKm: z.number(),
    location: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(),
  }),
  effectiveFirstChoiceStructureId: z.string().nullable(),
  orderedStructureIds: z.array(z.string()),
  excludedStructureIds: z.array(z.string()),
  list: z.array(
    z.object({
      structureId: z.string(),
      structureName: z.string(),
      rank: z.number(),
      fieldIds: z.array(z.string()),
      fieldNames: z.array(z.string()),
      minPriceCents: z.number(),
      maxPriceCents: z.number(),
      environments: z.array(z.enum(ENVIRONMENTS)),
      distanceKm: z.number().nullable(),
      /** Foto del campo preferito (o primo attivo) per il formato cercato; null senza foto. */
      photoUrl: z.string().nullable(),
      /** Nello slot cercato: tutti i campi corrispondenti chiusi («closed») o occupati/chiusi/esterni («unavailable»); null = c'è posto. */
      availability: z.enum(["closed", "unavailable"]).nullable(),
      /** Il motivo scritto dal gestore (solo con availability «closed» e un solo motivo distinto). */
      closedReason: z.string().nullable(),
      /** Il motivo «Altro» di un'occupazione (Trello #125): solo con availability «unavailable» e un solo testo distinto. */
      unavailableReason: z.string().nullish(),
    }),
  ),
  /** Le strutture che passano i filtri (formato, ambiente, prezzo, raggio), anche quelle escluse dal profilo, in ordine di preferenza. */
  candidates: z.array(
    z.object({
      structureId: z.string(),
      structureName: z.string(),
      fieldIds: z.array(z.string()),
      fieldNames: z.array(z.string()),
      minPriceCents: z.number(),
      maxPriceCents: z.number(),
      environments: z.array(z.enum(ENVIRONMENTS)),
      distanceKm: z.number().nullable(),
      photoUrl: z.string().nullable(),
      /** false = esclusa dal profilo (o dalla scelta di questa ricerca). */
      included: z.boolean(),
      /** Nello slot cercato: «closed» (tutti i campi chiusi), «unavailable» (tutti occupati, chiusi o esterni), null = c'è posto. */
      availability: z.enum(["closed", "unavailable"]).nullable(),
      /** Il motivo scritto dal gestore (solo con availability «closed» e un solo motivo distinto). */
      closedReason: z.string().nullable(),
      /** Il motivo «Altro» di un'occupazione (Trello #125): solo con availability «unavailable» e un solo testo distinto. */
      unavailableReason: z.string().nullish(),
    }),
  ),
  /** Tutte le strutture del catalogo nell'ordine di preferenza completato (prima le ordinate, poi per nome). */
  fullOrder: z.array(z.string()),
  verification: z.object({ ok: z.boolean(), missing }),
});
export type SearchPreviewResponse = z.infer<typeof SearchPreviewResponseSchema>;

export const AcceptOptionResponseSchema = z.object({ status: z.literal("booked"), bookingId: z.string().uuid(), code: z.string(), duplicate: z.boolean() });
export type AcceptOptionResponse = z.infer<typeof AcceptOptionResponseSchema>;

/** Indirizzo della struttura (dal dettaglio prenotazione: niente ricerche nel catalogo). */
export const StructureAddressSchema = z.object({
  street: z.string().nullable(),
  streetNumber: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  province: z.string().nullable(),
  entranceNotes: z.string().nullable(),
});
export type StructureAddress = z.infer<typeof StructureAddressSchema>;

/** Audit dell'annullamento (null = prenotazione non annullata). `structureReason` e' il motivo scritto dal gestore, se c'e' stato un problema. */
export const CancellationSchema = z
  .object({
    by: z.enum(["player", "gestore", "system"]).nullable(),
    reason: z.enum(["player", "conflict", "replaced", "structure"]).nullable(),
    structureReason: z.object({ code: z.string(), details: z.string().nullable(), fromClosure: z.boolean() }).nullable(),
  })
  .nullable();
export type Cancellation = z.infer<typeof CancellationSchema>;

/** Avviso attivo della struttura su una prenotazione (i rimossi non compaiono). */
export const BookingNoteViewSchema = z.object({ id: z.string(), text: z.string(), createdAt: iso });
export type BookingNoteView = z.infer<typeof BookingNoteViewSchema>;
/** Avviso vivo di una struttura (fieldId null) o di un campo (Trello #63). */
export const StructureNoticeViewSchema = z.object({ id: z.string(), text: z.string(), fieldId: z.string().nullable(), fieldName: z.string().nullable(), createdAt: iso, startsAt: iso.nullable(), endsAt: iso.nullable() });
export type StructureNoticeView = z.infer<typeof StructureNoticeViewSchema>;
export const StructureNoticesResponseSchema = z.object({ notices: z.array(StructureNoticeViewSchema), alertDays: z.number().int() });
export const PlayerNoticesResponseSchema = z.object({ notices: z.record(z.string(), z.array(StructureNoticeViewSchema)) });
export const StructureNoticeCreatedSchema = z.object({ status: z.enum(["applied", "duplicate"]), noticeId: z.string().optional() });

/** Richiesta di spostamento in attesa (una al massimo per prenotazione; le chiuse non compaiono). */
export const MoveRequestViewSchema = z.object({
  id: z.string().uuid(),
  requestedBy: z.enum(["player", "gestore"]),
  status: z.enum(["pending", "accepted", "declined", "expired", "cancelled"]),
  toStartAt: iso,
  toEndAt: iso,
  toFieldId: z.string().uuid(),
  toFieldName: z.string(),
  toPriceCents: z.number(),
  note: z.string().nullable(),
  /** Esito del vecchio orario scelto dal gestore (solo per le richieste del gestore; mai al giocatore). */
  oldSlot: z.object({ outcome: z.enum(OLD_SLOT_OUTCOMES), note: z.string().nullable() }).nullable().optional(),
  /** Che cosa succede se il giocatore rifiuta (solo richieste del gestore; assente nelle app già installate = `keep`). */
  onDecline: z.enum(MOVE_ON_DECLINE).optional(),
});
export type MoveRequestView = z.infer<typeof MoveRequestViewSchema>;

export const BookingSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  status: z.enum(["BOOKED", "CONFLICT_REPORTED", "CANCELLED"]),
  origin: z.enum(["cecampo", "external"]),
  startAt: iso,
  endAt: iso,
  priceCents: z.number(),
  structureId: z.string().uuid(),
  structureName: z.string(),
  structureAddress: StructureAddressSchema,
  fieldId: z.string().uuid(),
  fieldName: z.string(),
  searchId: z.string().nullable(),
  cancellationFreeWindowMinutes: z.number().nullable(),
  conflict: z
    .object({ id: z.string(), status: z.string(), reason: z.string().nullable(), reasonCode: z.string().nullable(), details: z.string().nullable() })
    .nullable(),
  /** Annullata perché nessuna alternativa è stata autorizzata dopo il problema della struttura. */
  cancelledAfterConflict: z.boolean(),
  cancellation: CancellationSchema,
  /** «Cerca un altro campo» offerto: annullata dalla struttura, prima dell'inizio, una sola volta. */
  retrySearchAvailable: z.boolean().optional(),
  /** Avvisi attivi della struttura, dal piu' vecchio. */
  notes: z.array(BookingNoteViewSchema),
  /** Richiesta di spostamento in attesa, altrimenti null. */
  moveRequest: MoveRequestViewSchema.nullable().optional(),
  createdAt: iso,
});
export type Booking = z.infer<typeof BookingSchema>;
export const BookingsResponseSchema = z.object({ bookings: z.array(BookingSchema) });
export const BookingResponseSchema = z.object({ booking: BookingSchema });

export const AlternativesResponseSchema = z.object({
  conflictId: z.string(),
  options: z.array(z.object({ fieldId: z.string(), structureId: z.string(), structureName: z.string(), fieldName: z.string(), startAt: iso, endAt: iso, priceCents: z.number(), priceDiffCents: z.number(), footballType: z.number(), photoUrl: z.string().nullable(), availability: z.enum(["available", "needs_verification"]) })),
});
export type AlternativesResponse = z.infer<typeof AlternativesResponseSchema>;
export const DeclinedResponseSchema = z.object({ status: z.literal("declined") });
export const BookingNoteResponseSchema = z.object({ status: z.enum(["applied", "duplicate"]), noteId: z.string().optional() });
/** Esito di una richiesta, di una risposta o di un ritiro di spostamento. */
export const MoveRequestResponseSchema = z.object({ status: z.enum(["requested", "duplicate"]), requestId: z.string().uuid().optional() });
export const MoveAnswerResponseSchema = z.object({ status: z.enum(["accepted", "declined", "duplicate"]), /** Il rifiuto ha annullato la prenotazione (proposta del gestore con `onDecline: "cancel"`, Trello #111). */ cancelled: z.boolean().optional() });
export const MoveCancelResponseSchema = z.object({ status: z.enum(["cancelled", "duplicate"]) });
export const BookingCancelResponseSchema = z.object({ status: z.enum(["cancelled", "duplicate"]) });
export const RetrySearchResponseSchema = z.object({ status: z.enum(["started", "already_started"]), searchId: z.string().uuid() });
export const ReplacedResponseSchema = z.object({ status: z.literal("replaced"), newBookingId: z.string(), code: z.string() });

/* ───────────── Gestore ───────────── */

export const GestoreStructureSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: z.enum(STRUCTURE_STATUSES),
  serviceState: z.enum(SERVICE_STATES),
  street: z.string().nullable(),
  streetNumber: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  province: z.string().nullable(),
  entranceNotes: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  coordinatesVerified: z.boolean(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  openingTime: z.string(),
  closingTime: z.string(),
  timezone: z.string(),
  cancellationFreeWindowMinutes: z.number().nullable(),
  /** Calendario visibile ai giocatori nella tab «Calendario» (D58). */
  playerCalendarVisible: z.boolean(),
  /** false => la struttura non entra nei filtri per distanza (docs/03 §1). */
  geocoded: z.boolean(),
});
export const GestoreFieldSchema = z.object({
  id: z.string().uuid(),
  structureId: z.string().uuid(),
  name: z.string(),
  footballType,
  environment: z.enum(ENVIRONMENTS),
  surface: z.string().nullable(),
  price90Cents: z.number(),
  status: z.enum(FIELD_STATUSES),
  photoUrl: z.string().nullable(),
  preferred: z.boolean(),
});
export const CallWindowsViewSchema = z.object({
  timezone: z.string(),
  windows: z.array(z.object({ id: z.string(), dayOfWeek: z.number(), startMinute: z.number(), endMinute: z.number() })),
  exceptions: z.array(z.object({ id: z.string(), date: z.string(), startMinute: z.number(), endMinute: z.number(), enabled: z.boolean(), note: z.string().nullish() })),
});
/** Invito del gestore: email, nome (sola lettura) e indirizzo attuale della struttura, da correggere in registrazione. */
export const GestoreInviteInfoSchema = z.object({
  email: z.string(),
  structureName: z.string(),
  street: z.string().nullable(),
  streetNumber: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  province: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
});
export type GestoreInviteInfo = z.infer<typeof GestoreInviteInfoSchema>;

export const GestoreStructureResponseSchema = z.object({ structure: GestoreStructureSchema, fields: z.array(GestoreFieldSchema), callWindows: CallWindowsViewSchema });
export type GestoreStructureResponse = z.infer<typeof GestoreStructureResponseSchema>;

export const GestoreCheckSchema = z.object({
      id: z.string().uuid(),
      status: z.string(),
      structureId: z.string(),
      structureName: z.string(),
      /** The check is per structure and format: the field is known only once answered. */
      fieldId: z.string().nullable(),
      /** The answered field's name, or the format label («calcio a 5») while the field is still to choose. */
      fieldName: z.string(),
      footballType: z.number().int(),
      /** Fields asked about (`ord` is the stable index of the choice buttons). */
      candidates: z.array(z.object({ fieldId: z.string(), name: z.string(), ord: z.number().int(), dropped: z.boolean(), wanted: z.boolean() })),
      /** «Yes» received, field still to choose. */
      yesAt: iso.nullable(),
      startAt: iso,
      endAt: iso,
      requestedAt: iso,
      answer: z.enum(["yes", "no"]).nullable(),
      /** Channel of the answer or of the «yes» received («voice» = the call); null while nobody answered. */
      answeredVia: z.string().nullish(),
});
export type GestoreCheck = z.infer<typeof GestoreCheckSchema>;
export const GestoreChecksResponseSchema = z.object({
  checks: z.array(GestoreCheckSchema),
  /** Pending list only: how many pending checks there are in all (the list stops at 100). Older servers omit it. */
  total: z.number().int().optional(),
});
export type GestoreChecksResponse = z.infer<typeof GestoreChecksResponseSchema>;
export const GestoreMoveRequestItemSchema = z.object({
  id: z.string(),
  bookingId: z.string(),
  code: z.string(),
  playerName: z.string().nullable(),
  structureId: z.string(),
  structureName: z.string(),
  /** The booking's current field. */
  fieldId: z.string(),
  fieldName: z.string(),
  toFieldId: z.string(),
  toFieldName: z.string(),
  fromStartAt: iso,
  fromEndAt: iso,
  toStartAt: iso,
  toEndAt: iso,
  /** The booking's current price. */
  priceCents: z.number().int(),
  toPriceCents: z.number().int(),
  note: z.string().nullable(),
  expiresAt: iso,
});
export type GestoreMoveRequestItem = z.infer<typeof GestoreMoveRequestItemSchema>;
export const GestoreMoveRequestsResponseSchema = z.object({
  moveRequests: z.array(GestoreMoveRequestItemSchema),
  /** How many pending player requests there are in all (the list stops at 100). */
  total: z.number().int(),
});
export type GestoreMoveRequestsResponse = z.infer<typeof GestoreMoveRequestsResponseSchema>;
export const GestoreCheckResponseSchema = z.object({ check: GestoreCheckSchema });
export type GestoreCheckResponse = z.infer<typeof GestoreCheckResponseSchema>;
export const CheckAnswerResponseSchema = z.object({
  status: z.enum(["applied", "duplicate"]),
  /** «Yes» recorded but the field is still to choose. */
  needsField: z
    .object({
      checkId: z.string(),
      structureName: z.string(),
      footballType: z.number().int(),
      startAt: iso,
      endAt: iso,
      choices: z.array(z.object({ ord: z.number().int(), fieldId: z.string(), name: z.string() })),
    })
    .optional(),
  /** The «yes» booked the slot: no notice follows, this is it (text rendered by the server). */
  booked: z.object({ bookingId: z.string(), title: z.string(), text: z.string() }).optional(),
  /** A «no» with `freeSlot`: `opened` = something was really written as Disponibile, `full` = the whole interval was, `offered` = searches offered the alternative. */
  alternative: z.object({ opened: z.boolean(), full: z.boolean(), offered: z.number().int() }).optional(),
});

export type CheckAnswerResponse = z.infer<typeof CheckAnswerResponseSchema>;
export const CalendarResponseSchema = z.object({
  fieldId: z.string(),
  structureId: z.string(),
  timezone: z.string(),
  /** Orari di gioco della struttura (HH:MM). Un server vecchio li omette. */
  openingTime: z.string().optional(),
  closingTime: z.string().optional(),
  /** Una voce per mezz'ora allineata a :00/:30 (Trello #123), dall'apertura (per difetto) alla chiusura (per eccesso), allargata agli eventi che escono. */
  slots: z.array(
    z.object({
      startAt: iso,
      endAt: iso,
      state: z.union([z.enum(SLOT_STATES), z.literal("BOOKED"), z.literal("CONFLICT_REPORTED")]),
      symbol: z.string(),
      labelKey: z.string(),
      checking: z.boolean(),
      bookingId: z.string().optional(),
      bookingCode: z.string().optional(),
      bookingOrigin: z.enum(["cecampo", "external"]).optional(),
      /** Orari veri della prenotazione mostrata: la cella e' una mezz'ora, la prenotazione puo' non essere allineata. */
      bookingStartAt: iso.optional(),
      bookingEndAt: iso.optional(),
      externalEventIds: z.array(z.string()),
      /** Slot blocked only by a pending move request's hold (state stays EXTERNAL_BUSY); the booking being moved. Older servers omit it. */
      moveHold: z.object({ bookingId: z.string(), requestedBy: z.enum(["player", "gestore"]) }).optional(),
      /** Booked slot whose booking has a pending move request, and who asked. Older servers omit it. */
      movePending: z.enum(["player", "gestore"]).optional(),
    }),
  ),
  externalEvents: z.array(z.object({ id: z.string(), fieldId: z.string(), startAt: iso, endAt: iso, kind: z.enum(["busy", "closed"]), note: z.string().nullable(), source: z.string().nullable(), /** `move_hold` blocks only: the booking being moved. */ bookingId: z.string().optional(), structureWide: z.boolean(), wholeDay: z.boolean(), /** Ricorrenza (#112): le occorrenze della stessa serie hanno lo stesso id. */ seriesId: z.string().nullish() })),
});
export type CalendarResponse = z.infer<typeof CalendarResponseSchema>;

export const ClosureResponseSchema = z.object({ status: z.string(), conflictBookingIds: z.array(z.string()) });
export const ClosurePreviewResponseSchema = z.object({
  bookings: z.array(z.object({ id: z.string(), code: z.string(), fieldName: z.string(), startAt: iso, endAt: iso })),
  /** Hash of the listed bookings, to send back with the confirmation. Older servers omit it. */
  previewToken: z.string().optional(),
});
export const ClosureReopenResponseSchema = z.object({ status: z.string(), /** Con `series: "from"`: le occorrenze (giorni) liberate. */ released: z.number().optional() });

export const ExternalEventResponseSchema = z.object({
  status: z.string(),
  eventId: z.string().optional(),
  conflictBookingIds: z.array(z.string()),
  /** Mezz'ore rese Disponibili da un accorciamento (PATCH con `open`); il nome resta per compatibilità. */
  openedSlots: z.number().optional(),
});
/** Esito di DELETE /external-events/:id: con `?open=1` dice quante mezz'ore sono tornate Disponibili (`openedSlots`, nome storico). */
export const ExternalEventReleaseResponseSchema = z.object({ status: z.string(), openedSlots: z.number().optional(), /** Con `?series=from`: le occorrenze (giorni) liberate. */ released: z.number().optional() });
export const ExternalEventsBatchResponseSchema = z.object({ status: z.string(), eventIds: z.array(z.string()), conflictBookingIds: z.array(z.string()) });

/** Trello #112: anteprima di una ricorrenza di occupazione o chiusura (conteggi per giorno x campo). */
export const RecurringEventsPreviewSchema = z.object({
  days: z.number(),
  total: z.number(),
  included: z.number(),
  skipped: z.object({ exception: z.number(), past: z.number(), taken: z.number(), held: z.number(), booked: z.number() }),
  bookings: z.array(z.object({ id: z.string(), code: z.string(), fieldName: z.string(), startAt: iso, endAt: iso })),
  previewToken: z.string().optional(),
});
export type RecurringEventsPreview = z.infer<typeof RecurringEventsPreviewSchema>;
export const RecurringEventsCreatedSchema = z.object({
  status: z.string().optional(),
  seriesId: z.string(),
  created: z.number(),
  cancelledBookingIds: z.array(z.string()),
  preview: RecurringEventsPreviewSchema,
});
export type RecurringEventsCreated = z.infer<typeof RecurringEventsCreatedSchema>;

export const DelegationPreviewResponseSchema = z.object({
  /** Mezz'ore (celle) da segnare disponibili / escluse; `slots` elenca tratti contigui con lo stesso esito. */
  included: z.number(),
  excluded: z.number(),
  /** Minuti veri delle mezz'ore incluse / escluse (per «12 h 30 min»). Un server vecchio li omette. */
  includedMinutes: z.number().optional(),
  excludedMinutes: z.number().optional(),
  slots: z.array(z.object({ fieldId: z.string(), startAt: iso, endAt: iso, status: z.enum(["included", "excluded"]), reason: z.string().optional() })),
  /** Solo con `overwrite`: codice delle prenotazioni che la scrittura annullerebbe e il loro numero. */
  previewToken: z.string().optional(),
  bookings: z.number().optional(),
});
export type DelegationPreviewResponse = z.infer<typeof DelegationPreviewResponseSchema>;
export const DelegationCreatedResponseSchema = z.object({
  delegationId: z.string(),
  preview: DelegationPreviewResponseSchema,
  /** `applied` | `duplicate` (ripetizione con la stessa chiave). */
  status: z.string().optional(),
  cancelledBookingIds: z.array(z.string()).optional(),
});
export type DelegationCreatedResponse = z.infer<typeof DelegationCreatedResponseSchema>;
export const DelegationsResponseSchema = z.object({
  delegations: z.array(z.object({ id: z.string(), structureId: z.string(), kind: z.enum(["single", "multiple", "recurring"]), status: z.enum(["active", "revoked"]), rule: z.unknown(), createdAt: iso, revokedAt: iso.nullable(), includedSlots: z.number() })),
});
export const DelegationRevokeResponseSchema = z.object({ status: z.string(), revoked: z.number(), keptBooked: z.number() });

export const GestoreBookingDetailSchema = z.object({
  booking: z.object({
    id: z.string(),
    code: z.string(),
    status: z.enum(["BOOKED", "CONFLICT_REPORTED", "CANCELLED"]),
    origin: z.enum(["cecampo", "external"]),
    structureId: z.string(),
    structureName: z.string(),
    structureAddress: StructureAddressSchema,
    fieldId: z.string(),
    fieldName: z.string(),
    startAt: iso,
    endAt: iso,
    priceCents: z.number(),
    createdAt: iso,
    /** Dati autorizzati: disponibili solo dopo il commit. */
    player: z.object({ name: z.string(), phone: z.string().nullable() }).nullable(),
    conflicts: z.array(z.object({ id: z.string(), status: z.string(), reason: z.string().nullable(), reasonCode: z.string().nullable(), details: z.string().nullable(), reportedAt: iso })),
    cancellation: CancellationSchema,
    /** Avvisi attivi inviati al giocatore, dal piu' vecchio. */
    notes: z.array(BookingNoteViewSchema),
    /** Richiesta di spostamento in attesa, altrimenti null. */
    moveRequest: MoveRequestViewSchema.nullable().optional(),
    timeline: z.array(z.object({ type: z.string(), at: iso })),
  }),
});
export type GestoreBookingDetail = z.infer<typeof GestoreBookingDetailSchema>;
export const GestoreBookingsResponseSchema = z.object({
  bookings: z.array(z.object({ id: z.string(), code: z.string(), status: z.string(), origin: z.string(), structureId: z.string(), structureName: z.string(), fieldId: z.string(), fieldName: z.string(), startAt: iso, endAt: iso, priceCents: z.number(), seen: z.boolean().optional(), playerName: z.string().nullable().optional() })),
  /** Istante del server preso prima della query: si rimanda a `/bookings/seen` come `before` (Trello #119). Assente sui server vecchi. */
  asOf: iso.optional(),
});
/** Prenotazioni CeCampo nuove, non ancora lette nella campanella (Trello #119). */
export const GestoreBookingsUnseenResponseSchema = z.object({ total: z.number() });
export const GestoreBookingsSeenResponseSchema = z.object({ seen: z.number() });

export const GestoreChannelsResponseSchema = ChannelsResponseSchema.extend({
  contactPhone: z.string().nullable(),
  callWindows: CallWindowsViewSchema,
});
export type GestoreChannelsResponse = z.infer<typeof GestoreChannelsResponseSchema>;

/** Abbonamento Stripe (Trello #116): per ora sempre `{available:false, subscription:null}`. */
export const BillingInfoSchema = z.object({
  available: z.boolean(),
  subscription: z.object({ status: z.string(), currentPeriodEnd: z.string().nullable(), cancelAtPeriodEnd: z.boolean() }).nullable(),
});
export type BillingInfo = z.infer<typeof BillingInfoSchema>;

/** Indirizzo Stripe (Checkout o portale) a cui mandare l'utente. */
export const BillingUrlSchema = z.object({ url: z.string().url() });
export type BillingUrl = z.infer<typeof BillingUrlSchema>;

export const PlayerPlanResponseSchema = z.object({
  plan: z.enum(PLAYER_PLANS),
  planChangedAt: iso.nullable(),
  trialStartedAt: iso.nullable(),
  trialDays: z.number(),
  trialEndsAt: iso.nullable(),
  daysRemaining: z.number().nullable(),
  priceEur: z.number(),
  whatsappIncluded: z.boolean(),
  /** Tetto giornaliero di token: solo nel piano gratuito. */
  dailyTokenCap: z.number().nullable(),
  /** Utilizzo di oggi del tetto AI (solo Free): percentuale intera 0–100, mai i token; `resetsAt` = prossima mezzanotte Europe/Rome. */
  usage: z.object({ pct: z.number().int().min(0).max(100), reached: z.boolean(), resetsAt: iso }).nullable(),
  billing: BillingInfoSchema,
});
export type PlayerPlanResponse = z.infer<typeof PlayerPlanResponseSchema>;

export const AdminPlayerRowSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  phoneE164: z.string().nullable(),
  createdAt: iso,
  plan: z.enum(PLAYER_PLANS),
  trialEndsAt: iso.nullable(),
  planChangedAt: iso.nullable(),
});
export type AdminPlayerRow = z.infer<typeof AdminPlayerRowSchema>;
export const AdminPlayersResponseSchema = z.object({ players: z.array(AdminPlayerRowSchema), total: z.number() });
export type AdminPlayersResponse = z.infer<typeof AdminPlayersResponseSchema>;

export const ServiceStateResponseSchema = z.object({
  structureId: z.string(),
  serviceState: z.enum(SERVICE_STATES),
  changedAt: iso.nullable(),
  trialStartedAt: iso.nullable(),
  trialDays: z.number(),
  daysRemaining: z.number().nullable(),
  trialEndsAt: iso.nullable(),
  /** `expired` dopo un abbonamento pagato («Abbonamento terminato») e non dopo la sola prova («Prova terminata»). */
  endedAfterPaid: z.boolean(),
  priceEur: z.number(),
  billing: BillingInfoSchema,
});
export type ServiceStateResponse = z.infer<typeof ServiceStateResponseSchema>;

/** Contatore «Consumi {agentName}» (docs/07 §6). */

/* ───────────── Admin ───────────── */

export const AdminStructureSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: z.enum(STRUCTURE_STATUSES),
  serviceState: z.enum(SERVICE_STATES),
  street: z.string().nullable(),
  streetNumber: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  province: z.string().nullable(),
  country: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  coordinatesVerified: z.boolean(),
  timezone: z.string(),
  internalNotes: z.string().nullable(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  preferredChannel: z.enum(["whatsapp", "telegram", "email"]).nullable(),
  cancellationFreeWindowMinutes: z.number().nullable(),
  playerCalendarVisible: z.boolean(),
  operationalAuthorizationAt: iso.nullable(),
  managerUserId: z.string().nullable(),
  version: z.number(),
  createdAt: iso,
  updatedAt: iso,
});
export const ActivationChecklistSchema = z.object({ canActivate: z.boolean(), blocking: z.array(z.string()), warnings: z.array(z.string()) });
export const AdminStructureListSchema = z.object({
  stats: z.object({
    total: z.number(),
    byStatus: z.record(z.number()),
    fields: z.number(),
    footballTypes: z.array(z.number()),
    toComplete: z.object({ count: z.number(), firstReason: z.string().nullable() }),
  }),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
  items: z.array(z.object({ id: z.string(), name: z.string(), city: z.string().nullable(), address: z.string().nullable(), status: z.enum(STRUCTURE_STATUSES), serviceState: z.enum(SERVICE_STATES), fieldCount: z.number(), footballTypes: z.array(z.number()), incomplete: z.boolean().nullable(), updatedAt: iso })),
});
export type AdminStructureList = z.infer<typeof AdminStructureListSchema>;
/** Abbonamento della struttura per la scheda admin (Trello #116); `subscription` null = nessun abbonamento Stripe. */
export const AdminStructureBillingSchema = z.object({
  trialEndsAt: iso.nullable(),
  stripeCustomerId: z.string().nullable(),
  subscription: z
    .object({
      status: z.string(),
      currentPeriodEnd: iso.nullable(),
      cancelAtPeriodEnd: z.boolean(),
      priceCents: z.number().int().nullable(),
      lastPaymentFailed: z.boolean(),
    })
    .nullable(),
});
export type AdminStructureBilling = z.infer<typeof AdminStructureBillingSchema>;
export const AdminStructureDetailSchema = z.object({
  structure: AdminStructureSchema,
  billing: AdminStructureBillingSchema,
  fields: z.array(GestoreFieldSchema),
  manager: z.object({ id: z.string(), name: z.string(), email: z.string(), phoneVerified: z.boolean() }).nullable(),
  callWindows: CallWindowsViewSchema,
  checklist: ActivationChecklistSchema,
});
export type AdminStructureDetail = z.infer<typeof AdminStructureDetailSchema>;

/** Senza limiti: un predefinito dell'env fuori intervallo non deve impedire di caricare la pagina (il modulo mostra l'errore). */
const adminSettingsLoose = z.object({
  gestoreCheckFallbackMinutes: z.number(),
  gestoreFieldChoiceMinutes: z.number(),
  phoneRetryIntervalMin: z.number(),
  phoneRetryMax: z.number(),
  accountDeletionGraceDays: z.number(),
  noticeAlertDays: z.number(),
  agentTurnsPerHour: z.number(),
  agentTurnsPerDay: z.number(),
  phoneConcurrentCalls: z.number(),
  phoneBusyDeferSec: z.number(),
  gestorePushAckSeconds: z.number(),
  usdEurRate: z.number(),
  playerPlanPriceEur: z.number(),
  gestorePlanPriceEur: z.number(),
  playerTrialDays: z.number(),
  gestoreTrialDays: z.number(),
  playerFreeDailyTokens: z.number(),
});
export const AdminSettingsSchema = z.object({
  settings: adminSettingsLoose,
  defaults: adminSettingsLoose,
  version: z.number().int(),
  maintenance: z.object({ player: z.boolean(), gestore: z.boolean() }).default({ player: false, gestore: false }),
});
export type AdminSettings = z.infer<typeof AdminSettingsSchema>;

/** Stato del dispositivo push (Trello #113): `stale` = l'ultima push da confermare e' piu' vecchia di `gestorePushAckSeconds` e non e' stata confermata. */
export const PushStatusResponseSchema = z.object({
  known: z.boolean(),
  stale: z.boolean(),
  lastAlertSentAt: z.string().nullable(),
  lastAckAt: z.string().nullable(),
});
export type PushStatusResponse = z.infer<typeof PushStatusResponseSchema>;

const reportBucket = z.object({
  operations: z.number(),
  completed: z.number(),
  notCompleted: z.number(),
  noBooking: z.number(),
  open: z.number(),
  costMicros: z.number(),
  priceMicros: z.number(),
  credits: z.number(),
  events: z.number(),
  missingEvents: z.number(),
  byType: z.record(z.object({ count: z.number(), costMicros: z.number() })),
  byGroup: z.record(z.object({ count: z.number(), costMicros: z.number() })),
  coverage: z.number(),
  completeCostPercent: z.number(),
});
const perBooking = z.object({ bookings: z.number(), directMicros: z.number().nullable(), fullMicros: z.number().nullable() });
export const ReportSummarySchema = z.object({
  filters: z.object({ dataMode: z.enum(["demo", "real"]), from: iso, to: iso, structureId: z.string().nullable(), channel: z.string().nullable(), markup: z.number() }),
  totals: reportBucket,
  structures: z.array(reportBucket.extend({ structureId: z.string(), name: z.string(), costPerCompletedBooking: perBooking })),
  unattributed: reportBucket,
  costPerCompletedBooking: perBooking,
  conversations: z.record(z.object({ operations: z.number(), costMicros: z.number(), costShare: z.number(), countShare: z.number() })),
});
export type ReportSummary = z.infer<typeof ReportSummarySchema>;
export const ReportOperationsSchema = z.object({
  items: z.array(z.object({ id: z.string(), type: z.string(), outcome: z.string(), structureId: z.string().nullable(), structureName: z.string().nullable(), actorRole: z.string().nullable(), channel: z.string().nullable(), dataMode: z.enum(["demo", "real"]), startedAt: iso, endedAt: iso.nullable(), costMicros: z.number(), priceMicros: z.number(), credits: z.number(), events: z.number(), missingEvents: z.number() })),
  nextCursor: z.string().nullable(),
});
export const ReportOperationDetailSchema = z.object({
  operation: z.object({ id: z.string(), type: z.string(), outcome: z.string(), structureId: z.string().nullable(), structureName: z.string().nullable(), actorRole: z.string().nullable(), channel: z.string().nullable(), dataMode: z.enum(["demo", "real"]), startedAt: iso, endedAt: iso.nullable(), durationMs: z.number().nullable(), costMicros: z.number(), priceMicros: z.number(), credits: z.number(), links: z.record(z.string().nullable()) }),
  timeline: z.array(z.object({ id: z.string(), at: iso, provider: z.string(), metric: z.string(), quantity: z.number(), unit: z.string(), model: z.string().nullable(), priceVersion: z.string().nullable(), costMicros: z.number().nullable(), missing: z.boolean(), missingReason: z.string().nullable(), providerRef: z.string().nullable() })),
});
export const ReportQualitySchema = z.object({
  missingByProviderReason: z.array(z.object({ provider: z.string(), reason: z.string(), count: z.number() })),
  eventsWithoutContext: z.number(),
  unmatchedCostRecords: z.array(z.object({ recordType: z.string(), count: z.number() })),
  reconciliation: z.object({ operationsCostMicros: z.number(), eventsCostMicros: z.number(), diffMicros: z.number(), events: z.number() }),
});
export const ReportPriceListSchema = z.object({
  versions: z.array(z.object({ version: z.string(), contentHash: z.string(), validFrom: iso, entries: z.array(z.record(z.unknown())) })),
  markup: z.object({ default: z.number() }),
  creditsPerEur: z.number(),
  trialCredits: z.number(),
  /** Detail records Telnyx senza evento di consumo abbinato (riconciliazione, docs/07 §3). */
  unmatchedCostRecords: z.number(),
});

/* ───────────── Sessioni (docs/07, Trello #72, fase E) ───────────── */

export const ReportSessionItemSchema = z.object({
  id: z.string(),
  kind: z.enum(SESSION_KINDS),
  channel: z.string(),
  actorRole: z.string().nullable(),
  direction: z.enum(["inbound", "outbound"]).nullable(),
  startedAt: iso,
  lastActivityAt: iso,
  endedAt: iso.nullable(),
  state: z.enum(["blocked", "active", "closed"]),
  blockReason: z.enum(SESSION_BLOCK_REASONS).nullable(),
  endReason: z.enum(SESSION_END_REASONS).nullable(),
  pertinence: z.enum(SESSION_PERTINENCES),
  priceMicros: z.number(),
  partial: z.boolean(),
  messagesIn: z.number().nullable(),
  messagesOut: z.number().nullable(),
  minutes: z.number().nullable(),
});
export type ReportSessionItem = z.infer<typeof ReportSessionItemSchema>;
export const ReportSessionsSchema = z.object({
  items: z.array(ReportSessionItemSchema),
  nextCursor: z.string().nullable(),
  /** Riepilogo: solo sulla prima pagina (nullo con il cursore). */
  counts: z.object({ relevant: z.number(), notRelevant: z.number() }).nullable(),
  totalCostMicros: z.number().nullable(),
  totalPartial: z.boolean().nullable(),
  costsUpdatedAt: iso.nullable(),
  /** Minuti senza messaggi dopo i quali una chat si chiude (`REPORT_CONVERSATION_IDLE_MIN`), per i testi fissi. */
  idleMinutes: z.number(),
});
export type ReportSessions = z.infer<typeof ReportSessionsSchema>;
export const ReportSessionExplanationSchema = z.object({
  state: z.enum(["blocked", "active", "closed"]),
  blockReason: z.enum(SESSION_BLOCK_REASONS).nullable(),
  endReason: z.enum(SESSION_END_REASONS).nullable(),
  summary: z.string().nullable(),
  source: z.enum(["llm", "fallback"]).nullable(),
  explanationAt: iso.nullable(),
  idleMinutes: z.number(),
});
export type ReportSessionExplanation = z.infer<typeof ReportSessionExplanationSchema>;

/* ───────────── Ciclo di prenotazione (docs/07 §11) ───────────── */

/** Voci di costo per caso d'uso (docs/07 §11.3). */
export const CYCLE_ITEMS = ["request", "searching", "check_unanswered", "check_yes", "check_no", "fallback_call", "confirmation", "notice", "conflict"] as const;
export type CycleItem = (typeof CYCLE_ITEMS)[number];
/** Esiti del ciclo (docs/07 §11.2). */
export const CYCLE_OUTCOMES = ["auto_first_choice", "auto_mode", "manual", "booked_unknown", "replaced", "no_availability", "cancelled", "player_cancelled", "in_progress"] as const;
export type CycleOutcome = (typeof CYCLE_OUTCOMES)[number];
/** Righe «fuori ciclo» (docs/07 §11.1). */
export const OUT_OF_CYCLE_KINDS = ["conversation_player", "conversation_gestore", "gestore_work", "account", "other_cycles", "other"] as const;
export type OutOfCycleKind = (typeof OUT_OF_CYCLE_KINDS)[number];

const cycleItemCosts = z.record(z.number());
const cycleRow = z.object({
  searchId: z.string(),
  searchedAt: iso,
  channel: z.string().nullable(),
  outcome: z.enum(CYCLE_OUTCOMES),
  lostInArbitration: z.boolean(),
  structureName: z.string().nullable(),
  costMicros: z.number(),
  items: cycleItemCosts,
  checksOpened: z.number(),
  checksReused: z.number(),
  events: z.number(),
  missingEvents: z.number(),
  coverage: z.number(),
});
export type ReportCycle = z.infer<typeof cycleRow>;
export const ReportCyclesSchema = z.object({
  items: z.array(cycleRow),
  nextCursor: z.string().nullable(),
  totals: z.object({ cycles: z.number(), costMicros: z.number(), events: z.number(), missingEvents: z.number(), coverage: z.number() }),
});
export type ReportCycles = z.infer<typeof ReportCyclesSchema>;
export const ReportCycleDetailSchema = z.object({
  cycle: cycleRow,
  operations: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      outcome: z.string(),
      channel: z.string().nullable(),
      structureName: z.string().nullable(),
      startedAt: iso,
      parentOperationId: z.string().nullable(),
      depth: z.number(),
      costMicros: z.number(),
      events: z.number(),
      missingEvents: z.number(),
    }),
  ),
  groups: z.array(
    z.object({
      item: z.enum(CYCLE_ITEMS),
      costMicros: z.number(),
      missingEvents: z.number(),
      events: z.array(
        z.object({
          id: z.string(),
          at: iso,
          operationId: z.string(),
          operationType: z.string(),
          provider: z.string(),
          metric: z.string(),
          quantity: z.number(),
          unit: z.string(),
          costMicros: z.number().nullable(),
          missing: z.boolean(),
          missingReason: z.string().nullable(),
          channel: z.string().nullable(),
        }),
      ),
    }),
  ),
  reusedChecks: z.array(
    z.object({
      checkId: z.string(),
      openedBySearchId: z.string().nullable(),
      structureName: z.string().nullable(),
      channel: z.string().nullable(),
      status: z.string(),
      answer: z.string().nullable(),
    }),
  ),
});
export type ReportCycleDetail = z.infer<typeof ReportCycleDetailSchema>;
export const ReportUseCasesSchema = z.object({
  cycles: z.number(),
  byItem: z.array(
    z.object({
      item: z.enum(CYCLE_ITEMS),
      cycles: z.number(),
      costMicros: z.number(),
      avgMicros: z.number().nullable(),
      medianMicros: z.number().nullable(),
      minMicros: z.number().nullable(),
      maxMicros: z.number().nullable(),
      events: z.number(),
      missingEvents: z.number(),
      coverage: z.number(),
      byChannel: z.record(z.number()),
    }),
  ),
  byOutcome: z.array(
    z.object({
      outcome: z.enum(CYCLE_OUTCOMES),
      cycles: z.number(),
      costMicros: z.number(),
      avgMicros: z.number().nullable(),
      medianMicros: z.number().nullable(),
      avgByItem: z.record(z.number()),
    }),
  ),
  lostInArbitration: z.number(),
  reusedChecks: z.number(),
  outOfCycle: z.array(z.object({ kind: z.enum(OUT_OF_CYCLE_KINDS), operations: z.number(), costMicros: z.number(), events: z.number(), missingEvents: z.number() })),
  reconciliation: z.object({ periodMicros: z.number(), periodEvents: z.number(), periodMissingEvents: z.number(), outOfCycleMicros: z.number(), cyclesInPeriodMicros: z.number(), otherCyclesMicros: z.number(), diffMicros: z.number() }),
});
export type ReportUseCases = z.infer<typeof ReportUseCasesSchema>;

/** Report per struttura (Trello #115): costi AI dei giocatori e WhatsApp, prenotazioni confermate; i costi mancanti restano fuori dai totali. */
const ReportStructureCostsShape = {
  bookings: z.number().int(),
  playerAiMicros: z.number(),
  whatsappMessageMicros: z.number(),
  whatsappTemplateMicros: z.number(),
  totalMicros: z.number(),
  /** Eventi senza costo noto, esclusi dai totali. */
  missingEvents: z.number().int(),
};
export const AdminReportStructuresSchema = z.object({
  filters: z.object({ from: iso, to: iso }),
  rows: z.array(z.object({ structureId: z.string(), name: z.string(), ...ReportStructureCostsShape })),
  unattributed: z.object({ structureId: z.null(), name: z.null(), ...ReportStructureCostsShape }),
  totals: z.object(ReportStructureCostsShape),
});
export type AdminReportStructures = z.infer<typeof AdminReportStructuresSchema>;

/** GET /api/landing/config: dati dinamici per la landing statica (Trello #73). */
export interface LandingConfigResponse {
  appUrl: string;
  agentName: string;
  /** forma a metà frase («il Joker», «Ada») */
  agentNameMid: string;
  plans: { player: { trialDays: number; priceEur: number }; gestore: { trialDays: number; priceEur: number } };
}
