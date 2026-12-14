import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AppConfigSchema } from "@cecampo/shared";
import { buildAppConfig, corsAllowList, parseEnv, REQUIRED_ENV } from "../src/config/parse";

/** Insieme minimo valido: tutte le variabili obbligatorie, nessuna facoltativa. */
const base: Record<string, string> = {
  APP_MODE: "dev",
  SESSION_SECRET: "dev-session-secret",
  PUBLIC_BASE_URL: "http://localhost:3000",
  WEB_BASE_URL: "http://localhost:5173",
  ADMIN_EMAIL: "admin@example.com",
  ADMIN_PASSWORD: "password",
  ADMIN_TOTP_SECRET: "JBSWY3DPEHPK3PXP",
  OPENAI_API_KEY: "sk-x",
  RESEND_API_KEY: "re_x",
  RESEND_FROM_EMAIL: "noreply@example.com",
  TELNYX_API_KEY: "KEY_x",
  TELNYX_PUBLIC_KEY: "pub",
  TELNYX_VERIFY_PROFILE_ID: "verify",
  TELNYX_WHATSAPP_MESSAGING_PROFILE_ID: "msg",
  TELNYX_CALLER_NUMBER: "+390000000000",
  TELNYX_VOICE_APP_ID: "voice",
  TELNYX_ASSISTANT_ID: "assistant",
  TELNYX_TOOLS_SECRET: "tools",
  VAPID_PUBLIC_KEY: "vp",
  VAPID_PRIVATE_KEY: "vk",
  VAPID_SUBJECT: "mailto:a@example.com",
  SPID_INTERNAL_SECRET: "si",
  SPID_IDENTITY_SECRET: "sd",
};

const production = {
  ...base,
  APP_MODE: "production",
  SESSION_SECRET: "x".repeat(32),
  PUBLIC_BASE_URL: "https://api.example.com",
  WEB_BASE_URL: "https://app.example.com",
  SPID_IDP_ENTITY_ID: "https://idp.example.com",
};

const without = (src: Record<string, string>, ...keys: string[]) => Object.fromEntries(Object.entries(src).filter(([k]) => !keys.includes(k)));

