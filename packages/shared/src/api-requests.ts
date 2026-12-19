/**
 * Schemi zod delle RICHIESTE HTTP (server e web). Le risposte sono in api-responses.ts.
 * Nessuna dipendenza da Node o dal DOM.
 */
import { z } from "zod";
import { ENVIRONMENTS, FIELD_STATUSES, MOVE_ON_DECLINE, OLD_SLOT_OUTCOMES, PLAYER_PLANS, SERVICE_STATES } from "./domain";
import { FootballTypeSchema } from "./schemas";

const email = z.string().trim().toLowerCase().email().max(254);
const uuid = z.string().uuid();
const iso = z.string().datetime({ offset: true });
const footballType = FootballTypeSchema;
const code6 = z.string().regex(/^\d{6}$/);
const latLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

/** Riquadro dell'Italia: le coordinate di un indirizzo scelto dal geocoder cadono qui dentro. */
export const ITALY_BBOX = { west: 6.6, south: 35.4, east: 18.6, north: 47.1 } as const;
const italyLat = z.number().min(ITALY_BBOX.south).max(ITALY_BBOX.north);
const italyLng = z.number().min(ITALY_BBOX.west).max(ITALY_BBOX.east);
/** Coordinate dell'indirizzo scelto dall'autocompletamento: obbligatorie insieme all'indirizzo. */
const pickedCoords = { lat: italyLat, lng: italyLng };

/* ───────────── Auth ───────────── */

/**
 * Nome di persona: lettere e segni di ogni scrittura, cifre, spazi, apostrofi, trattini e punti (e gli invisibili che persiano e
 * lingue indiane usano dentro le parole). Niente a capo, caratteri di controllo, parentesi o virgolette: il nome arriva anche al
 * modello dell'altra parte. Solo in ingresso: i nomi già salvati e quelli di Google non passano di qui.
 */
const PERSON_NAME = /^(?=.*\p{L})[\p{L}\p{M}\p{N} .'’‘ʼʻ`´·\-‐‑\u200c\u200d]+$/u;
const personName = (max: number) => z.string().trim().min(1).max(max).regex(PERSON_NAME, "invalid_name");

export const RegisterRequestSchema = z.object({
  firstName: personName(60),
  lastName: personName(60),
  email,
  password: z.string().min(8).max(200),
  /** Accetta termini e informativa privacy: obbligatorio. */
  terms: z.literal(true),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({ email, password: z.string().min(1).max(200) });
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const EmailOtpRequestSchema = z.object({ email: email.optional() });
export type EmailOtpRequest = z.infer<typeof EmailOtpRequestSchema>;
export const EmailOtpVerifySchema = z.object({ code: code6, email: email.optional() });
export type EmailOtpVerify = z.infer<typeof EmailOtpVerifySchema>;

export const ReauthPasswordSchema = z.object({ password: z.string().min(1).max(200) });
export type ReauthPassword = z.infer<typeof ReauthPasswordSchema>;
export const ReauthOtpVerifySchema = z.object({ code: code6 });
export type ReauthOtpVerify = z.infer<typeof ReauthOtpVerifySchema>;

export const PhoneOtpRequestSchema = z.object({ phone: z.string().trim().min(6).max(24) });
export type PhoneOtpRequest = z.infer<typeof PhoneOtpRequestSchema>;
export const PhoneOtpVerifySchema = z.object({ phone: z.string().trim().min(6).max(24), code: z.string().regex(/^\d{4,8}$/) });
export type PhoneOtpVerify = z.infer<typeof PhoneOtpVerifySchema>;

export const PasswordForgotSchema = z.object({ email });
export const PasswordResetSchema = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) });
export type PasswordForgot = z.infer<typeof PasswordForgotSchema>;
export type PasswordReset = z.infer<typeof PasswordResetSchema>;

/* ───────────── Giocatore ───────────── */

