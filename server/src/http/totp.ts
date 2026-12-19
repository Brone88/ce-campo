/** TOTP RFC 6238 (HMAC-SHA1, 30 s, 6 cifre) con soli moduli di node:crypto. */
import { createHmac, timingSafeEqual } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("invalid base32 secret");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** HOTP (RFC 4226) con troncamento dinamico. */
export function hotp(key: Buffer, counter: number, digits = 6): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(buf).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin =
    ((mac[offset]! & 0x7f) << 24) | ((mac[offset + 1]! & 0xff) << 16) | ((mac[offset + 2]! & 0xff) << 8) | (mac[offset + 3]! & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export function totp(secretBase32: string, atMs = Date.now(), digits = 6, stepSeconds = 30): string {
  return hotp(base32Decode(secretBase32), Math.floor(atMs / 1000 / stepSeconds), digits);
}

/**
 * Passo a cui corrisponde il codice, fra il corrente e gli adiacenti (±`window`) per la deriva dell'orologio; null se
 * nessuno. Confronto a tempo costante. Chi accetta il codice deve rifiutare i passi gia' usati (RFC 6238 §5.2).
 */
export function matchTotpStep(secretBase32: string, code: string, atMs = Date.now(), window = 1, digits = 6, stepSeconds = 30): number | null {
  if (!new RegExp(`^\\d{${digits}}$`).test(code)) return null;
  const key = base32Decode(secretBase32);
  const counter = Math.floor(atMs / 1000 / stepSeconds);
  let step: number | null = null;
  for (let w = -window; w <= window; w++) {
    const expected = Buffer.from(hotp(key, counter + w, digits));
    if (timingSafeEqual(expected, Buffer.from(code))) step = counter + w;
  }
  return step;
}

export const verifyTotp = (...args: Parameters<typeof matchTotpStep>): boolean => matchTotpStep(...args) !== null;
