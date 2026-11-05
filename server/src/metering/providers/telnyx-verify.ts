/** Telnyx Verify (OTP telefonico): una `verification` per invio (docs/07 §3). */
import { env } from "../../config/env";
import { recordUsage } from "../index";
import { ProviderError } from "./errors";

const BASE = "https://api.telnyx.com/v2";

async function post(path: string, body: unknown): Promise<{ data?: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.TELNYX_API_KEY}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new ProviderError(`Telnyx Verify network error: ${(e as Error).message}`, "telnyx_verify", true);
  }
  const json = (await res.json().catch(() => ({}))) as { data?: Record<string, unknown>; errors?: { code?: string; title?: string }[] };
  if (!res.ok) {
    const err = json.errors?.[0];
    throw new ProviderError(
      `Telnyx Verify ${res.status}: ${err?.code ?? "unknown"} ${err?.title ?? ""}`.trim(),
      "telnyx_verify",
      res.status === 429 || res.status >= 500,
      String(err?.code ?? res.status),
    );
  }
  return json;
}

export async function sendVerification(phoneE164: string): Promise<{ providerRef: string }> {
  const json = await post("/verifications/sms", {
    phone_number: phoneE164,
    verify_profile_id: env.TELNYX_VERIFY_PROFILE_ID.trim(),
  });
  const ref = String(json.data?.id ?? `verify_${Date.now()}`);
  await recordUsage({ provider: "telnyx_verify", metric: "verification", quantity: 1, unit: "verification", providerRef: ref });
  return { providerRef: ref };
}

/** true = codice accettato. */
export async function checkVerification(phoneE164: string, code: string): Promise<boolean> {
  const json = await post(`/verifications/by_phone_number/${encodeURIComponent(phoneE164)}/actions/verify`, {
    code,
    verify_profile_id: env.TELNYX_VERIFY_PROFILE_ID.trim(),
  });
  return json.data?.response_code === "accepted";
}
