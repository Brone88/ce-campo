import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Confronto a tempo costante; false se le lunghezze differiscono (timingSafeEqual lancerebbe). */
export function safeEqual(a: string | Buffer | undefined | null, b: string | Buffer | undefined | null): boolean {
  if (a == null || b == null) return false;
  const x = Buffer.isBuffer(a) ? a : Buffer.from(a, "utf8");
  const y = Buffer.isBuffer(b) ? b : Buffer.from(b, "utf8");
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

/** `Authorization: Bearer <secret>` contro un segreto atteso (tool Telnyx, TELNYX_TOOLS_SECRET). */
export function bearerMatches(authorization: string | undefined, secret: string | undefined): boolean {
  if (!secret || !authorization || !authorization.startsWith("Bearer ")) return false;
  return safeEqual(authorization.slice(7), secret);
}

export const sha256Hex = (v: string) => createHash("sha256").update(v).digest("hex");

export const hmacHex = (secret: string, v: string) => createHmac("sha256", secret).update(v).digest("hex");
