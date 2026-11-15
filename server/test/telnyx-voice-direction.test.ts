import { describe, expect, it } from "vitest";
import { encodeClientState } from "../src/metering/providers/telnyx";
import { outboxIdOfCall } from "../src/routes/webhooks/telnyx-voice";

describe("outbound call detection", () => {
  // Telnyx omits `direction` on call.answered / call.hangup: the client_state is the only signal.
  it("reads the outbox id from the client_state echoed on call.answered", () => {
    const client_state = encodeClientState({ outboxId: "85cb488f-954c-470e-8f8e-b9c56b6dd050", kind: "check.fallback_call" });
    expect(outboxIdOfCall({ client_state })).toBe("85cb488f-954c-470e-8f8e-b9c56b6dd050");
  });
  it("treats calls without our client_state as inbound", () => {
    expect(outboxIdOfCall({})).toBeUndefined();
    expect(outboxIdOfCall({ client_state: "not-base64-json" })).toBeUndefined();
  });
});