describe("env parsing", () => {
  it("builds a valid app config; Telegram and Google stay off when not configured", () => {
    const env = parseEnv(base);
    const config = buildAppConfig(env);

    expect(() => AppConfigSchema.parse(config)).not.toThrow();
    expect(config.appMode).toBe("dev");
    expect(config.brand.agentName).toBe("Il Joker");
    expect(Object.keys(config.features).sort()).toEqual(["moveRequests", "providers"]);
    expect(config.features.providers).toMatchObject({
      openai: true,
      email: true,
      telnyxWhatsapp: true,
      telnyxVoice: true,
      telnyxVerify: true,
      spid: true,
      push: true,
      telegram: false,
      google: false,
      stripe: false,
    });
    expect(config.vapidPublicKey).toBe("vp");
    expect(env.GESTORE_CHECK_FALLBACK_MINUTES).toBe(15);
    expect(env.GESTORE_PUSH_ACK_SECONDS).toBe(90);
    expect(env.GESTORE_TRIAL_CREDITS).toBe(160);
  });

  it("lists every missing required variable by name, in every mode", () => {
    for (const mode of ["dev", "staging", "production"]) {
      expect(() => parseEnv({ APP_MODE: mode })).toThrow(/variabili mancanti/);
    }
    let message = "";
    try {
      parseEnv({ ...without(base, "OPENAI_API_KEY", "TELNYX_TOOLS_SECRET", "SPID_IDENTITY_SECRET"), RESEND_API_KEY: "   " });
    } catch (e) {
      message = (e as Error).message;
    }
    for (const name of ["OPENAI_API_KEY", "TELNYX_TOOLS_SECRET", "SPID_IDENTITY_SECRET", "RESEND_API_KEY"]) expect(message).toContain(name);
    expect(message).not.toContain("SESSION_SECRET");
  });

  it("agent turn caps default to 60/200 and must be positive integers", () => {
    const env = parseEnv(base);
    expect([env.AGENT_TURNS_PER_HOUR, env.AGENT_TURNS_PER_DAY]).toEqual([60, 200]);
    expect(parseEnv({ ...base, AGENT_TURNS_PER_HOUR: "5", AGENT_TURNS_PER_DAY: "" }).AGENT_TURNS_PER_HOUR).toBe(5);
    for (const bad of ["0", "-1", "1.5", "abc"]) {
      expect(() => parseEnv({ ...base, AGENT_TURNS_PER_HOUR: bad })).toThrow();
      expect(() => parseEnv({ ...base, AGENT_TURNS_PER_DAY: bad })).toThrow();
    }
  });

  it("requires APP_MODE and rejects unknown values", () => {
    expect(() => parseEnv(without(base, "APP_MODE"))).toThrow(/APP_MODE/);
    expect(() => parseEnv({ ...base, APP_MODE: "demo" })).toThrow();
  });

  it("VOICE_ENGINE defaults to telnyx and accepts elevenlabs; the ElevenLabs variables are optional", () => {
    const def = parseEnv(base);
    expect(def.VOICE_ENGINE).toBe("telnyx");
    expect(def.ELEVENLABS_SIP_URI).toBeUndefined();
    expect(parseEnv({ ...base, VOICE_ENGINE: "" }).VOICE_ENGINE).toBe("telnyx");
    expect(parseEnv({ ...base, ELEVENLABS_AGENT_ID: "agent_x" }).ELEVENLABS_AGENT_ID).toBe("agent_x");
    expect(() => parseEnv({ ...base, VOICE_ENGINE: "openai" })).toThrow();
  });

  it("VOICE_ENGINE=elevenlabs requires the SIP URI and both secrets, by name", () => {
    const full = { ...base, VOICE_ENGINE: "elevenlabs", ELEVENLABS_SIP_URI: "sip:+39@sip.rtc.elevenlabs.io:5060", ELEVENLABS_INIT_SECRET: "i", ELEVENLABS_WEBHOOK_SECRET: "w" };
    expect(parseEnv(full).VOICE_ENGINE).toBe("elevenlabs");
    expect(() => parseEnv({ ...base, VOICE_ENGINE: "elevenlabs" })).toThrow(/ELEVENLABS_SIP_URI, ELEVENLABS_INIT_SECRET, ELEVENLABS_WEBHOOK_SECRET/);
    expect(() => parseEnv(without(full, "ELEVENLABS_WEBHOOK_SECRET"))).toThrow(/ELEVENLABS_WEBHOOK_SECRET/);
    expect(() => parseEnv({ ...full, ELEVENLABS_INIT_SECRET: "" })).toThrow(/ELEVENLABS_INIT_SECRET/);
  });

  it("treats empty strings as unset", () => {
    const env = parseEnv({ ...base, AGENT_NAME: "" });
    expect(env.AGENT_NAME).toBe("Il Joker");
  });

  it("enables Telegram only when all its variables are present", () => {
    expect(buildAppConfig(parseEnv({ ...base, TELEGRAM_BOT_TOKEN: "1:abc", TELEGRAM_WEBHOOK_SECRET: "s" })).features.providers.telegram).toBe(false);
    expect(
      buildAppConfig(parseEnv({ ...base, TELEGRAM_BOT_TOKEN: "1:abc", TELEGRAM_WEBHOOK_SECRET: "s", TELEGRAM_BOT_USERNAME: "bot" })).features.providers.telegram,
    ).toBe(true);
  });

  it("MOVE_REQUESTS defaults off and accepts on/off", () => {
    expect(buildAppConfig(parseEnv(base)).features.moveRequests).toBe(false);
    expect(buildAppConfig(parseEnv({ ...base, MOVE_REQUESTS: "" })).features.moveRequests).toBe(false);
    for (const v of ["on", "true", "1"]) expect(buildAppConfig(parseEnv({ ...base, MOVE_REQUESTS: v })).features.moveRequests).toBe(true);
    for (const v of ["off", "false", "0"]) expect(buildAppConfig(parseEnv({ ...base, MOVE_REQUESTS: v })).features.moveRequests).toBe(false);
  });

  it("does not leak secrets in the app config", () => {
    const json = JSON.stringify(buildAppConfig(parseEnv({ ...base, OPENAI_API_KEY: "sk-secret", SESSION_SECRET: "topsecret" })));
    expect(json).not.toContain("sk-secret");
    expect(json).not.toContain("topsecret");
  });

  it("the removed demo variables are gone from the schema", () => {
    const src = readFileSync(new URL("../src/config/parse.ts", import.meta.url), "utf-8");
    for (const name of ["NOTIFY_TEST_PHONE", "NOTIFY_DRY_RUN", "DEMO_TOOLS", "TEST_PHONE_NUMBER", "TEST_EMAIL_ADDRESS", "DEMO_API_SECRET"]) expect(src).not.toContain(name);
    expect(REQUIRED_ENV).toContain("TELNYX_TOOLS_SECRET");
  });
});