export const PrefsSchema = z.object({
  orderedStructureIds: z.array(uuid).max(500),
  excludedStructureIds: z.array(uuid).max(500),
  automaticBookingDefault: z.boolean(),
  footballType: footballType.nullable(),
  radiusKm: z.number().int().min(0).max(48),
  environment: z.enum(ENVIRONMENTS).nullable(),
  maxPriceCents: z.number().int().nonnegative().nullable(),
  /** Assente = la posizione attuale resta com'e (si cambia da /me/home); null la rimuove. */
  home: latLng.extend({ label: z.string().max(200).nullable() }).nullable().optional(),
});
export type Prefs = z.infer<typeof PrefsSchema>;

/** Tutorial al primo accesso (Trello #64): `true` lo nasconde all'apertura, `false` lo riporta. */
export const TutorialHiddenSchema = z.object({ hidden: z.boolean() });
export type TutorialHiddenInput = z.infer<typeof TutorialHiddenSchema>;

/** Profilo con nome: solo ordine ed esclusioni delle strutture; array assenti = copia delle preferenze personali (creazione) o invariati (modifica). */
export const StructureProfileInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  orderedStructureIds: z.array(uuid).max(500).optional(),
  excludedStructureIds: z.array(uuid).max(500).optional(),
});
export type StructureProfileInput = z.infer<typeof StructureProfileInputSchema>;

/** Posizione del giocatore (indirizzo scelto tra i candidati del geocoder); `null` la rimuove. */
export const HomeSchema = z.object({
  home: latLng.extend({ label: z.string().trim().min(1).max(200) }).nullable(),
  /** Raggio massimo (0-48 km, D11) salvato insieme alla posizione; assente = resta com'e. */
  radiusKm: z.number().int().min(0).max(48).optional(),
});
export type HomeInput = z.infer<typeof HomeSchema>;

export const SearchOverridesSchema = z.object({
  mode: z.enum(["auto", "manual"]).optional(),
  orderedStructureIds: z.array(uuid).max(500).optional(),
  excludedStructureIds: z.array(uuid).max(500).optional(),
  /** Profilo di strutture da usare come base (ordine/esclusioni espliciti qui sopra vincono). */
  profileId: uuid.optional(),
});

export const SearchRequestSchema = z.object({
  startAt: iso,
  footballType: footballType.nullable().optional(),
  environment: z.enum(ENVIRONMENTS).nullable().optional(),
  maxPriceCents: z.number().int().nonnegative().nullable().optional(),
  radiusKm: z.number().min(0).max(48).optional(),
  location: latLng.nullable().optional(),
  /** Modalità (e ordine/esclusioni) valide solo per questa ricerca. */
  overrides: SearchOverridesSchema.optional(),
  /** Ricerca su una sola struttura (tab «Calendario», D58): solo i suoi campi del formato; raggio, ambiente, prezzo e preferenze non valgono. */
  structureId: uuid.optional(),
  /** «Interrompi e invia la nuova» (Trello #149): la ricerca attiva da sostituire, annullata solo se la nuova viene creata. */
  replaceSearchId: uuid.optional(),
});
export type SearchRequest = z.infer<typeof SearchRequestSchema>;

export const ConflictReportSchema = z
  .object({
    reason: z.enum(["already_busy", "closure", "other"]),
    details: z.string().trim().max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    // «Altro» senza motivo scritto non parte: il giocatore deve leggerlo (la chiave serve al web per l'errore inline)
    if (v.reason === "other" && (v.details?.length ?? 0) < 3) {
      ctx.addIssue({ code: "custom", path: ["details"], message: "details_required" });
    }
  });
export type ConflictReport = z.infer<typeof ConflictReportSchema>;

/** Avviso della struttura su una prenotazione (Trello #79): non la annulla. */
export const BookingNoteSchema = z.object({ text: z.string().trim().min(3).max(300) });
export type BookingNoteInput = z.infer<typeof BookingNoteSchema>;
/** Prenotazioni lette nella campanella del gestore (Trello #119): tutte quelle create fino a `before` (l'`asOf` dell'elenco letto). */
export const BookingsSeenSchema = z.object({ before: z.string().datetime() });
export type BookingsSeenInput = z.infer<typeof BookingsSeenSchema>;
/** Avviso di struttura (fieldId null) o di campo (Trello #63). */
export const NoticeCreateSchema = z.object({ text: z.string().trim().min(3).max(300), fieldId: uuid.nullable(), startsAt: z.string().datetime({ offset: true }).nullable().optional(), endsAt: z.string().datetime({ offset: true }).nullable().optional() });
export type NoticeCreateInput = z.infer<typeof NoticeCreateSchema>;

