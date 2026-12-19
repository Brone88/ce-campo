import { z } from "zod";
import { APP_MODES, type AppConfig, type ProviderFlags } from "@cecampo/shared";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";

/** Brand fallback values live in config, not in code (docs/00 D9). */
const BRAND_DEFAULTS = JSON.parse(
  readFileSync(new URL("../../config/brand.defaults.json", import.meta.url), "utf-8"),
) as Record<"AGENT_NAME" | "BRAND_SERVICE_NAME" | "BRAND_COMPANY_NAME" | "BRAND_TAGLINE" | "BRAND_POWERED_BY", string> & { AGENT_GENDER: "m" | "f" };

/** Stringa vuota = non impostata (le env_file di Docker passano `VAR=`). */
const empty = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const str = () => z.preprocess(empty, z.string().optional());
const strDefault = (d: string) => z.preprocess(empty, z.string().default(d));
/** Interruttore on/off: accetta on/off, true/false, 1/0 (qualsiasi maiuscola). */
const flag = (d: boolean) =>
  z.preprocess((v) => {
    const x = empty(v);
    if (typeof x !== "string") return x;
    const s = x.trim().toLowerCase();
    if (["on", "true", "1"].includes(s)) return true;
    if (["off", "false", "0"].includes(s)) return false;
    return x;
  }, z.boolean().default(d));
const num = (d: number) => z.preprocess(empty, z.coerce.number().default(d));

