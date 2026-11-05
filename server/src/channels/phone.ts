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
