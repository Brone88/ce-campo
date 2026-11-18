import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "../src/metering/providers/errors";

// test/setup/providers.ts sostituisce gli invii: qui serve la telnyxPost vera.
const { telnyxPost, sendWhatsAppTemplate, templateParam, hangupCall } = await vi.importActual<typeof import("../src/metering/providers/telnyx")>("../src/metering/providers/telnyx");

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

describe("sendWhatsAppTemplate: corpo della richiesta", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("componenti body e quick_reply, parametri ripuliti", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { id: "m1" } }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await sendWhatsAppTemplate("+393331234567", {
      name: "richiesta_disponibilita",
      language: "it",
      bodyParams: ["Sporting\nClub", "", "lunedì    alle   20:30"],
      quickReplies: ["chk:1:y", "chk:1:n"],
    });
    expect(r.providerRef).toBe("m1");
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.whatsapp_message).toEqual({
      type: "template",
      template: {
        name: "richiesta_disponibilita",
        language: { policy: "deterministic", code: "it" },
        components: [
          { type: "body", parameters: ["Sporting Club", "—", "lunedì alle 20:30"].map((text) => ({ type: "text", text })) },
          { type: "button", sub_type: "quick_reply", index: 0, parameters: [{ type: "payload", payload: "chk:1:y" }] },
          { type: "button", sub_type: "quick_reply", index: 1, parameters: [{ type: "payload", payload: "chk:1:n" }] },
        ],
      },
    });
  });

  it("templateParam: vuoto o solo spazi diventa «—»", () => {
    expect(templateParam("  \t\n")).toBe("—");
  });
});

describe("hangupCall: chiamata già chiusa vs errore transitorio (Trello #68)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("422 90018 e 404 con codice Telnyx: nessun errore", async () => {
    reply(422, { errors: [{ code: "90018", title: "Call has already ended" }] });
    await expect(hangupCall("v3:x")).resolves.toBeUndefined();
    reply(404, { errors: [{ code: "10005", title: "Resource not found" }] });
    await expect(hangupCall("v3:x")).resolves.toBeUndefined();
  });

  it("5xx risale come ritentabile, così il job viene ritentato", async () => {
    reply(503, { errors: [{ code: "99", title: "Down" }] });
    const e = (await hangupCall("v3:x").catch((x) => x)) as ProviderError;
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.retryable).toBe(true);
  });
});
