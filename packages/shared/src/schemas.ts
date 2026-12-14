import { z } from "zod";
import {
  APP_MODES,
  ENVIRONMENTS,
  FOOTBALL_TYPES,
  OPTION_STATES,
  SEARCH_MODES,
  SLOT_STATES,
  type FootballType,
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
  stripe: z.boolean(),
});
export type ProviderFlags = z.infer<typeof ProviderFlagsSchema>;

/** Risposta di GET /api/config. Nessun segreto. */
export const AppConfigSchema = z.object({
  brand: z.object({
    agentName: z.string(),
    /** Genere del nome dell’agente (AGENT_GENDER): vale se il nome non comincia con un articolo. */
    agentGender: z.enum(["m", "f"]).default("f"),
    serviceName: z.string(),
    companyName: z.string(),
    tagline: z.string(),
    poweredBy: z.string(),
  }),
  appMode: z.enum(APP_MODES),
  features: z.object({
    providers: ProviderFlagsSchema,
    /** Richieste di spostamento della partita (Trello #79/#80): false = azioni nascoste e endpoint «disabled». */
    moveRequests: z.boolean(),
  }),
  vapidPublicKey: z.string().nullable(),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

/** Formato di gioco: derivato da FOOTBALL_TYPES (fonte unica). */
export const FootballTypeSchema = z.custom<FootballType>(
  (v) => typeof v === "number" && (FOOTBALL_TYPES as readonly number[]).includes(v),
  { message: `Formato non valido: ammessi ${FOOTBALL_TYPES.join(", ")}` },
);

export const SlotStateSchema = z.enum(SLOT_STATES);
export const OptionStateSchema = z.enum(OPTION_STATES);