/** Richiesta di spostamento del giocatore (Trello #79/#80): nuovo inizio sullo stesso campo, messaggio facoltativo per la struttura. */
export const MoveRequestSchema = z.object({ startAt: iso, note: z.string().trim().max(300).optional() });
export type MoveRequestInput = z.infer<typeof MoveRequestSchema>;
/** Richiesta di spostamento del gestore: nuovo inizio ed eventualmente un altro campo (attivo, stessa struttura e stesso formato; default lo stesso campo). */
/** Esito del vecchio orario: facoltativo anche nel dominio (D44, eccezione 2026-12-06): senza `oldSlot` il vecchio orario torna «Da verificare»; solo `closed` senza nota da' 422 `old_slot_note_required`. */
export const OldSlotSchema = z.object({ outcome: z.enum(OLD_SLOT_OUTCOMES), note: z.string().trim().max(300).optional() });
export type OldSlotInput = z.infer<typeof OldSlotSchema>;
export const GestoreMoveRequestSchema = z.object({ startAt: iso, fieldId: uuid.optional(), note: z.string().trim().max(300).optional(), oldSlot: OldSlotSchema.optional(), onDecline: z.enum(MOVE_ON_DECLINE).optional() });
export type GestoreMoveRequestInput = z.infer<typeof GestoreMoveRequestSchema>;
/** Risposta alla richiesta: il rifiuto puo' avere un motivo. */
export const MoveAnswerSchema = z.object({
  answer: z.enum(["accept", "decline"]),
  reason: z.string().trim().max(300).optional(),
  /** «no» a una proposta che annulla la prenotazione (`onDecline: "cancel"`): senza `true` la rotta risponde 409 `decline_cancels` (le app gia' installate non avvisano). */
  cancelBooking: z.boolean().optional(),
});
export type MoveAnswerInput = z.infer<typeof MoveAnswerSchema>;

export const AcceptAlternativeSchema = z.object({ fieldId: uuid, authorized: z.literal(true) });
export type AcceptAlternative = z.infer<typeof AcceptAlternativeSchema>;

export const PrimaryChannelSchema = z.object({ provider: z.enum(["telegram", "whatsapp", "email", "phone"]) });
export type PrimaryChannel = z.infer<typeof PrimaryChannelSchema>;

const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com"];
const PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];
/**
 * L'endpoint e' di un servizio push noto (Chrome/Edge/Firefox/Safari): https, porta predefinita, niente credenziali. Il server ci manda
 * una POST, quindi un indirizzo qualsiasi sarebbe una richiesta scelta dall'utente (Trello #155). Il confronto con `https://<host>/`
 * esclude porta, credenziali e le forme che due parser di URL leggono in modo diverso.
 */
export function isPushEndpoint(endpoint: string): boolean {
  let host: string;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return false;
  }
  return endpoint.startsWith(`https://${host}/`) && (PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s)));
}

export const PushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2000).refine(isPushEndpoint, "unsupported_push_service"),
  keys: z.object({ p256dh: z.string().min(10).max(500), auth: z.string().min(10).max(200) }),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionSchema>;
export const PushUnsubscribeSchema = z.object({ endpoint: z.string().url().max(2000) });
/** `POST /api/me/push-subscriptions/status`: lo stato del dispositivo identificato dal suo endpoint (Trello #113). */
export const PushStatusRequestSchema = PushUnsubscribeSchema;
/** `POST /api/gestore/alerts/ack?kind=&id=`: la pagina visibile conferma la ricezione di una verifica o di una richiesta di spostamento. */
export const AlertAckQuerySchema = z.object({ kind: z.enum(["check", "move"]), id: z.string().uuid() });
export type AlertAckQuery = z.infer<typeof AlertAckQuerySchema>;

/* ───────────── Gestore ───────────── */

const addressFields = {
  street: z.string().trim().min(1).max(200),
  streetNumber: z.string().trim().max(20).optional(),
  postalCode: z.string().trim().regex(/^\d{5}$/),
  city: z.string().trim().min(1).max(120),
  province: z.string().trim().max(3).nullish(),
  entranceNotes: z.string().trim().max(500).optional(),
};

