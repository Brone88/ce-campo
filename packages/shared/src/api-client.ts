import { z } from "zod";
import type {
  AcceptAlternative,
  AdminLogin,
  AdminMfa,
  AdminStructureCreate,
  AdminStructurePatch,
  BookingNoteInput,
  NoticeCreateInput,
  MoveRequestInput,
  GestoreMoveRequestInput,
  MoveAnswerInput,
  CallWindowsInput,
  CheckAnswer,
  ConflictReport,
  DelegationSpecInput,
  RecurringEventsSpecInput,
  EmailOtpRequest,
  EmailOtpVerify,
  ReauthOtpVerify,
  ReauthPassword,
  ClosureInput,
  ClosurePreviewInput,
  ClosureReopenInput,
  ExternalEventInput,
  ExternalEventsBatchInput,
  FieldInput,
  HomeInput,
  GestoreRegister,
  LoginRequest,
  PasswordForgot,
  PasswordReset,
  PhoneOtpRequest,
  PhoneOtpVerify,
  Prefs,
  TutorialHiddenInput,
  StructureProfileInput,
  PrimaryChannel,
  PushSubscriptionInput,
  AlertAckQuery,
  RegisterRequest,
  SearchRequest,
  StructureUpdate,
} from "./api-requests";
import {
  AcceptOptionResponseSchema,
  ActiveSearchResponseSchema,
  AdminStructureDetailSchema,
  AdminStructureListSchema,
  AdminStructureSchema,
  AlternativesResponseSchema,
  ApiErrorSchema,
  BookingResponseSchema,
  BookingsResponseSchema,
  CalendarResponseSchema,
  CatalogResponseSchema,
  PlayerCalendarResponseSchema,
  PlayerStructuresResponseSchema,
  ChannelsResponseSchema,
  CheckAnswerResponseSchema,
  DelegationCreatedResponseSchema,
  DelegationPreviewResponseSchema,
  DelegationRevokeResponseSchema,
  DelegationsResponseSchema,
  ClosurePreviewResponseSchema,
  ClosureReopenResponseSchema,
  ClosureResponseSchema,
  ExternalEventResponseSchema,
  RecurringEventsCreatedSchema,
  RecurringEventsPreviewSchema,
  ExternalEventReleaseResponseSchema,
  ExternalEventsBatchResponseSchema,
  GeocodeResponseSchema,
  GestoreInviteInfoSchema,
  GestoreBookingDetailSchema,
  GestoreBookingsResponseSchema,
  GestoreBookingsUnseenResponseSchema,
  GestoreBookingsSeenResponseSchema,
  GestoreChannelsResponseSchema,
  GestoreCheckResponseSchema,
  GestoreChecksResponseSchema,
  GestoreMoveRequestsResponseSchema,
  GestoreFieldSchema,
  GestoreStructureResponseSchema,
  LinkStatusSchema,
  LoginResponseSchema,
  MeResponseSchema,
  BookingNoteResponseSchema,
  PlayerNoticesResponseSchema,
  StructureNoticeCreatedSchema,
  StructureNoticesResponseSchema,
  OkSchema,
  OtpRequestResponseSchema,
  BookingCancelResponseSchema,
  MoveRequestResponseSchema,
  MoveAnswerResponseSchema,
  MoveCancelResponseSchema,
  RetrySearchResponseSchema,
  DeclinedResponseSchema,
  ReplacedResponseSchema,
  ReportCycleDetailSchema,
  ReportCyclesSchema,
  ReportOperationDetailSchema,
  ReportOperationsSchema,
  ReportPriceListSchema,
  PushStatusResponseSchema,
  ReportQualitySchema,
  ReportSummarySchema,
  ReportUseCasesSchema,
  SearchPreviewResponseSchema,
  StructureProfileSchema,
  StructureProfilesResponseSchema,
  SearchResponseSchema,
  ServiceStateResponseSchema,
  PlayerPlanResponseSchema,
  BillingUrlSchema,
  AdminPlayerRowSchema,
  AdminPlayersResponseSchema,
  TelegramLinkStartSchema,
  WhatsAppLinkStartSchema,
} from "./api-responses";
import { AdminPlayerPlanUpdateSchema, MaintenanceStatusSchema, PrefsSchema, type BillingCheckout, type BillingPortal } from "./api-requests";
import { AppConfigSchema, type AppConfig } from "./schemas";
import type { ServiceStateResponse } from "./api-responses";