export const EnvSchema = z.object({
  // App
  APP_MODE: z.preprocess(empty, z.enum(APP_MODES)),
  PORT: num(3000),
  PUBLIC_BASE_URL: str(),
  WEB_BASE_URL: str(),
  CORS_ORIGINS: strDefault(""),
  TRUST_PROXY: strDefault("false"),
  SESSION_SECRET: str(),
  COOKIE_DOMAIN: str(),
  COOKIE_SAMESITE: z.preprocess(empty, z.enum(["lax", "strict", "none"]).default("lax")),
  DATABASE_URL: strDefault("postgres://cecampo:cecampo@localhost:5432/cecampo"),

  // Brand
  AGENT_NAME: strDefault(BRAND_DEFAULTS.AGENT_NAME),
  AGENT_GENDER: z.preprocess(empty, z.enum(["m", "f"]).default(BRAND_DEFAULTS.AGENT_GENDER)),
  BRAND_SERVICE_NAME: strDefault(BRAND_DEFAULTS.BRAND_SERVICE_NAME),
  BRAND_COMPANY_NAME: strDefault(BRAND_DEFAULTS.BRAND_COMPANY_NAME),
  BRAND_TAGLINE: strDefault(BRAND_DEFAULTS.BRAND_TAGLINE),
  BRAND_POWERED_BY: strDefault(BRAND_DEFAULTS.BRAND_POWERED_BY),

  // Gestore
  GESTORE_CHECK_FALLBACK_MINUTES: num(15),
  GESTORE_FIELD_CHOICE_MINUTES: num(10),
  PHONE_RETRY_INTERVAL_MIN: num(10),
  PHONE_RETRY_MAX: num(3),
  PHONE_CONCURRENT_CALLS: num(3),
  PHONE_BUSY_DEFER_SEC: num(90),
  GESTORE_PUSH_ACK_SECONDS: num(90),

  // Report
  PRICE_LIST_FILE: strDefault("config/price-list.json"),
  CREDITS_PER_EUR: num(10),
  GESTORE_TRIAL_CREDITS: num(160),
  REPORT_MARKUP: num(1),
  // euro per un dollaro: costi dei fornitori in USD (predefinito dell'impostazione «Cambio USD → EUR»)
  REPORT_USD_EUR_RATE: num(0.92),
  REPORT_CONVERSATION_IDLE_MIN: num(30),
  REPORT_RETENTION_DAYS: num(90),

  // Piani (Trello #115): prezzi mensili in euro, giorni di prova, tetto giornaliero di token del piano gratuito (predefiniti delle impostazioni admin)
  PLAYER_PLAN_PRICE_EUR: num(4.99),
  GESTORE_PLAN_PRICE_EUR: num(49),
  PLAYER_TRIAL_DAYS: num(14),
  GESTORE_TRIAL_DAYS: num(30),
  PLAYER_FREE_DAILY_TOKENS: num(60000),


  // Richieste di spostamento della partita (Trello #79/#80): dipendono da template e assistente vocale, spente di default
  MOVE_REQUESTS: flag(false),

  // Account
  ACCOUNT_DELETION_GRACE_DAYS: z.preprocess(empty, z.coerce.number().int().min(0).default(30)),
  // Avvisi di struttura/campo (Trello #63): avvisa i giocatori con partite nei prossimi N giorni (0 = nessuna notifica)
  NOTICE_ALERT_DAYS: z.preprocess(empty, z.coerce.number().int().min(0).default(7)),

  // Admin
  ADMIN_EMAIL: str(),
  ADMIN_PASSWORD: str(),
  ADMIN_TOTP_SECRET: str(),

  // OpenAI
  OPENAI_API_KEY: str(),
  OPENAI_DELEGATION_MODEL: strDefault("gpt-6-luna"),
  OPENAI_TRANSCRIBE_MODEL: strDefault("gpt-4o-mini-transcribe"),
  // Classificatore di pertinenza delle sessioni (Trello #72, fase D): chiamata breve a output strutturato
  OPENAI_CLASSIFIER_MODEL: str(), // assente: si usa OPENAI_DELEGATION_MODEL (vedi classifierModel())
  AGENT_TURNS_PER_HOUR: z.preprocess(empty, z.coerce.number().int().positive().default(60)),
  AGENT_TURNS_PER_DAY: z.preprocess(empty, z.coerce.number().int().positive().default(200)),

  // Telnyx
  TELNYX_API_KEY: str(),
  TELNYX_PUBLIC_KEY: str(),
  TELNYX_CALLER_NUMBER: str(),
  TELNYX_VERIFY_PROFILE_ID: str(),
  TELNYX_WHATSAPP_MESSAGING_PROFILE_ID: str(),
  TELNYX_WHATSAPP_NUMBER: str(),
  // Template WhatsApp approvati da Meta per i messaggi al gestore fuori dalle 24h; non impostati = messaggio di sessione
  TELNYX_WA_TEMPLATE_CHECK: str(),
  TELNYX_WA_TEMPLATE_NOTICE: str(),
  // Template per le notifiche al giocatore: prenotazione_confermata, campo_disponibile, problema_prenotazione, prenotazione_annullata, nessuna_disponibilita
  TELNYX_WA_TEMPLATE_BOOKED: str(),
  TELNYX_WA_TEMPLATE_OPTION: str(),
  TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE: str(),
  TELNYX_WA_TEMPLATE_CONFLICT: str(),
  TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED: str(),
  TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY: str(),
  TELNYX_WA_TEMPLATE_EXHAUSTED: str(),
  TELNYX_WA_TEMPLATE_BOOKING_NOTE: str(),
  TELNYX_WA_TEMPLATE_BOOKING_CANCELLED: str(),
  TELNYX_WA_TEMPLATE_MOVE_REQUEST: str(),
  TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER: str(),
  TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER_CANCEL: str(),
  TELNYX_WA_TEMPLATE_MOVE_RESULT: str(),
  TELNYX_WA_TEMPLATE_TRIAL_ENDED: str(),
  // Chiavi dei template che hanno bottoni quick reply (CSV): solo per queste si inviano i payload. Si toglie la chiave quando l'env punta al template senza bottoni.
  TELNYX_WA_TEMPLATE_BUTTON_KEYS: z.string().default("check,notice,option,conflict,exhausted"), // vuoto = nessuna chiave (non il predefinito)
  TELNYX_WA_TEMPLATE_LANG: strDefault("it"),
  // Minuti tolti alle 24 ore della finestra di Meta: oltre «24h - margine» dall'ultimo messaggio del contatto si usa il template
  WA_WINDOW_MARGIN_MINUTES: z.preprocess(empty, z.coerce.number().int().min(0).max(600).default(15)),
  TELNYX_ASSISTANT_ID: str(),
  TELNYX_VOICE_APP_ID: str(),
  // Profilo vocale in uscita: Admin → Impostazioni vi imposta concurrent_call_limit (facoltativo)
  TELNYX_OUTBOUND_VOICE_PROFILE_ID: str(),
  TELNYX_INBOUND_NUMBER: str(),
  TELNYX_INBOUND_WHITELIST: str(),

  // Stripe (Trello #116): senza entrambe i pagamenti restano manuali (billing non disponibile)
  STRIPE_SECRET_KEY: str(),
  STRIPE_WEBHOOK_SECRET: str(),

  // Telegram
  TELEGRAM_BOT_TOKEN: str(),
  TELEGRAM_WEBHOOK_SECRET: str(),
  TELEGRAM_BOT_USERNAME: str(),

  // Email
  RESEND_API_KEY: str(),
  RESEND_FROM_EMAIL: str(),

  // Identità
  SPID_INTERNAL_SECRET: str(),
  SPID_IDENTITY_SECRET: str(),
  SPID_BACKEND_URL: str(),
  SPID_COMPLETE_URL: str(),
  SPID_IDP_ENTITY_ID: str(),
  // IdP di test e validatore: li legge l'adapter SPID, qui servono solo a rifiutarli in production
  SPID_TESTENV_URL: str(),
  SPID_VALIDATOR_URL: str(),
  GOOGLE_OAUTH_CLIENT_ID: str(),
  GOOGLE_OAUTH_CLIENT_SECRET: str(),

  // Push
  VAPID_PUBLIC_KEY: str(),
  VAPID_PRIVATE_KEY: str(),
  VAPID_SUBJECT: str(),

  // Geocoding
  PHOTON_URL: strDefault("https://photon.komoot.io"),

  // Tunnel
  CLOUDFLARE_TUNNEL_TOKEN: str(),

  // Strumenti dell'assistente Telnyx (Bearer dei webhook /webhooks/telnyx/tools/*)
  TELNYX_TOOLS_SECRET: str(),

  // Motore vocale (Trello #98): `telnyx` = assistente Telnyx (predefinito), `elevenlabs` = la chiamata resta su Call Control e
  // viene trasferita via SIP all'agente ElevenLabs (docs/elevenlabs-agent.md)
  VOICE_ENGINE: z.preprocess(empty, z.enum(["telnyx", "elevenlabs"]).default("telnyx")),
  ELEVENLABS_SIP_URI: str(),
  ELEVENLABS_SIP_USERNAME: str(),
  ELEVENLABS_SIP_PASSWORD: str(),
  // Bearer del webhook di inizializzazione `/webhooks/elevenlabs/init`
  ELEVENLABS_INIT_SECRET: str(),
  // Segreto di firma (HMAC) del webhook post-chiamata `/webhooks/elevenlabs/post-call`
  ELEVENLABS_WEBHOOK_SECRET: str(),
  ELEVENLABS_AGENT_ID: str(),
});

