import {
  ActivationChecklistSchema,
  AdminSettingsSchema,
  AdminStructureDetailSchema,
  AdminStructureListSchema,
  AdminStructureSchema,
  ApiError,
  CallWindowsViewSchema,
  GeocodeResponseSchema,
  GestoreFieldSchema,
  ReportCycleDetailSchema,
  ReportCyclesSchema,
  ReportOperationDetailSchema,
  ReportOperationsSchema,
  ReportPriceListSchema,
  ReportQualitySchema,
  ReportSummarySchema,
  ReportUseCasesSchema,
  type AdminSettings,
  type AdminSettingsValues,
  type AdminStructureCreate,
  type AdminStructureDetail,
  type AdminStructureList,
  type AdminStructurePatch,
  type CallWindowsInput,
  type FieldInput,
} from "@cecampo/shared";
type Infer<S extends { parse: (d: unknown) => unknown }> = ReturnType<S["parse"]>;

/**
 * Client dell'area admin. Il client condiviso copre solo una parte di /admin/api/*: qui sono
 * raccolte tutte le chiamate usate dalle schermate, con le stesse regole (cookie di sessione,
 * errori `{ error: { code, message, fields? } }` come `ApiError`).
 */

interface Parser<T> {
  parse(data: unknown): T;
}

export type Query = Record<string, string | number | boolean | undefined | null>;

export const toQuery = (q: Query = {}): string => {
  const e = Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== false);
  return e.length ? `?${new URLSearchParams(e.map(([k, v]): [string, string] => [k, v === true ? "1" : String(v)])).toString()}` : "";
};

const baseUrl = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