const GestoreFieldResponse = z.object({ field: GestoreFieldSchema });
const ADMIN_LOGIN = z.object({ mfaRequired: z.literal(true), mfaToken: z.string() });
const ADMIN_ME = z.object({ email: z.string() });
const CONFLICT_RESPONSE = z.object({ status: z.string(), conflictId: z.string().optional() });
const ADMIN_STRUCTURE_WRITE = z.object({ structure: AdminStructureSchema, checklist: AdminStructureDetailSchema.shape.checklist });

export interface ApiClientOptions {
  /** Funzione fetch da usare (default: globalThis.fetch). */
  fetch?: typeof fetch;
}

/** Risposta non 2xx: `body` e' il JSON dell'errore (`{ error, ...extra }`), es. `{ error: "verification_required", missing }`. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    public readonly path: string,
  ) {
    super(`${path} -> ${status}`);
    this.name = "ApiError";
  }
  /** Codice errore leggibile: stringa per /api, `error.code` per /admin/api. */
  get code(): string | undefined {
    const p = ApiErrorSchema.safeParse(this.body);
    if (!p.success) return undefined;
    return typeof p.data.error === "string" ? p.data.error : p.data.error.code;
  }
}

type Q = { [k: string]: string | number | boolean | undefined | null } | object;
const qs = (q?: Q) => {
  const e = Object.entries(q ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return e.length ? `?${new URLSearchParams(e.map(([k, v]): [string, string] => [k, String(v)])).toString()}` : "";
};

/** Client API tipizzato; baseUrl vuoto = stessa origine. Ogni metodo valida la risposta con lo schema condiviso. */
export function createApiClient(baseUrl: string, options: ApiClientOptions = {}) {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = baseUrl.replace(/\/+$/, "");

  async function call<S extends z.ZodTypeAny>(method: string, path: string, schema: S, body?: unknown, headers: Record<string, string> = {}): Promise<z.infer<S>> {
    const res = await doFetch(`${base}${path}`, {
      method,
      credentials: "include",
      // FormData: il browser imposta da solo content-type e boundary
      headers: { ...(body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    const text = await res.text();
    const json: unknown = text ? JSON.parse(text) : null;
    if (!res.ok) throw new ApiError(res.status, json, path);
    return schema.parse(json);
  }
  const get = <S extends z.ZodTypeAny>(path: string, schema: S, q?: Q) => call("GET", `${path}${qs(q)}`, schema);
  const post = <S extends z.ZodTypeAny>(path: string, schema: S, body?: unknown, headers?: Record<string, string>) => call("POST", path, schema, body ?? {}, headers);
  const put = <S extends z.ZodTypeAny>(path: string, schema: S, body?: unknown) => call("PUT", path, schema, body ?? {});
  const patch = <S extends z.ZodTypeAny>(path: string, schema: S, body?: unknown) => call("PATCH", path, schema, body ?? {});
  const del = <S extends z.ZodTypeAny>(path: string, schema: S, body?: unknown) => call("DELETE", path, schema, body);
  const idem = (key?: string) => (key ? { "Idempotency-Key": key } : undefined);

  const auth = {
    register: (b: RegisterRequest) => post("/api/auth/register", MeResponseSchema, b),
    login: (b: LoginRequest) => post("/api/auth/login", LoginResponseSchema, b),
    logout: () => post("/api/auth/logout", OkSchema),
    emailOtpRequest: (b: EmailOtpRequest = {}) => post("/api/auth/email/otp/request", OtpRequestResponseSchema, b),
    reauthPassword: (b: ReauthPassword) => post("/api/auth/reauth/password", OkSchema, b),
    reauthOtpRequest: () => post("/api/auth/reauth/otp/request", OtpRequestResponseSchema, {}),
    reauthOtpVerify: (b: ReauthOtpVerify) => post("/api/auth/reauth/otp/verify", OkSchema, b),
    emailOtpVerify: (b: EmailOtpVerify) => post("/api/auth/email/otp/verify", OkSchema, b),
    phoneOtpRequest: (b: PhoneOtpRequest) => post("/api/auth/phone/otp/request", OtpRequestResponseSchema, b),
    phoneOtpVerify: (b: PhoneOtpVerify) => post("/api/auth/phone/otp/verify", OkSchema, b),
    passwordForgot: (b: PasswordForgot) => post("/api/auth/password/forgot", OkSchema, b),
    passwordReset: (b: PasswordReset) => post("/api/auth/password/reset", OkSchema, b),
    /** Navigazione (redirect): disponibile solo se `features.providers.google`. */
    googleStartUrl: () => `${base}/api/auth/google/start`,
  };

  /** Geocoding pubblico (Photon), senza sessione. `address`: via e civico per le strutture; `place`: qualsiasi luogo. */
  const geo = {
    suggest: (q: string, o: { kind: "address" | "place"; lat?: number; lng?: number }) =>
      get("/api/geo/suggest", GeocodeResponseSchema, { q, kind: o.kind, ...(o.lat != null && o.lng != null ? { lat: String(o.lat), lng: String(o.lng) } : {}) }),
    reverse: (lat: number, lng: number) => get("/api/geo/reverse", GeocodeResponseSchema, { lat: String(lat), lng: String(lng) }),
  };

  /** Pagamenti dei piani (Trello #116): ritornano l'indirizzo Stripe a cui mandare l'utente. */
  const billing = {
    checkout: (b: BillingCheckout) => post("/api/billing/checkout", BillingUrlSchema, b),
    portal: (b: BillingPortal = {}) => post("/api/billing/portal", BillingUrlSchema, b),
  };

  const me = {
    get: () => get("/api/me", MeResponseSchema),
    /** Piano del giocatore (Trello #115). */
    plan: () => get("/api/me/plan", PlayerPlanResponseSchema),
    prefs: () => get("/api/me/prefs", PrefsSchema),
    savePrefs: (b: Prefs) => put("/api/me/prefs", PrefsSchema, b),
    /** Tutorial al primo accesso (Trello #64): `hidden` = non aprirlo più da solo. */
    setTutorialHidden: (b: TutorialHiddenInput) => put("/api/me/tutorial", OkSchema, b),
    profiles: {
      list: () => get("/api/me/profiles", StructureProfilesResponseSchema),
      create: (b: StructureProfileInput) => post("/api/me/profiles", StructureProfileSchema, b),
      update: (id: string, b: StructureProfileInput) => put(`/api/me/profiles/${id}`, StructureProfileSchema, b),
      remove: (id: string) => del(`/api/me/profiles/${id}`, OkSchema),
    },
    deleteAccount: () => del("/api/me", OkSchema),
    setHome: (b: HomeInput) => put("/api/me/home", PrefsSchema, b),
    channels: () => get("/api/me/channels", ChannelsResponseSchema),
    setPrimaryChannel: (b: PrimaryChannel) => put("/api/me/channels/primary", ChannelsResponseSchema, b),
    linkEmail: () => post("/api/me/channels/email/link", ChannelsResponseSchema),
    telegramLinkStart: () => post("/api/me/channels/telegram/link", TelegramLinkStartSchema),
    telegramLinkStatus: () => get("/api/me/channels/telegram/link", LinkStatusSchema),
    telegramLinkConfirm: () => post("/api/me/channels/telegram/link/confirm", ChannelsResponseSchema),
    telegramLinkCancel: () => post("/api/me/channels/telegram/link/cancel", OkSchema),
    telegramRevoke: () => del("/api/me/channels/telegram", ChannelsResponseSchema),
    whatsappLinkStart: () => post("/api/me/channels/whatsapp/link", WhatsAppLinkStartSchema),
    whatsappLinkStatus: () => get("/api/me/channels/whatsapp/link", LinkStatusSchema),
    whatsappRevoke: () => del("/api/me/channels/whatsapp", ChannelsResponseSchema),
    pushSubscribe: (b: PushSubscriptionInput) => post("/api/me/push-subscriptions", OkSchema, b),
    pushUnsubscribe: (endpoint: string) => del("/api/me/push-subscriptions", OkSchema, { endpoint }),
    pushStatus: (endpoint: string) => post("/api/me/push-subscriptions/status", PushStatusResponseSchema, { endpoint }),
  };

  const player = {
    catalog: () => get("/api/catalog", CatalogResponseSchema),
    /** Tab «Calendario» (D58): strutture del formato in ordine di preferenza. */
    structures: (footballType: number) => get("/api/player/structures", PlayerStructuresResponseSchema, { footballType: String(footballType) }),
    /** Calendario per formato di una struttura: la settimana del lunedì `week` (YYYY-MM-DD); senza, quella del primo orario disponibile (D67, fino a 4 settimane, altrimenti la corrente). */
    calendar: (structureId: string, footballType: number, week?: string) =>
      get(`/api/player/structures/${structureId}/calendar`, PlayerCalendarResponseSchema, { footballType: String(footballType), ...(week ? { week } : { firstAvailable: "true" }) }),
    notices: (structureIds: string[]) => get("/api/notices", PlayerNoticesResponseSchema, { structureIds: structureIds.join(",") }),
    previewSearch: (b: SearchRequest) => post("/api/searches/preview", SearchPreviewResponseSchema, b),
    createSearch: (b: SearchRequest) => post("/api/searches", SearchResponseSchema, b),
    activeSearch: () => get("/api/searches/active", ActiveSearchResponseSchema),
    search: (id: string) => get(`/api/searches/${id}`, SearchResponseSchema),
    cancelSearch: (id: string) => post(`/api/searches/${id}/cancel`, OkSchema),
    acceptOption: (searchId: string, optionId: string, idempotencyKey?: string) => post(`/api/searches/${searchId}/options/${optionId}/accept`, AcceptOptionResponseSchema, {}, idem(idempotencyKey)),
    declineOption: (searchId: string, optionId: string) => post(`/api/searches/${searchId}/options/${optionId}/decline`, OkSchema),
    bookings: () => get("/api/bookings", BookingsResponseSchema),
    booking: (id: string) => get(`/api/bookings/${id}`, BookingResponseSchema),
    alternatives: (bookingId: string) => get(`/api/bookings/${bookingId}/alternatives`, AlternativesResponseSchema),
    acceptAlternative: (bookingId: string, b: AcceptAlternative) => post(`/api/bookings/${bookingId}/alternatives/accept`, ReplacedResponseSchema, b),
    /** «Annulla la prenotazione» prima dell'inizio (in qualsiasi momento, senza finestra); la struttura viene avvisata. */
    cancelBooking: (bookingId: string, idempotencyKey?: string) => post(`/api/bookings/${bookingId}/cancel`, BookingCancelResponseSchema, {}, idem(idempotencyKey)),
    /** «Sposta la partita»: richiesta alla struttura (stesso campo, nuovo orario); la prenotazione resta com'e' finche' non risponde. */
    requestMove: (bookingId: string, b: MoveRequestInput, idempotencyKey?: string) => post(`/api/bookings/${bookingId}/move-requests`, MoveRequestResponseSchema, b, idem(idempotencyKey)),
    retrySearch: (bookingId: string) => post(`/api/bookings/${bookingId}/retry-search`, RetrySearchResponseSchema, {}),
    declineAlternatives: (bookingId: string) => post(`/api/bookings/${bookingId}/alternatives/decline`, DeclinedResponseSchema),
  };

  /** Richieste di spostamento: risponde la controparte (gestore), ritira il richiedente. */
  const moveRequests = {
    answer: (requestId: string, b: MoveAnswerInput, idempotencyKey?: string) => post(`/api/move-requests/${requestId}/answer`, MoveAnswerResponseSchema, b, idem(idempotencyKey)),
    cancel: (requestId: string, idempotencyKey?: string) => post(`/api/move-requests/${requestId}/cancel`, MoveCancelResponseSchema, {}, idem(idempotencyKey)),
  };
  const sid = (structureId?: string) => ({ structureId });
  const gestore = {
    /** La pagina visibile conferma la ricezione di una verifica o di una richiesta di spostamento (risposta 204). */
    ackAlert: (q: AlertAckQuery) => call("POST", `/api/gestore/alerts/ack${qs(q)}`, z.null()),
    register: (b: GestoreRegister) => post("/api/gestore/register", MeResponseSchema, b),
    inviteInfo: (token: string) => get(`/api/gestore/invites/${encodeURIComponent(token)}`, GestoreInviteInfoSchema),
    phoneOtpRequest: (b: PhoneOtpRequest) => post("/api/gestore/phone/otp/request", OtpRequestResponseSchema, b),
    phoneOtpVerify: (b: PhoneOtpVerify) => post("/api/gestore/phone/otp/verify", OkSchema, b),
    structure: (structureId?: string) => get("/api/gestore/structure", GestoreStructureResponseSchema, sid(structureId)),
    updateStructure: (b: StructureUpdate, structureId?: string) => call("PUT", `/api/gestore/structure${qs(sid(structureId))}`, GestoreStructureResponseSchema.pick({ structure: true }), b),
    fields: (structureId?: string) => get("/api/gestore/fields", GestoreStructureResponseSchema.pick({ fields: true }), sid(structureId)),
    createField: (b: FieldInput, structureId?: string) => call("POST", `/api/gestore/fields${qs(sid(structureId))}`, GestoreFieldResponse, b),
    updateField: (id: string, b: Partial<FieldInput>) => put(`/api/gestore/fields/${id}`, GestoreFieldResponse, b),
    /** Foto del campo: multipart con il campo `photo` (jpeg, png o webp, max 5 MB). */
    uploadFieldPhoto: (id: string, file: Blob) => {
      const form = new FormData();
      form.append("photo", file);
      return put(`/api/gestore/fields/${id}/photo`, GestoreFieldResponse, form);
    },
    deleteFieldPhoto: (id: string) => del(`/api/gestore/fields/${id}/photo`, GestoreFieldResponse),
    checks: (status?: "pending" | "answered" | "all") => get("/api/gestore/checks", GestoreChecksResponseSchema, { status }),
    moveRequests: () => get("/api/gestore/move-requests", GestoreMoveRequestsResponseSchema),
    bookingsUnseen: () => get("/api/gestore/bookings/unseen", GestoreBookingsUnseenResponseSchema),
    markBookingsSeen: (before: string) => post("/api/gestore/bookings/seen", GestoreBookingsSeenResponseSchema, { before }),
    check: (id: string) => get(`/api/gestore/checks/${id}`, GestoreCheckResponseSchema),
    answerCheck: (id: string, b: CheckAnswer, idempotencyKey?: string) => post(`/api/gestore/checks/${id}/answer`, CheckAnswerResponseSchema, b, idem(idempotencyKey)),
    createExternalEvent: (b: ExternalEventInput) => post("/api/gestore/external-events", ExternalEventResponseSchema, b),
    createExternalEvents: (b: ExternalEventsBatchInput, idempotencyKey?: string) => post("/api/gestore/external-events/batch", ExternalEventsBatchResponseSchema, b, idem(idempotencyKey)),
    updateExternalEvent: (id: string, b: Partial<Omit<ExternalEventInput, "fieldId">> & { open?: boolean }) => patch(`/api/gestore/external-events/${id}`, ExternalEventResponseSchema.partial(), b),
    closeStructure: (b: ClosureInput, idempotencyKey?: string) => post("/api/gestore/closures", ClosureResponseSchema, b, idem(idempotencyKey)),
    previewClosure: (b: ClosurePreviewInput) => post("/api/gestore/closures/preview", ClosurePreviewResponseSchema, b),
    reopenClosure: (b: ClosureReopenInput) => post("/api/gestore/closures/reopen", ClosureReopenResponseSchema, b),
    deleteExternalEvent: (id: string, opts?: { open?: boolean; series?: "from" }) => {
      const q = [opts?.open ? "open=1" : "", opts?.series ? `series=${opts.series}` : ""].filter(Boolean).join("&");
      return del(`/api/gestore/external-events/${id}${q ? `?${q}` : ""}`, ExternalEventReleaseResponseSchema);
    },
    previewRecurringEvents: (b: RecurringEventsSpecInput) => post("/api/gestore/recurring-events/preview", RecurringEventsPreviewSchema, b),
    createRecurringEvents: (b: RecurringEventsSpecInput, idempotencyKey?: string) => post("/api/gestore/recurring-events", RecurringEventsCreatedSchema, b, idem(idempotencyKey)),
    calendar: (q: { fieldId?: string; from?: string; to?: string; structureId?: string }) => get("/api/gestore/calendar", CalendarResponseSchema, q),
    previewDelegation: (b: DelegationSpecInput) => post("/api/gestore/delegations/preview", DelegationPreviewResponseSchema, b),
    createDelegation: (b: DelegationSpecInput, idempotencyKey?: string) => post("/api/gestore/delegations", DelegationCreatedResponseSchema, b, idem(idempotencyKey)),
    delegations: () => get("/api/gestore/delegations", DelegationsResponseSchema),
    revokeDelegation: (id: string) => post(`/api/gestore/delegations/${id}/revoke`, DelegationRevokeResponseSchema),
    bookings: (from?: string) => get("/api/gestore/bookings", GestoreBookingsResponseSchema, { from }),
    booking: (id: string) => get(`/api/gestore/bookings/${id}`, GestoreBookingDetailSchema),
    reportConflict: (bookingId: string, b: ConflictReport) => post(`/api/gestore/bookings/${bookingId}/conflict`, CONFLICT_RESPONSE, b),
    addBookingNote: (bookingId: string, b: BookingNoteInput, idempotencyKey?: string) => post(`/api/gestore/bookings/${bookingId}/notes`, BookingNoteResponseSchema, b, idem(idempotencyKey)),
    /** «Proponi un altro orario»: richiesta al giocatore (anche un altro campo); la prenotazione resta com'e' finche' non risponde. */
    requestMove: (bookingId: string, b: GestoreMoveRequestInput, idempotencyKey?: string) => post(`/api/gestore/bookings/${bookingId}/move-requests`, MoveRequestResponseSchema, b, idem(idempotencyKey)),
    removeBookingNote: (bookingId: string, noteId: string) => del(`/api/gestore/bookings/${bookingId}/notes/${noteId}`, BookingNoteResponseSchema),
    notices: (structureId?: string) => get("/api/gestore/notices", StructureNoticesResponseSchema, sid(structureId)),
    addNotice: (b: NoticeCreateInput, idempotencyKey?: string, structureId?: string) => post(`/api/gestore/notices${qs(sid(structureId))}`, StructureNoticeCreatedSchema, b, idem(idempotencyKey)),
    removeNotice: (id: string) => del(`/api/gestore/notices/${id}`, StructureNoticeCreatedSchema),
    channels: (structureId?: string) => get("/api/gestore/channels", GestoreChannelsResponseSchema, sid(structureId)),
    setPrimaryChannel: (primary: PrimaryChannel["provider"], structureId?: string) => put("/api/gestore/channels", ChannelsResponseSchema, { primary, structureId }),
    setCallWindows: (b: CallWindowsInput) => put("/api/gestore/call-windows", GestoreStructureResponseSchema.shape.callWindows, b),
    serviceState: (structureId?: string) => get("/api/gestore/service-state", ServiceStateResponseSchema, sid(structureId)),
  };

  const admin = {
    config: () => get("/admin/api/auth/config", z.object({ configured: z.boolean() })),
    login: (b: AdminLogin) => post("/admin/api/auth/login", ADMIN_LOGIN, b),
    mfa: (b: AdminMfa) => post("/admin/api/auth/mfa", ADMIN_ME, b),
    logout: () => post("/admin/api/auth/logout", OkSchema),
    me: () => get("/admin/api/auth/me", ADMIN_ME),
    structures: (q: { q?: string; status?: string; footballType?: number; incomplete?: boolean; sort?: "name" | "created" | "updated"; page?: number; pageSize?: number } = {}) => get("/admin/api/structures", AdminStructureListSchema, q),
    structure: (id: string) => get(`/admin/api/structures/${id}`, AdminStructureDetailSchema),
    createStructure: (b: AdminStructureCreate) => post("/admin/api/structures", ADMIN_STRUCTURE_WRITE, b),
    updateStructure: (id: string, b: AdminStructurePatch) => patch(`/admin/api/structures/${id}`, ADMIN_STRUCTURE_WRITE, b),
    /** UC22: solo l'admin cambia lo stato dell'abbonamento (setup, trial, ending, active, expired). */
    setServiceState: (id: string, serviceState: ServiceStateResponse["serviceState"]) => put(`/admin/api/structures/${id}/service-state`, ADMIN_STRUCTURE_WRITE.pick({ structure: true }), { serviceState }),
    players: (q: { q?: string; offset?: number } = {}) => get("/admin/api/players", AdminPlayersResponseSchema, q),
    setPlayerPlan: (id: string, b: z.infer<typeof AdminPlayerPlanUpdateSchema>) => put(`/admin/api/players/${id}/plan`, AdminPlayerRowSchema, b),
    reportSummary: (q: ReportQuery = {}) => get("/admin/api/report/summary", ReportSummarySchema, q),
    reportOperations: (q: ReportQuery & { cursor?: string; limit?: number } = {}) => get("/admin/api/report/operations", ReportOperationsSchema, q),
    reportOperation: (id: string) => get(`/admin/api/report/operations/${id}`, ReportOperationDetailSchema),
    reportQuality: (q: ReportQuery = {}) => get("/admin/api/report/quality", ReportQualitySchema, q),
    reportPriceList: () => get("/admin/api/report/price-list", ReportPriceListSchema),
    reportCycles: (q: ReportQuery & { cursor?: string; limit?: number } = {}) => get("/admin/api/report/cycles", ReportCyclesSchema, q),
    reportCycle: (searchId: string) => get(`/admin/api/report/cycles/${searchId}`, ReportCycleDetailSchema),
    reportUseCases: (q: ReportQuery = {}) => get("/admin/api/report/use-cases", ReportUseCasesSchema, q),
    /** URL del CSV (apertura/scaricamento dal browser con il cookie admin). */
    reportCsvUrl: (q: ReportQuery & { level?: "operation" | "event" | "cycle" } = {}) => `${base}/admin/api/report/export.csv${qs(q)}`,
  };

  return {
    async getConfig(): Promise<AppConfig> {
      return get("/api/config", AppConfigSchema);
    },
    auth,
    /** Stato di manutenzione per ruolo (Trello #130): pubblico, senza sessione. */
    status: { get: () => get("/api/status", MaintenanceStatusSchema) },
    me,
    billing,
    geo,
    player,
    moveRequests,
    gestore,
    admin,
    /** URL dell'SSE `GET /api/events` (EventSource con `withCredentials`). */
    eventsUrl: (tab?: string) => `${base}/api/events${tab ? `?tab=${encodeURIComponent(tab)}` : ""}`,
    /** URL di `POST /api/events/presence` (senza body): il web lo chiama con `sendBeacon` o `fetch`. */
    presenceUrl: (tab: string, visible: boolean) => `${base}/api/events/presence?tab=${encodeURIComponent(tab)}&visible=${visible ? 1 : 0}`,
  };
}
export type ApiClient = ReturnType<typeof createApiClient>;

export interface ReportQuery {
  from?: string;
  to?: string;
  structureId?: string;
  dataMode?: "demo" | "real";
  channel?: string;
  markup?: number;
  type?: string;
  outcome?: string;
  unattributed?: boolean;
}
