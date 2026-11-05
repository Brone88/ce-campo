import { beforeEach, describe, expect, it, vi } from "vitest";

const recorded: Record<string, unknown>[] = [];
vi.mock("../src/metering/index", async (orig) => ({
  ...(await orig<typeof import("../src/metering/index")>()),
  recordUsage: vi.fn(async (u: Record<string, unknown>) => {
    recorded.push(u);
  }),
}));

const { createResponse, setOpenAIClient, transcribeAudio } = await import("../src/metering/providers/openai");

describe("metered OpenAI client", () => {
  beforeEach(() => {
    recorded.length = 0;
  });

  it("records input/cached/output/reasoning from response.usage with providerRef = response id", async () => {
    setOpenAIClient({
      responses: {
        create: async () => ({
          id: "resp_123",
          output_text: "ciao",
          usage: { input_tokens: 1000, output_tokens: 300, input_tokens_details: { cached_tokens: 400 }, output_tokens_details: { reasoning_tokens: 100 } },
        }),
      },
    } as never);
    const r = await createResponse({ model: "m1", input: "x" });
    expect(r.output_text).toBe("ciao");
    const by = Object.fromEntries(recorded.map((u) => [u.metric, u]));
    expect(by.input_tokens).toMatchObject({ provider: "openai", quantity: 600, unit: "token", model: "m1", providerRef: "resp_123" });
    expect(by.cached_input_tokens).toMatchObject({ quantity: 400, providerRef: "resp_123" });
    expect(by.output_tokens).toMatchObject({ quantity: 200 });
    expect(by.reasoning_tokens).toMatchObject({ quantity: 100 });
  });

  it("marks usage missing when the response has none (never zero)", async () => {
    setOpenAIClient({ responses: { create: async () => ({ id: "resp_x" }) } } as never);
    await createResponse({ model: "m1", input: "x" });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ missing: true, providerRef: "resp_x" });
  });

  it("records transcription duration in seconds", async () => {
    setOpenAIClient({ audio: { transcriptions: { create: async () => ({ text: "ok", usage: { type: "duration", seconds: 12 } }) } } } as never);
    const out = await transcribeAudio(new File(["x"], "a.webm"), "tm");
    expect(out.text).toBe("ok");
    expect(recorded[0]).toMatchObject({ metric: "audio_seconds", quantity: 12, unit: "second", model: "tm" });
  });
});