export type RawEnv = z.infer<typeof EnvSchema>;

/** Con `VOICE_ENGINE=elevenlabs` queste servono davvero: senza, le chiamate fallirebbero a runtime. */
export const ELEVENLABS_REQUIRED_ENV = ["ELEVENLABS_SIP_URI", "ELEVENLABS_INIT_SECRET", "ELEVENLABS_WEBHOOK_SECRET"] as const satisfies readonly (keyof RawEnv)[];

/**
 * Variabili obbligatorie in TUTTI gli ambienti (dev, staging, production): le chiavi vere servono anche in sviluppo,
 * non esiste nessuna simulazione. Telegram e Google restano facoltativi (feature flag: senza, la UI li nasconde).
 */
export const REQUIRED_ENV = [
  "APP_MODE",
  "SESSION_SECRET",
  "PUBLIC_BASE_URL",
  "WEB_BASE_URL",
  "ADMIN_EMAIL",
  "ADMIN_PASSWORD",
  "ADMIN_TOTP_SECRET",
  "OPENAI_API_KEY",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "TELNYX_API_KEY",
  "TELNYX_PUBLIC_KEY",
  "TELNYX_VERIFY_PROFILE_ID",
  "TELNYX_WHATSAPP_MESSAGING_PROFILE_ID",
  "TELNYX_CALLER_NUMBER",
  "TELNYX_VOICE_APP_ID",
  "TELNYX_ASSISTANT_ID",
  "TELNYX_TOOLS_SECRET",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",
  "SPID_INTERNAL_SECRET",
  "SPID_IDENTITY_SECRET",
] as const satisfies readonly (keyof RawEnv)[];
type RequiredKey = (typeof REQUIRED_ENV)[number];