export const GestoreRegisterSchema = z.object({
  /** Username facoltativo: il nome con cui l'agente si rivolge al gestore. */
  name: z.union([z.string().trim().max(0), personName(120)]).optional(),
  email,
  password: z.string().min(8).max(200),
  terms: z.literal(true),
  structure: z.object({ name: z.string().trim().min(1).max(160), ...addressFields, ...pickedCoords }).optional(),
  /** Invito dell'admin: lega l'account a una struttura gia' creata. */
  inviteToken: z.string().min(20).max(200).optional(),
  /** Indirizzo corretto dal gestore invitato; vale solo con `inviteToken` (il nome non e' mai modificabile). */
  address: z.object({ street: addressFields.street, streetNumber: addressFields.streetNumber, postalCode: addressFields.postalCode, city: addressFields.city, province: addressFields.province, ...pickedCoords }).optional(),
});
export type GestoreRegister = z.infer<typeof GestoreRegisterSchema>;

/** Orario di apertura o chiusura: solo all'ora esatta o alla mezz'ora (le celle del calendario sono da 30 minuti). */
const HALF_HOUR_TIME = /^([01]\d|2[0-3]):[03]0$/;

export const StructureUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    street: addressFields.street,
    streetNumber: z.string().trim().max(20).nullable(),
    postalCode: addressFields.postalCode,
    city: addressFields.city,
    province: z.string().trim().max(3).nullable(),
    entranceNotes: z.string().trim().max(500).nullable(),
    contactName: z.string().trim().max(120).nullable(),
    lat: italyLat,
    lng: italyLng,
    openingTime: z.string().regex(HALF_HOUR_TIME),
    closingTime: z.string().regex(HALF_HOUR_TIME),
    /** Calendario visibile ai giocatori nella tab «Calendario» (D58); acceso per default. */
    playerCalendarVisible: z.boolean(),
  })
  .partial()
  .refine((b) => !["street", "streetNumber", "postalCode", "city", "province"].some((k) => (b as Record<string, unknown>)[k] !== undefined) || (b.lat !== undefined && b.lng !== undefined), {
    message: "coordinates_required",
    path: ["lat"],
  });
export type StructureUpdate = z.infer<typeof StructureUpdateSchema>;

export const FieldInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  footballType,
  environment: z.enum(ENVIRONMENTS),
  surface: z.string().trim().max(60).nullable().optional(),
  price90Cents: z.number().int().nonnegative().max(1_000_000),
  status: z.enum(FIELD_STATUSES).optional(),
  /** Campo preferito del formato (uno solo per struttura e formato): dà la foto mostrata al giocatore. Default false. */
  preferred: z.boolean().optional(),
});
export type FieldInput = z.infer<typeof FieldInputSchema>;
export const FieldPatchSchema = FieldInputSchema.partial();

const hhmm = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/);

export const CheckAnswerSchema = z
  .object({
    answer: z.enum(["yes", "no"]),
    busyFrom: iso.optional(),
    busyTo: iso.optional(),
    // `maintenance` e' un valore vecchio: il server lo normalizza in `other` («Altro», Trello #125, D56) e senza nota tiene «Manutenzione»
    reason: z.enum(["external", "maintenance", "closure", "other"]).optional(),
    /** «yes» with several candidate fields: the field the gestore chose. */
    fieldId: z.string().uuid().optional(),
    /** «no» only: a «sì» already given is not retracted (answer 409 stale). A «yes» ignores it. */
    ifUnanswered: z.boolean().optional(),
    /**
     * «no» only: the answer is refused (409 `slot_booked`, nothing written) when a booking is on the busy interval, so a widened
     * interval never cancels a booking the gestore has not seen. Omitted by old clients: as before. A «yes» ignores it.
     */
    ifUnbooked: z.boolean().optional(),
    /** «no» con motivo chiusura/manutenzione: il motivo che i giocatori leggono (come `ClosureSchema.note`). Altrimenti ignorato. */
    note: z.string().trim().max(300).optional(),
    /**
     * «no» only, with busyFrom/busyTo: another interval the gestore says is free (Trello #126, D52). Times are wall-clock HH:MM on the
     * check's day in the structure's timezone (the server resolves the day, midnight crossing included); `fieldIds` are active fields of the
     * check's structure and football type. The interval becomes Disponibile and each waiting search gets one Sì/No alternative.
     */
    freeSlot: z.object({ fromTime: hhmm, toTime: hhmm, fieldIds: z.array(uuid).min(1).max(20) }).optional(),
  })
  .refine((b) => !b.freeSlot || (b.answer === "no" && b.busyFrom !== undefined && b.busyTo !== undefined), { message: "freeSlot only with answer no and busyFrom/busyTo", path: ["freeSlot"] });