describe("env parsing in production", () => {
  it("accepts a complete https configuration", () => {
    expect(parseEnv(production).APP_MODE).toBe("production");
  });

  it("rejects http URLs", () => {
    expect(() => parseEnv({ ...production, PUBLIC_BASE_URL: "http://api.example.com" })).toThrow(/PUBLIC_BASE_URL.*https/);
    expect(() => parseEnv({ ...production, WEB_BASE_URL: "http://app.example.com" })).toThrow(/WEB_BASE_URL.*https/);
    expect(() => parseEnv({ ...production, CORS_ORIGINS: "https://a.example.com, http://b.example.com" })).toThrow(/CORS_ORIGINS/);
    // le stesse URL sono ammesse in dev e staging
    expect(() => parseEnv({ ...production, APP_MODE: "staging", PUBLIC_BASE_URL: "http://api.example.com" })).not.toThrow();
  });

  it("validates URLs in every mode and normalises CORS_ORIGINS to origins", () => {
    expect(() => parseEnv({ ...base, PUBLIC_BASE_URL: "api.example.com" })).toThrow(/PUBLIC_BASE_URL/);
    expect(() => parseEnv({ ...base, WEB_BASE_URL: "ftp://app.example.com" })).toThrow(/WEB_BASE_URL/);
    expect(() => parseEnv({ ...base, CORS_ORIGINS: "https://ok.example.com, nonsense" })).toThrow(/CORS_ORIGINS \(nonsense\)/);
    const e = parseEnv({ ...base, WEB_BASE_URL: "https://app.example.com/path/", CORS_ORIGINS: "https://a.example.com/x, https://app.example.com" });
    expect(e.CORS_ORIGINS).toBe("https://a.example.com,https://app.example.com");
    expect(corsAllowList(e)).toEqual(["https://app.example.com", "https://a.example.com"]);
  });

  it("rejects a SESSION_SECRET shorter than 32 bytes", () => {
    expect(() => parseEnv({ ...production, SESSION_SECRET: "x".repeat(31) })).toThrow(/SESSION_SECRET/);
    expect(() => parseEnv({ ...base, SESSION_SECRET: "short" })).not.toThrow();
  });

  it("rejects the SPID test IdP, explicit or by omission", () => {
    expect(() => parseEnv({ ...production, SPID_IDP_ENTITY_ID: "xx_testenv2" })).toThrow(/SPID_IDP_ENTITY_ID/);
    const implicit = without(production, "SPID_IDP_ENTITY_ID");
    expect(() => parseEnv(implicit)).toThrow(/SPID_IDP_ENTITY_ID/);
    // in staging l'IdP di test e' il default
    expect(() => parseEnv({ ...implicit, APP_MODE: "staging" })).not.toThrow();
  });
});