export type Env = Omit<RawEnv, RequiredKey> & Record<Exclude<RequiredKey, "APP_MODE">, string> & { APP_MODE: RawEnv["APP_MODE"] };

/** Identità di test di spid-testenv2: ammessa in dev e staging, mai in production. */
export const SPID_TEST_IDP_ENTITY_ID = "xx_testenv2";

/** Origine (schema://host[:porta]) di un URL assoluto http(s); `undefined` se non e' valido. */
function httpOrigin(v: string): string | undefined {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * TRUST_PROXY ammesso in production: numero di hop (1-9) oppure elenco di subnet (IP, CIDR o i nomi di Express).
 * Con `true`, o una subnet che copre tutto, chiunque sceglierebbe il proprio IP; con `false` i limiti per IP
 * vedrebbero solo quello del proxy.
 */
function validTrustProxy(v: string): boolean {
  if (/^\d+$/.test(v)) return /^[1-9]$/.test(v);
  return v.split(",").every((part) => {
    const s = part.trim();
    if (["loopback", "linklocal", "uniquelocal"].includes(s)) return true;
    const [ip, prefix, ...rest] = s.split("/");
    const family = isIP(ip!);
    if (!family || rest.length > 0) return false;
    return prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) >= 1 && Number(prefix) <= (family === 4 ? 32 : 128));
  });
}

/** Origini consentite dal CORS: l'origine di WEB_BASE_URL piu' CORS_ORIGINS (gia' normalizzate), senza doppioni. */
export function corsAllowList(e: Pick<Env, "WEB_BASE_URL" | "CORS_ORIGINS">): string[] {
  const extra = e.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);
  return [...new Set([new URL(e.WEB_BASE_URL).origin, ...extra])];
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const missing = REQUIRED_ENV.filter((k) => empty(source[k]) === undefined);
  if (missing.length > 0) {
    throw new Error(`Configurazione incompleta, variabili mancanti: ${missing.join(", ")}`);
  }
  const raw = EnvSchema.parse(source) as Env;
  if (raw.VOICE_ENGINE === "elevenlabs") {
    const absent = ELEVENLABS_REQUIRED_ENV.filter((k) => !raw[k]);
    if (absent.length > 0) throw new Error(`Configurazione incompleta con VOICE_ENGINE=elevenlabs, variabili mancanti: ${absent.join(", ")}`);
  }

  // Gli URL devono essere assoluti http(s) in ogni modalita'; CORS_ORIGINS viene normalizzato alle sole origini.
  const invalid: string[] = [];
  for (const name of ["PUBLIC_BASE_URL", "WEB_BASE_URL"] as const) {
    if (!httpOrigin(raw[name])) invalid.push(name);
  }
  const corsOrigins: string[] = [];
  for (const o of raw.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)) {
    const origin = httpOrigin(o);
    if (origin) corsOrigins.push(origin);
    else invalid.push(`CORS_ORIGINS (${o})`);
  }
  if (invalid.length > 0) {
    throw new Error(`Configurazione non valida, URL http(s) assoluti attesi in: ${invalid.join(", ")}`);
  }
  raw.CORS_ORIGINS = corsOrigins.join(",");

  if (raw.APP_MODE === "production") {
    const errors: string[] = [];
    const urls: [string, string][] = [
      ["PUBLIC_BASE_URL", raw.PUBLIC_BASE_URL],
      ["WEB_BASE_URL", raw.WEB_BASE_URL],
      ...corsOrigins.map((o): [string, string] => ["CORS_ORIGINS", o]),
    ];
    for (const [name, url] of urls) if (!url.startsWith("https://")) errors.push(`${name} deve essere un URL https in production`);
    if (Buffer.byteLength(raw.SESSION_SECRET, "utf8") < 32) errors.push("SESSION_SECRET deve avere almeno 32 byte in production");
    if (!raw.SPID_IDP_ENTITY_ID || raw.SPID_IDP_ENTITY_ID === SPID_TEST_IDP_ENTITY_ID)
      errors.push(`SPID_IDP_ENTITY_ID deve indicare un IdP reale in production (non ${SPID_TEST_IDP_ENTITY_ID}, ne' vuoto)`);
    // Con una di queste l'adapter considera fidato un IdP dove chiunque sceglie la propria identita'.
    for (const name of ["SPID_TESTENV_URL", "SPID_VALIDATOR_URL"] as const) if (raw[name]) errors.push(`${name} non deve essere impostata in production`);
    if (!validTrustProxy(raw.TRUST_PROXY)) errors.push("TRUST_PROXY deve essere il numero di proxy davanti all'api (1-9) o un elenco di subnet in production");
    if (raw.ADMIN_PASSWORD.length < 16) errors.push("ADMIN_PASSWORD deve avere almeno 16 caratteri in production");
    for (const name of ["TELNYX_TOOLS_SECRET", "SPID_INTERNAL_SECRET", "SPID_IDENTITY_SECRET", "TELEGRAM_WEBHOOK_SECRET"] as const)
      if ((raw[name]?.length ?? 24) < 24) errors.push(`${name} deve avere almeno 24 caratteri in production`);
    if (raw.COOKIE_SAMESITE === "none") errors.push("COOKIE_SAMESITE non puo' essere none in production");
    if (errors.length > 0) throw new Error(`Configurazione non valida per APP_MODE=production: ${errors.join("; ")}`);
  }
  return raw;
}