export type CheckAnswer = z.infer<typeof CheckAnswerSchema>;

export const ExternalEventSchema = z.object({
  fieldId: uuid,
  from: iso,
  to: iso,
  kind: z.enum(["busy", "closed"]).optional(),
  note: z.string().trim().max(300).optional(),
  /** Refused (409 `slot_booked`, nothing written) when a booking is on the interval: never cancels a booking the gestore has not seen. */
  ifUnbooked: z.boolean().optional(),
});
export type ExternalEventInput = z.infer<typeof ExternalEventSchema>;
export const ExternalEventPatchSchema = ExternalEventSchema.omit({ fieldId: true }).partial().extend({ open: z.boolean().optional() });

/** Several intervals of one field in ONE operation (calendar selection): all recorded or none. */
export const ExternalEventsBatchSchema = z.object({
  fieldId: uuid,
  ranges: z.array(z.object({ from: iso, to: iso })).min(1).max(500),
  note: z.string().trim().max(300).optional(),
  ifUnbooked: z.boolean().optional(),
});
export type ExternalEventsBatchInput = z.infer<typeof ExternalEventsBatchSchema>;

/** Chiusura di tutta la struttura (Trello #82, D39): uno o piu intervalli (nessun massimo), la nota arriva ai giocatori come motivo. */
export const ClosureSchema = z.object({
  structureId: uuid,
  /** Trello #118: chiude solo questo campo (attivo, della struttura). Omesso (app già in cache): tutti i campi della struttura. */
  fieldId: uuid.optional(),
  ranges: z.array(z.object({ from: iso, to: iso })).min(1),
  note: z.string().trim().max(300).optional(),
  /** Token returned by the preview: required by the server when the closure cancels bookings (409 `preview_required` / `preview_changed`). */
  previewToken: z.string().min(1).max(128).optional(),
});
export type ClosureInput = z.infer<typeof ClosureSchema>;
export const ClosurePreviewSchema = ClosureSchema.omit({ note: true, previewToken: true });
export type ClosurePreviewInput = z.infer<typeof ClosurePreviewSchema>;
/** Riapertura per intervalli: libera le chiusure della struttura nei tempi indicati, lasciando chiuso il resto. */
export const ClosureReopenSchema = z.object({
  structureId: uuid,
  ranges: z.array(z.object({ from: iso, to: iso })).min(1),
  open: z.boolean().optional(),
  /** Trello #112: `from` libera anche le occorrenze successive non finite della stessa serie (ricorrenza di chiusura). */
  series: z.literal("from").optional(),
  /** Con `series: "from"`: la serie (`seriesId` dell'evento) a cui vale «da questa in poi»; le altre chiusure si riaprono solo negli intervalli. */
  seriesId: uuid.optional(),
});
export type ClosureReopenInput = z.infer<typeof ClosureReopenSchema>;

