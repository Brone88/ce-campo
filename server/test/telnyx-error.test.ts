import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "../src/metering/providers/errors";

// test/setup/providers.ts sostituisce gli invii: qui serve la telnyxPost vera.
const { telnyxPost } = await vi.importActual<typeof import("../src/metering/providers/telnyx")>("../src/metering/providers/telnyx");

const reply = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })));

describe("telnyxPost: motivo completo dell'errore", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("include code, title, detail e meta, e un 400 non e' ritentabile", async () => {
    reply(400, { errors: [{ code: "10015", title: "Bad Request", detail: "Message failed to send: window closed", meta: { metakey: "x".repeat(400) } }] });
    const e = (await telnyxPost("/messages/whatsapp", {}).catch((x) => x)) as ProviderError;
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.message).toContain("400");
    expect(e.message).toContain("10015");
    expect(e.message).toContain("Bad Request");
    expect(e.message).toContain("Message failed to send: window closed");
    expect(e.message.indexOf("window closed")).toBeLessThan(e.message.indexOf("metakey"));
    expect(e.message.length).toBeLessThan(400);
    expect(e.retryable).toBe(false);
    expect(e.code).toBe("10015");
  });

  it("429 e 5xx restano ritentabili", async () => {
    reply(503, { errors: [{ code: "99", title: "Down" }] });
    const e = (await telnyxPost("/x", {}).catch((x) => x)) as ProviderError;
    expect(e.retryable).toBe(true);
    expect(e.message).toBe("Telnyx /x 503: 99 - Down");
  });
});