const all = (...v: (string | undefined)[]) => v.every((x) => !!x);

export function computeProviders(e: Env): ProviderFlags {
  return {
    openai: all(e.OPENAI_API_KEY),
    telnyxWhatsapp: all(
      e.TELNYX_API_KEY,
      e.TELNYX_PUBLIC_KEY,
      e.TELNYX_WHATSAPP_MESSAGING_PROFILE_ID,
      e.TELNYX_WHATSAPP_NUMBER ?? e.TELNYX_CALLER_NUMBER,
    ),
    telnyxVoice: all(e.TELNYX_API_KEY, e.TELNYX_PUBLIC_KEY, e.TELNYX_CALLER_NUMBER, e.TELNYX_VOICE_APP_ID),
    telnyxVerify: all(e.TELNYX_API_KEY, e.TELNYX_VERIFY_PROFILE_ID),
    telegram: all(e.TELEGRAM_BOT_TOKEN, e.TELEGRAM_WEBHOOK_SECRET, e.TELEGRAM_BOT_USERNAME),
    email: all(e.RESEND_API_KEY, e.RESEND_FROM_EMAIL),
    spid: all(e.SPID_INTERNAL_SECRET, e.SPID_IDENTITY_SECRET),
    google: all(e.GOOGLE_OAUTH_CLIENT_ID, e.GOOGLE_OAUTH_CLIENT_SECRET),
    push: all(e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY, e.VAPID_SUBJECT),
    stripe: all(e.STRIPE_SECRET_KEY, e.STRIPE_WEBHOOK_SECRET),
  };
}

export function computeBrand(e: Env): AppConfig["brand"] {
  return {
    agentName: e.AGENT_NAME,
    agentGender: e.AGENT_GENDER,
    serviceName: e.BRAND_SERVICE_NAME,
    companyName: e.BRAND_COMPANY_NAME,
    tagline: e.BRAND_TAGLINE,
    poweredBy: e.BRAND_POWERED_BY,
  };
}

export function computeFeatures(e: Env): AppConfig["features"] {
  return {
    providers: computeProviders(e),
    moveRequests: e.MOVE_REQUESTS,
  };
}

/** GET /api/config: nessun segreto, solo la chiave VAPID pubblica. */
export function buildAppConfig(e: Env): AppConfig {
  return {
    brand: computeBrand(e),
    appMode: e.APP_MODE,
    features: computeFeatures(e),
    vapidPublicKey: e.VAPID_PUBLIC_KEY,
  };
}