const delegationBase = {
  structureId: uuid.optional(),
  /** «Segna aperto» su slot selezionati: anche gli slot chiusi, occupati e prenotati vengono sovrascritti. Omesso (vecchie PWA, ricorrenze, chat): sono esclusi. */
  overwrite: z.boolean().optional(),
  /** Codice dell'anteprima: richiesto dal server quando `overwrite` annulla prenotazioni (409 `preview_required` / `preview_changed`). */
  previewToken: z.string().min(1).max(128).optional(),
};
export const DelegationSpecSchema = z.discriminatedUnion("kind", [
  z.object({ ...delegationBase, kind: z.literal("single"), fieldId: uuid, startAt: iso, /** Fine dell'intervallo: mezz'ora allineata (altrimenti 422 `not_half_hour`); senza, una partita (90'). */ endAt: iso.optional() }),
  z.object({
    ...delegationBase,
    kind: z.literal("multi"),
    /** Intervalli allineati alla mezz'ora, di qualunque lunghezza da 30' (altrimenti 422 `not_half_hour`); senza `endAt`, una partita (90'). */
    slots: z.array(z.object({ fieldId: uuid, startAt: iso, endAt: iso.optional() })).max(500).optional(),
    fieldId: uuid.optional(),
    from: iso.optional(),
    to: iso.optional(),
  }),
  z.object({
    ...delegationBase,
    kind: z.literal("recurring"),
    fieldId: uuid,
    weekdays: z.array(z.number().int().min(1).max(7)).min(1),
    fromTime: z.string().regex(/^\d{2}:\d{2}$/),
    toTime: z.string().regex(/^\d{2}:\d{2}$/),
    periodFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    periodTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    exceptions: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  }),
]);
export type DelegationSpecInput = z.infer<typeof DelegationSpecSchema>;
/** Trello #112: ricorrenza di occupazione esterna o di chiusura («ogni sabato dalle 18:00 alle 22:30»). */
export const RecurringEventsSpecSchema = z.object({
  kind: z.enum(["busy", "closed"]),
  structureId: uuid.optional(),
  fieldId: uuid,
  /** Solo `closed`: il campo (default) o tutta la struttura (tutti i campi attivi). */
  scope: z.enum(["field", "structure"]).optional(),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1),
  fromTime: z.string().regex(/^\d{2}:\d{2}$/),
  toTime: z.string().regex(/^\d{2}:\d{2}$/),
  periodFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  exceptions: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  note: z.string().trim().max(300).optional(),
  /** Annulla le prenotazioni sovrapposte (solo con `previewToken`: 409 `preview_required` / `preview_changed`). Omesso: quelle occorrenze si saltano. */
  overwrite: z.boolean().optional(),
  previewToken: z.string().min(1).max(128).optional(),
});
export type RecurringEventsSpecInput = z.infer<typeof RecurringEventsSpecSchema>;

/** «Segna aperto»: stessa forma della vecchia delega. */
export const OpenSlotsSchema = DelegationSpecSchema;
export type OpenSlotsInput = DelegationSpecInput;

const minutes = z.number().int().min(0).max(1440);
export const CallWindowsSchema = z.object({
  structureId: uuid.optional(),
  /** 1 = lunedi ... 7 = domenica. Al massimo due fasce per giorno, senza sovrapposizioni. */
  windows: z.array(z.object({ dayOfWeek: z.number().int().min(1).max(7), startMinute: minutes, endMinute: minutes })).max(28),
  exceptions: z
    .array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startMinute: minutes, endMinute: minutes, enabled: z.boolean().default(true), note: z.string().max(200).nullish() }))
    .max(60)
    .default([]),
});
export type CallWindowsInput = z.infer<typeof CallWindowsSchema>;

export const GestoreChannelsUpdateSchema = z.object({ primary: z.enum(["telegram", "whatsapp", "email", "phone"]), structureId: uuid.optional() });
export type GestoreChannelsUpdate = z.infer<typeof GestoreChannelsUpdateSchema>;

export const ServiceStateSchema = z.object({ serviceState: z.enum(SERVICE_STATES), structureId: uuid.optional() });
export type ServiceStateInput = z.infer<typeof ServiceStateSchema>;

/* ───────────── Admin ───────────── */

export const AdminLoginSchema = z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().min(1).max(200) });
export const AdminMfaSchema = z.object({ mfaToken: z.string().min(10).max(500), code: code6 });
export type AdminLogin = z.infer<typeof AdminLoginSchema>;
export type AdminMfa = z.infer<typeof AdminMfaSchema>;

