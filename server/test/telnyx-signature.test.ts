import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyTelnyxSignature } from "../src/channels/telnyx-signature";
import { bearerMatches, safeEqual } from "../src/channels/secrets";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const rawPub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
const publicKeyBase64 = rawPub.toString("base64");

const NOW = 1_800_000_000;
const body = Buffer.from(JSON.stringify({ data: { event_type: "x" } }));
const signed = (ts: number, b: Buffer = body) => sign(null, Buffer.concat([Buffer.from(`${ts}|`), b]), privateKey).toString("base64");

describe("verifyTelnyxSignature", () => {
  it("accepts a valid signature", () => {
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: String(NOW), signature: signed(NOW), publicKeyBase64, nowSeconds: NOW })).toBe(true);
  });
  it("accepts within the 300s window and rejects outside", () => {
    const ts = NOW - 299;
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: String(ts), signature: signed(ts), publicKeyBase64, nowSeconds: NOW })).toBe(true);
    const old = NOW - 301;
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: String(old), signature: signed(old), publicKeyBase64, nowSeconds: NOW })).toBe(false);
  });
  it("rejects a tampered body", () => {
    const tampered = Buffer.from(JSON.stringify({ data: { event_type: "y" } }));
    expect(verifyTelnyxSignature({ rawBody: tampered, timestamp: String(NOW), signature: signed(NOW), publicKeyBase64, nowSeconds: NOW })).toBe(false);
  });
  it("rejects a tampered timestamp, bad lengths, missing key and other keys", () => {
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: String(NOW + 1), signature: signed(NOW), publicKeyBase64, nowSeconds: NOW })).toBe(false);
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: String(NOW), signature: "AAAA", publicKeyBase64, nowSeconds: NOW })).toBe(false);
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: "abc", signature: signed(NOW), publicKeyBase64, nowSeconds: NOW })).toBe(false);
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: String(NOW), signature: signed(NOW), publicKeyBase64: undefined, nowSeconds: NOW })).toBe(false);
    const other = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
    expect(verifyTelnyxSignature({ rawBody: body, timestamp: String(NOW), signature: signed(NOW), publicKeyBase64: other, nowSeconds: NOW })).toBe(false);
  });
});

describe("secrets", () => {
  it("safeEqual handles length mismatch", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual(undefined, "abc")).toBe(false);
  });
  it("bearerMatches", () => {
    expect(bearerMatches("Bearer s3", "s3")).toBe(true);
    expect(bearerMatches("Bearer nope", "s3")).toBe(false);
    expect(bearerMatches(undefined, "s3")).toBe(false);
    expect(bearerMatches("Bearer s3", undefined)).toBe(false);
  });
});
