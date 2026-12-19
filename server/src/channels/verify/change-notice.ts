/** Avviso di cambio recapito: best-effort, non fa mai fallire il cambio. Mostra il nuovo recapito solo mascherato. */
import type { ActorRole } from "@cecampo/shared";
import { eq } from "drizzle-orm";
import { brand, env } from "../../config/env";
import { db, schema } from "../../db/client";
import { sendEmail } from "../../metering/providers/resend";
import { inShortOperation } from "../ops";

export const EMAIL_CHANGED_SUBJECT = `${brand.serviceName} - Email dell’account cambiata`;
export const PHONE_CHANGED_SUBJECT = `${brand.serviceName} - Numero di telefono cambiato`;

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `m•••@dominio.it` */
const maskEmail = (e: string) => {
  const at = e.lastIndexOf("@");
  return `${e.slice(0, 1)}•••@${e.slice(at + 1)}`;
};

export function emailChangedBody(newEmail: string, unlinked: boolean): string {
  return (
    "<h2>Email dell’account cambiata</h2>" +
    `<p>L’email del tuo account è stata cambiata. Il nuovo indirizzo è ${esc(maskEmail(newEmail))}. Da ora questo indirizzo non riceve più le nostre comunicazioni.</p>` +
    (unlinked ? "<p>Il canale Email è stato scollegato.</p>" : "") +
    "<p>Le sessioni aperte sugli altri dispositivi sono state chiuse.</p>"
  );
}

export function phoneChangedBody(newPhone: string, unlinked: boolean, role: string): string {
  const recover = `${env.WEB_BASE_URL.replace(/\/$/, "")}/recupera`;
  return (
    "<h2>Numero di telefono cambiato</h2>" +
    `<p>Il numero di telefono del tuo account è stato cambiato. Il nuovo numero termina con ${esc(newPhone.slice(-3))}.</p>` +
    (unlinked ? "<p>WhatsApp è stato scollegato: puoi ricollegarlo dall’app.</p>" : "") +
    (role === "gestore" ? "<p>Le chiamate per le tue strutture arrivano ora al nuovo numero.</p>" : "") +
    `<p>Non sei stato tu? Scegli subito una nuova password: <a href="${esc(recover)}">${esc(recover)}</a></p>`
  );
}

/** Email cambiata: avviso al vecchio indirizzo. Telefono cambiato: all'email attuale, se verificata. */
export async function notifyContactChange(a: {
  userId: string;
  kind: "phone" | "email";
  previousEmail: string | null;
  newValue: string;
  unlinked: boolean;
  role: ActorRole;
}): Promise<void> {
  try {
    let to: string | null = null;
    if (a.kind === "email") to = a.previousEmail;
    else {
      const [u] = await db.select({ email: schema.users.email, at: schema.users.emailVerifiedAt }).from(schema.users).where(eq(schema.users.id, a.userId));
      to = u?.at ? u.email : null;
    }
    if (!to) return;
    const subject = a.kind === "email" ? EMAIL_CHANGED_SUBJECT : PHONE_CHANGED_SUBJECT;
    const html = a.kind === "email" ? emailChangedBody(a.newValue, a.unlinked) : phoneChangedBody(a.newValue, a.unlinked, a.role);
    await inShortOperation({ type: "verification", userId: a.userId, actorRole: a.role, channel: "email" }, async () => {
      await sendEmail({ to: to!, subject, html });
    });
  } catch (e) {
    console.error("[change-notice] avviso non inviato:", (e as Error).message);
  }
}