export const AdminStructureInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    street: z.string().trim().max(200).nullable(),
    streetNumber: z.string().trim().max(20).nullable(),
    postalCode: z.string().trim().regex(/^\d{5}$/).nullable(),
    city: z.string().trim().max(120).nullable(),
    province: z.string().trim().max(3).nullable(),
    country: z.string().trim().length(2),
    lat: italyLat.nullable(),
    lng: italyLng.nullable(),
    coordinatesVerified: z.boolean(),
    internalNotes: z.string().max(4000).nullable(),
    contactName: z.string().trim().max(120).nullable(),
    contactPhoneE164: z.string().trim().max(24).nullable(),
    cancellationFreeWindowMinutes: z.number().int().min(0).max(60 * 24 * 30).nullable(),
    operationalAuthorization: z.boolean(),
    playerCalendarVisible: z.boolean(),
  })
  .partial();
export type AdminStructureInput = z.infer<typeof AdminStructureInputSchema>;

/** L'admin ha mandato un indirizzo (almeno un campo non nullo): servono anche le coordinate scelte dall'autocompletamento. */
export const adminAddressSent = (b: Partial<AdminStructureInput>): boolean => [b.street, b.streetNumber, b.postalCode, b.city, b.province].some((v) => v != null);
const adminCoordsRequired = (b: Partial<AdminStructureInput>): boolean => !adminAddressSent(b) || (b.lat != null && b.lng != null);
const adminCoordsIssue = { message: "coordinates_required", path: ["lat"] };

export const AdminStructureCreateSchema = AdminStructureInputSchema.extend({
  name: z.string().trim().min(1).max(160),
  /** Campi iniziali del wizard (passo 2). */
  fields: z.array(FieldInputSchema).max(30).optional(),
}).refine(adminCoordsRequired, adminCoordsIssue);
export const AdminStructurePatchSchema = AdminStructureInputSchema.extend({ version: z.number().int().positive().optional() }).refine(adminCoordsRequired, adminCoordsIssue);
export type AdminStructureCreate = z.infer<typeof AdminStructureCreateSchema>;
export type AdminStructurePatch = z.infer<typeof AdminStructurePatchSchema>;

