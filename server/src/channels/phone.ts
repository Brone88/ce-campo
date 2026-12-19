/** Normalizza un numero in E.164 (`+<8..15 cifre>`); null se non valido. */
export function normalizePhone(value: unknown, defaultCountry = "39"): string | null {
  if (typeof value !== "string") return null;
  let s = value.trim().replace(/[\s().-]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (!s.startsWith("+")) {
    if (/^3\d{8,9}$/.test(s)) s = `+${defaultCountry}${s}`; // cellulare italiano senza prefisso
    else s = `+${s}`; // numeri nel formato dei provider: cifre senza "+"
  }
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/** Prefissi a cui si inviano OTP via SMS (a pagamento). Vale solo per l'invio del codice, non per i numeri in ingresso. */
export const OTP_ALLOWED_PREFIXES: readonly string[] = ["+39"];
export const isOtpDestinationAllowed = (e164: string) => OTP_ALLOWED_PREFIXES.some((p) => e164.startsWith(p));
