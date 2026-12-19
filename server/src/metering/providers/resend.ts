import { Resend } from "resend";
import { env } from "../../config/env";
import { recordUsage } from "../index";
import { ProviderError } from "./errors";
import { emailLayout } from "../../channels/email-layout";

/** L'SDK non ha un timeout: senza questo un invio appeso fermerebbe il dispatcher (Trello #155). */
export const RESEND_TIMEOUT_MS = 15_000;

let client: Resend | null = null;
export function setResendClient(c: Resend | null) {
  client = c;
}

export interface EmailInput {
  to: string;
  subject: string;
  html: string;
}

export async function sendEmail(input: EmailInput): Promise<{ providerRef: string }> {
  client ??= new Resend(env.RESEND_API_KEY);
  let result;
  let timer: NodeJS.Timeout | undefined;
  try {
    result = await Promise.race([
      client.emails.send({ from: env.RESEND_FROM_EMAIL, to: input.to, subject: input.subject, html: emailLayout(input.html) }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), RESEND_TIMEOUT_MS);
      }),
    ]);
  } catch (e) {
    throw new ProviderError(`Resend: ${(e as Error).message}`, "resend", true);
  } finally {
    clearTimeout(timer);
  }
  if (result.error || !result.data) {
    const status = (result.error as { statusCode?: number } | null)?.statusCode ?? 0;
    throw new ProviderError(`Resend: ${result.error?.message ?? "no data"}`, "resend", status === 429 || status >= 500);
  }
  await recordUsage({ provider: "resend", metric: "email_sent", quantity: 1, unit: "email", providerRef: result.data.id });
  return { providerRef: result.data.id };
}