export const AdminCancellationWindowSchema = z.object({ hours: z.number().int().min(0).max(24 * 30), version: z.number().int().positive().optional() });
/** Impostazioni globali dell'admin (docs/06 «Impostazioni»): limiti dichiarati una volta, usati da server e web. */
export const ADMIN_SETTINGS_BOUNDS = {
  gestoreCheckFallbackMinutes: { min: 1, max: 120 },
  gestoreFieldChoiceMinutes: { min: 1, max: 60 },
  phoneRetryIntervalMin: { min: 1, max: 60 },
  phoneRetryMax: { min: 0, max: 10 },
  accountDeletionGraceDays: { min: 0, max: 365 },
  noticeAlertDays: { min: 0, max: 60 },
  agentTurnsPerHour: { min: 1, max: 1000 },
  agentTurnsPerDay: { min: 1, max: 10000 },
  phoneConcurrentCalls: { min: 1, max: 10 },
  phoneBusyDeferSec: { min: 30, max: 600 },
  gestorePushAckSeconds: { min: 0, max: 600 },
  /** Frazionario (decimali ammessi): euro per un dollaro, per i costi in USD dei fornitori (docs/07 §3). */
  usdEurRate: { min: 0.1, max: 10, decimals: 4 },
  /** Piani (Trello #115): prezzi mensili in euro, giorni di prova, tetto giornaliero di token del piano gratuito. */
  playerPlanPriceEur: { min: 0, max: 1000, decimals: 2 },
  gestorePlanPriceEur: { min: 0, max: 10000, decimals: 2 },
  playerTrialDays: { min: 0, max: 365 },
  gestoreTrialDays: { min: 0, max: 365 },
  playerFreeDailyTokens: { min: 0, max: 10000000 },
} as const satisfies Record<string, { min: number; max: number; decimals?: number }>;
export type AdminSettingKey = keyof typeof ADMIN_SETTINGS_BOUNDS;
export const ADMIN_SETTING_KEYS = Object.keys(ADMIN_SETTINGS_BOUNDS) as AdminSettingKey[];
/** Cifre decimali ammesse per l'impostazione (0 = solo interi). */
export const adminSettingDecimals = (key: AdminSettingKey): number => (ADMIN_SETTINGS_BOUNDS[key] as { decimals?: number }).decimals ?? 0;
export const adminSettingSchema = (key: AdminSettingKey) => {
  const n = z.number().min(ADMIN_SETTINGS_BOUNDS[key].min).max(ADMIN_SETTINGS_BOUNDS[key].max);
  const d = adminSettingDecimals(key);
  // con decimali: al massimo `d` cifre dopo la virgola
  return d ? n.refine((v) => Math.abs(v * 10 ** d - Math.round(v * 10 ** d)) < 1e-6, `at most ${d} decimals`) : n.int();
};
export const AdminSettingsValuesSchema = z.object({
  gestoreCheckFallbackMinutes: adminSettingSchema("gestoreCheckFallbackMinutes"),
  gestoreFieldChoiceMinutes: adminSettingSchema("gestoreFieldChoiceMinutes"),
  phoneRetryIntervalMin: adminSettingSchema("phoneRetryIntervalMin"),
  phoneRetryMax: adminSettingSchema("phoneRetryMax"),
  accountDeletionGraceDays: adminSettingSchema("accountDeletionGraceDays"),
  noticeAlertDays: adminSettingSchema("noticeAlertDays"),
  agentTurnsPerHour: adminSettingSchema("agentTurnsPerHour"),
  agentTurnsPerDay: adminSettingSchema("agentTurnsPerDay"),
  phoneConcurrentCalls: adminSettingSchema("phoneConcurrentCalls"),
  phoneBusyDeferSec: adminSettingSchema("phoneBusyDeferSec"),
  gestorePushAckSeconds: adminSettingSchema("gestorePushAckSeconds"),
  usdEurRate: adminSettingSchema("usdEurRate"),
  playerPlanPriceEur: adminSettingSchema("playerPlanPriceEur"),
  gestorePlanPriceEur: adminSettingSchema("gestorePlanPriceEur"),
  playerTrialDays: adminSettingSchema("playerTrialDays"),
  gestoreTrialDays: adminSettingSchema("gestoreTrialDays"),
  playerFreeDailyTokens: adminSettingSchema("playerFreeDailyTokens"),
});
/** Pagamenti dei piani (Trello #116): Checkout (giocatore: il proprio piano; gestore: l'abbonamento di una struttura) e portale cliente. */
export const BillingCheckoutSchema = z.object({ plan: z.enum(["player", "gestore"]), structureId: z.string().uuid().optional() });
export type BillingCheckout = z.infer<typeof BillingCheckoutSchema>;
export const BillingPortalSchema = z.object({ structureId: z.string().uuid().optional() });
export type BillingPortal = z.infer<typeof BillingPortalSchema>;
export const AdminPlayerPlanUpdateSchema = z.object({ plan: z.enum(PLAYER_PLANS) });
export type AdminPlayerPlanUpdate = z.infer<typeof AdminPlayerPlanUpdateSchema>;
/** Manutenzione per ruolo (Trello #130): booleani, fuori da ADMIN_SETTINGS_BOUNDS che e' solo numerico. */
export const MaintenanceStatusSchema = z.object({ player: z.boolean(), gestore: z.boolean() });
export type MaintenanceStatus = z.infer<typeof MaintenanceStatusSchema>;
export const AdminSettingsUpdateSchema = AdminSettingsValuesSchema.extend({
  version: z.number().int().positive(),
  maintenance: MaintenanceStatusSchema.optional(),
});
export type AdminSettingsValues = z.infer<typeof AdminSettingsValuesSchema>;
export type AdminSettingsUpdate = z.infer<typeof AdminSettingsUpdateSchema>;
export const AdminManagerSchema = z.object({ userId: uuid.nullable() });
export const AdminManagerInviteSchema = z.object({ email });
export const AdminPreferredSchema = z.object({ channel: z.enum(["whatsapp", "telegram", "email"]) });

/* ───────────── Landing: adesione delle strutture (Trello #73) ───────────── */

export const landingJoinRequest = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(200),
  /** Facoltativo: la stringa vuota vale «assente». */
  message: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .transform((m) => (m ? m : undefined)),
  /** Consenso al trattamento dei dati: deve essere letteralmente `true`. */
  consent: z.literal(true),
});
export type LandingJoinRequest = z.infer<typeof landingJoinRequest>;
