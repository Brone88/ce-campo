import { z } from "zod";
import {
  APP_MODES,
  ENVIRONMENTS,
  FOOTBALL_TYPES,
  OPTION_STATES,
  SEARCH_MODES,
  SLOT_STATES,
} from "./domain";

export const ProviderFlagsSchema = z.object({
  openai: z.boolean(),
  telnyxWhatsapp: z.boolean(),
  telnyxVoice: z.boolean(),
  telnyxVerify: z.boolean(),
  telegram: z.boolean(),
  email: z.boolean(),
  spid: z.boolean(),
  google: z.boolean(),
  push: z.boolean(),
});
export type ProviderFlags = z.infer<typeof ProviderFlagsSchema>;

/** Risposta di GET /api/config. Nessun segreto. */
export const AppConfigSchema = z.object({
  brand: z.object({
    agentName: z.string(),
    serviceName: z.string(),
    companyName: z.string(),
    tagline: z.string(),
    poweredBy: z.string(),
  }),
  appMode: z.enum(APP_MODES),
  features: z.object({
    searchRecap: z.boolean(),
    providers: ProviderFlagsSchema,
  }),
  vapidPublicKey: z.string().nullable(),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

const FootballTypeSchema = z.union([z.literal(5), z.literal(7), z.literal(9), z.literal(11)]);
// compile-time guard: lo schema resta allineato a FOOTBALL_TYPES
const _footballTypes: readonly (typeof FOOTBALL_TYPES)[number][] = FootballTypeSchema.options.map(
  (o) => o.value,
);
void _footballTypes;

/** Snapshot immutabile dei parametri di una ricerca (docs/01 §2.2). */
export const SearchSnapshotSchema = z.object({
  startAt: z.string().datetime(),
  endAt: z.string().datetime(),
  footballType: FootballTypeSchema,
  environment: z.enum(ENVIRONMENTS).nullable(),
  maxPriceCents: z.number().int().nonnegative().nullable(),
  radiusKm: z.number().min(0).max(48),
  home: z.object({ lat: z.number(), lng: z.number(), label: z.string().nullable() }).nullable(),
  mode: z.enum(SEARCH_MODES),
  /** Campi nell'ordine di preferenza già filtrato dall'esclusione. */
  orderedFieldIds: z.array(z.string().uuid()),
  effectiveFirstChoiceFieldId: z.string().uuid().nullable(),
  authorizedPrices: z.record(z.string().uuid(), z.number().int().nonnegative()),
});
export type SearchSnapshot = z.infer<typeof SearchSnapshotSchema>;

export const SlotStateSchema = z.enum(SLOT_STATES);
export const OptionStateSchema = z.enum(OPTION_STATES);
