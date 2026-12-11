import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./test/setup/urls";

const url = testDatabaseUrl();

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20000,
    hookTimeout: 30000,
    globalSetup: ["./test/setup/global.ts"],
    setupFiles: ["./test/setup/providers.ts"],
    // Le variabili gia' presenti vincono su server/.env (dotenv non sovrascrive): nessun test tocca il db di sviluppo
    // ne' un provider reale. I valori sono segnaposto: i client dei provider sono sostituiti da test/fakes/providers.ts.
    env: {
      DATABASE_URL: url,
      TEST_DATABASE_URL: url,
      APP_MODE: "dev",
      SESSION_SECRET: "test-session-secret",
      WEB_BASE_URL: "http://localhost:5173",
      PUBLIC_BASE_URL: "http://localhost:3000",
      CORS_ORIGINS: "",
      ADMIN_EMAIL: "admin@test.local",
      ADMIN_PASSWORD: "admin-test-password",
      ADMIN_TOTP_SECRET: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
      OPENAI_API_KEY: "sk-test",
      RESEND_API_KEY: "re_test",
      RESEND_FROM_EMAIL: "noreply@test.invalid",
      TELNYX_API_KEY: "KEY_test",
      TELNYX_PUBLIC_KEY: "test-public-key",
      TELNYX_VERIFY_PROFILE_ID: "verify-profile-test",
      TELNYX_WHATSAPP_MESSAGING_PROFILE_ID: "messaging-profile-test",
      TELNYX_CALLER_NUMBER: "+390000000000",
      TELNYX_VOICE_APP_ID: "voice-app-test",
      TELNYX_ASSISTANT_ID: "assistant-test",
      TELNYX_INBOUND_NUMBER: "+390000000001",
      TELNYX_TOOLS_SECRET: "tools-secret-test",
      VAPID_PUBLIC_KEY: "vapid-public-test",
      VAPID_PRIVATE_KEY: "vapid-private-test",
      VAPID_SUBJECT: "mailto:test@test.invalid",
      SPID_INTERNAL_SECRET: "spid-internal-test",
      SPID_IDENTITY_SECRET: "spid-identity-test",
      // Facoltativi: spenti nei test (la UI nasconde i canali senza configurazione)
      TELNYX_WHATSAPP_NUMBER: "",
      TELNYX_WA_TEMPLATE_CHECK: "",
      TELNYX_WA_TEMPLATE_NOTICE: "",
      TELNYX_WA_TEMPLATE_BOOKED: "",
      TELNYX_WA_TEMPLATE_OPTION: "",
      TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE: "",
      TELNYX_WA_TEMPLATE_CONFLICT: "",
      TELNYX_WA_TEMPLATE_EXHAUSTED: "",
      TELNYX_WA_TEMPLATE_LANG: "",
      TELNYX_INBOUND_WHITELIST: "",
      TELNYX_OUTBOUND_VOICE_PROFILE_ID: "",
      SPID_IDP_ENTITY_ID: "",
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_WEBHOOK_SECRET: "",
      TELEGRAM_BOT_USERNAME: "",
      GOOGLE_OAUTH_CLIENT_ID: "",
      GOOGLE_OAUTH_CLIENT_SECRET: "",
    },
  },
});