async function call<T>(method: string, path: string, parser: Parser<T> | null, body?: unknown, prefix = "/admin/api"): Promise<T> {
  const res = await fetch(`${baseUrl}${prefix}${path}`, {
    method,
    credentials: "include",
    // FormData: il browser imposta da solo content-type e boundary
    headers: body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : undefined,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) throw new ApiError(res.status, json, path);
  return parser ? parser.parse(json) : (json as T);
}

const get = <T>(path: string, parser: Parser<T> | null, q?: Query) => call("GET", `${path}${toQuery(q)}`, parser);

/** Messaggio e campi dell'errore standard admin. */
export function errorInfo(e: unknown): { status: number; code: string | undefined; message: string | undefined; fields: unknown; count: number | undefined } {
  if (e instanceof ApiError) {
    const b = e.body as { error?: { message?: string; fields?: unknown; count?: number } } | null;
    const err = b && typeof b.error === "object" ? b.error : undefined;
    return { status: e.status, code: e.code, message: err?.message, fields: err?.fields, count: typeof err?.count === "number" ? err.count : undefined };
  }
  return { status: 0, code: undefined, message: undefined, fields: undefined, count: undefined };
}

/* ───────────── tipi ───────────── */

export type Structure = Infer<typeof AdminStructureSchema>;
export type Checklist = Infer<typeof ActivationChecklistSchema>;
export type StructureField = Infer<typeof GestoreFieldSchema>;
export type CallWindowsView = Infer<typeof CallWindowsViewSchema>;
export type { AdminSettings, AdminSettingsValues, AdminStructureDetail, AdminStructureList };

export interface StructureWrite {
  structure: Structure;
  checklist: Checklist;
}

export interface ContactChannel {
  provider: "whatsapp" | "telegram" | "email";
  linked: boolean;
  verified: boolean;
  isPreferred: boolean;
  address: string | null;
}
export interface Contacts {
  managerUserId: string | null;
  channels: ContactChannel[];
  phone: { verified: boolean; number: string | null; role: string };
  preferred: string | null;
  dryRun: boolean;
  callWindows: CallWindowsView;
}

export interface AvailabilitySlot {
  startAt: string;
  endAt: string;
  state: string;
  checking: boolean;
  symbol: string;
  source: string | null;
  declaredAt: string | null;
  version: number | null;
  bookingCode: string | null;
}
export interface Availability {
  date: string;
  timezone: string;
  fields: Array<{ fieldId: string; fieldName: string; footballType: number; slots: AvailabilitySlot[] }>;
  latestObservations: Array<{ fieldName: string; state: string; source: string; startAt: string; endAt: string; at: string }>;
}

export type ReportSummary = Infer<typeof ReportSummarySchema>;
export type ReportOperations = Infer<typeof ReportOperationsSchema>;
export type ReportOperationDetail = Infer<typeof ReportOperationDetailSchema>;
export type ReportQuality = Infer<typeof ReportQualitySchema>;
export type ReportPriceList = Infer<typeof ReportPriceListSchema>;
export type ReportCycles = Infer<typeof ReportCyclesSchema>;
export type ReportCycleDetail = Infer<typeof ReportCycleDetailSchema>;
export type ReportUseCases = Infer<typeof ReportUseCasesSchema>;

export interface UnattributedPool {
  operations: number;
  costMicros: number;
  priceMicros: number;
  credits: number;
  coverage: number;
  byOutcome: Record<string, { count: number; costMicros: number }>;
}

export interface ReportParams extends Query {
  from?: string;
  to?: string;
  structureId?: string;
  unattributed?: boolean;
  dataMode?: "demo" | "real";
  channel?: string;
  markup?: number | string;
  type?: string;
  outcome?: string;
}

export const adminApi = {
  config: () => get<{ configured: boolean }>("/auth/config", null),
  login: (b: { email: string; password: string }) => call<{ mfaRequired: true; mfaToken: string }>("POST", "/auth/login", null, b),
  mfa: (b: { mfaToken: string; code: string }) => call<{ email: string }>("POST", "/auth/mfa", null, b),
  logout: () => call<{ ok: boolean }>("POST", "/auth/logout", null, {}),
  me: () => get<{ email: string }>("/auth/me", null),

  /** Suggerimenti di indirizzo: gli endpoint pubblici /api/geo/*, non quelli sotto /admin/api. */
  geo: {
    suggest: (q: string, o: { kind: "address" | "place"; lat?: number; lng?: number }) =>
      call("GET", `/geo/suggest${toQuery({ q, kind: o.kind, lat: o.lat, lng: o.lng })}`, GeocodeResponseSchema, undefined, "/api"),
    reverse: (lat: number, lng: number) => call("GET", `/geo/reverse${toQuery({ lat, lng })}`, GeocodeResponseSchema, undefined, "/api"),
  },

  getSettings: () => get<AdminSettings>("/settings", AdminSettingsSchema),
  saveSettings: (values: AdminSettingsValues, version: number) => call<AdminSettings>("PUT", "/settings", AdminSettingsSchema, { ...values, version }),

  structures: (q: Query) => get<AdminStructureList>("/structures", AdminStructureListSchema, q),
  structure: (id: string) => get<AdminStructureDetail>(`/structures/${id}`, AdminStructureDetailSchema),
  createStructure: (b: AdminStructureCreate) => call<StructureWrite>("POST", "/structures", null, b),
  updateStructure: (id: string, b: AdminStructurePatch) => call<StructureWrite>("PATCH", `/structures/${id}`, null, b),
  activate: (id: string) => call<StructureWrite>("POST", `/structures/${id}/activate`, null, {}),
  suspend: (id: string) => call<StructureWrite>("POST", `/structures/${id}/suspend`, null, {}),
  deleteStructure: (id: string) => call<void>("DELETE", `/structures/${id}`, null),
  archive: (id: string) => call<StructureWrite>("POST", `/structures/${id}/archive`, null, {}),
  setServiceState: (id: string, serviceState: Structure["serviceState"]) => call<{ structure: Structure }>("PUT", `/structures/${id}/service-state`, null, { serviceState }),
  setCancellation: (id: string, hours: number, version?: number) => call<{ structure: Structure }>("PUT", `/structures/${id}/cancellation-window`, null, { hours, version }),
  setManager: (id: string, userId: string | null) => call<{ structure: Structure }>("PUT", `/structures/${id}/manager`, null, { userId }),
  inviteManager: (id: string, email: string) => call<{ ok: boolean; inviteUrl: string }>("POST", `/structures/${id}/manager-invites`, null, { email }),

  addField: (id: string, b: FieldInput) => call<{ field: StructureField }>("POST", `/structures/${id}/fields`, null, b),
  updateField: (fieldId: string, b: Partial<FieldInput>) => call<{ field: StructureField }>("PATCH", `/fields/${fieldId}`, null, b),
  /** Foto del campo: multipart con il campo `photo` (jpeg, png o webp, max 5 MB). */
  uploadFieldPhoto: (id: string, fieldId: string, file: Blob) => {
    const form = new FormData();
    form.append("photo", file);
    return call<{ field: StructureField }>("PUT", `/structures/${id}/fields/${fieldId}/photo`, null, form);
  },
  deleteFieldPhoto: (id: string, fieldId: string) => call<{ field: StructureField }>("DELETE", `/structures/${id}/fields/${fieldId}/photo`, null),
  deactivateField: (fieldId: string) => call<{ field: StructureField }>("POST", `/fields/${fieldId}/deactivate`, null, {}),

  contacts: (id: string) => get<Contacts>(`/structures/${id}/contacts`, null),
  setPreferred: (id: string, channel: ContactChannel["provider"]) => call<{ structure: Structure }>("PUT", `/structures/${id}/contacts/preferred`, null, { channel }),
  linkChannel: (id: string, channel: ContactChannel["provider"]) => call<Record<string, unknown>>("POST", `/structures/${id}/contacts/${channel}/link`, null, {}),
  setCallWindows: (id: string, b: CallWindowsInput) => call<CallWindowsView>("PUT", `/structures/${id}/call-windows`, CallWindowsViewSchema, b),

  availability: (id: string, date?: string) => get<Availability>(`/structures/${id}/availability`, null, { date }),

  reportSummary: (q: ReportParams) => get<ReportSummary>("/report/summary", ReportSummarySchema, q),
  reportOperations: (q: ReportParams & { cursor?: string; limit?: number }) => get<ReportOperations>("/report/operations", ReportOperationsSchema, q),
  reportOperation: (id: string, markup?: number | string) => get<ReportOperationDetail>(`/report/operations/${id}`, ReportOperationDetailSchema, { markup }),
  reportUnattributed: (q: ReportParams) => get<UnattributedPool>("/report/unattributed", null, q),
  reportQuality: (q: ReportParams) => get<ReportQuality>("/report/quality", ReportQualitySchema, q),
  reportCycles: (q: ReportParams & { cursor?: string; limit?: number }) => get<ReportCycles>("/report/cycles", ReportCyclesSchema, q),
  reportCycle: (searchId: string) => get<ReportCycleDetail>(`/report/cycles/${searchId}`, ReportCycleDetailSchema),
  reportUseCases: (q: ReportParams) => get<ReportUseCases>("/report/use-cases", ReportUseCasesSchema, q),
  reportPriceList: () => get<ReportPriceList>("/report/price-list", ReportPriceListSchema),
  /** Collegamento diretto (il browser invia il cookie admin). */
  reportCsvUrl: (q: ReportParams, level: "operation" | "event" | "cycle" = "operation") => `${baseUrl}/admin/api/report/export.csv${toQuery({ ...q, level: level === "operation" ? undefined : level })}`,
};
