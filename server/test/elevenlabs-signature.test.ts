import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ELEVENLABS_SIGNATURE_WINDOW_SECONDS, verifyElevenLabsSignature } from "../src/channels/elevenlabs-signature";
import { sipHeader } from "../src/routes/webhooks/elevenlabs";
import { sipTransportOf } from "../src/metering/providers/telnyx";

const SECRET = "wsec_test";
const NOW = 1_800_000_000;
const body = Buffer.from(JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "c1" } }));
const v0 = (t: number, b: Buffer = body, secret = SECRET) => createHmac("sha256", secret).update(`${t}.${b.toString("utf8")}`).digest("hex");
const header = (t: number, b: Buffer = body) => `t=${t},v0=${v0(t, b)}`;
const check = (over: Partial<Parameters<typeof verifyElevenLabsSignature>[0]> = {}) =>
  verifyElevenLabsSignature({ rawBody: body, header: header(NOW), secret: SECRET, nowSeconds: NOW, ...over });

describe("verifyElevenLabsSignature", () => {
  it("accepts a valid signature", () => {
    expect(check()).toBe(true);
  });
  it("rejects a tampered body", () => {
    expect(check({ rawBody: Buffer.from(JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "c2" } })) })).toBe(false);
  });
  it("accepts inside the 30 minute window and rejects a stale timestamp", () => {
    const inside = NOW - ELEVENLABS_SIGNATURE_WINDOW_SECONDS + 1;
    expect(check({ header: header(inside) })).toBe(true);
    const stale = NOW - ELEVENLABS_SIGNATURE_WINDOW_SECONDS - 1;
    expect(check({ header: header(stale) })).toBe(false);
  });
  it("rejects a tampered timestamp, another secret and a missing secret", () => {
    expect(check({ header: `t=${NOW + 1},v0=${v0(NOW)}` })).toBe(false);
    expect(check({ secret: "other" })).toBe(false);
    expect(check({ secret: undefined })).toBe(false);
  });
  it("rejects malformed headers", () => {
    for (const bad of [undefined, "", "garbage", `t=${NOW}`, `v0=${v0(NOW)}`, `t=abc,v0=${v0(NOW)}`, `t=${NOW},v0=`, `t=${NOW},v1=${v0(NOW)}`]) {
      expect(check({ header: bad })).toBe(false);
    }
  });
  it("accepts any matching v0 among several", () => {
    expect(check({ header: `t=${NOW},v0=deadbeef,v0=${v0(NOW)}` })).toBe(true);
  });
});

describe("sipTransportOf", () => {
  it("follows ;transport= of the URI, TCP by default", () => {
    expect(sipTransportOf("sip:+39@sip.rtc.elevenlabs.io:5061;transport=tls")).toBe("TLS");
    expect(sipTransportOf("sip:+39@sip.rtc.elevenlabs.io:5060;transport=tcp")).toBe("TCP");
    expect(sipTransportOf("sip:+39@host;transport=UDP")).toBe("UDP");
    expect(sipTransportOf("sip:+39@host")).toBe("TCP");
    expect(sipTransportOf(undefined)).toBe("TCP");
  });
});

describe("sipHeader", () => {
  it("reads a name -> value map, case-insensitive", () => {
    expect(sipHeader({ "x-call-token": "abc" }, "X-Call-Token")).toBe("abc");
    expect(sipHeader({ "X-CALL-TOKEN": ["abc"] }, "X-Call-Token")).toBe("abc");
  });
  it("reads an array of { name, value } and of strings", () => {
    expect(sipHeader([{ name: "X-Other", value: "1" }, { name: "x-call-token", value: "abc" }], "X-Call-Token")).toBe("abc");
    expect(sipHeader(["X-Call-Token: abc"], "X-Call-Token")).toBe("abc");
  });
  it("returns undefined when absent or malformed", () => {
    expect(sipHeader(undefined, "X-Call-Token")).toBeUndefined();
    expect(sipHeader({ "X-Other": "1" }, "X-Call-Token")).toBeUndefined();
    expect(sipHeader("X-Call-Token: abc", "X-Call-Token")).toBeUndefined();
  });
});
