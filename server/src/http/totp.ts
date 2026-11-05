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

/** Accetta il passo corrente e quelli adiacenti (±`window`) per la deriva dell'orologio. Confronto a tempo costante. */
export function verifyTotp(secretBase32: string, code: string, atMs = Date.now(), window = 1, digits = 6, stepSeconds = 30): boolean {
  if (!new RegExp(`^\\d{${digits}}$`).test(code)) return false;
  const key = base32Decode(secretBase32);
  const counter = Math.floor(atMs / 1000 / stepSeconds);
  let ok = false;
  for (let w = -window; w <= window; w++) {
    const expected = Buffer.from(hotp(key, counter + w, digits));
    if (timingSafeEqual(expected, Buffer.from(code))) ok = true;
  }
  return ok;
}
