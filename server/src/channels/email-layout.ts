/**
 * Cornice comune delle email (applicata da sendEmail a ogni invio): logo dell'app in testa, poi il contenuto.
 * Il logo è un URL assoluto sull'origine web (i client email non risolvono percorsi relativi).
 */
import { brand, env } from "../config/env";

export function wrapEmail(bodyHtml: string, opts: { serviceName: string; logoUrl: string }): string {
  const alt = opts.serviceName.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return (
    `<div style="font-family:Arial,Helvetica,sans-serif;color:#15352b">` +
    `<img src="${opts.logoUrl}" width="64" height="64" alt="${alt}" style="display:block;border:0">` +
    bodyHtml +
    `</div>`
  );
}

export const emailLayout = (bodyHtml: string): string =>
  wrapEmail(bodyHtml, { serviceName: brand.serviceName, logoUrl: new URL("/icons/email-logo.png", env.WEB_BASE_URL).toString() });
