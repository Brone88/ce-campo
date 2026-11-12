import { describe, expect, it } from "vitest";
import { pickChannel, type ResolveInput } from "../src/domain/channels";
import { baseVoiceVariables, openingLine, renderNotification } from "../src/channels/templates";
import { generateWhatsAppCode, normalizeWhatsAppCode } from "../src/channels/linking/whatsapp-link";

const brand = { agentName: "Gaia", serviceName: "Campo Test", companyName: "X", tagline: "t", poweredBy: "" };
const CHECK = "11111111-1111-4111-8111-111111111111";

describe("templates", () => {
  it("renders the check request with the brand and yes/no buttons carrying the id", () => {
    const r = renderNotification("check.request", { checkId: CHECK, structureName: "S", fieldName: "Campo 1", startAt: "2026-11-06T19:30:00Z" }, brand);
    expect(r.text).toContain("Gaia");
    expect(r.buttons.map((b) => b.title)).toEqual(["Sì, libero", "No, occupato"]);
    expect(r.buttons[0]!.id).toBe(`chk:${CHECK}:y`);
    expect(Buffer.byteLength(r.buttons[0]!.id)).toBeLessThanOrEqual(64);
    expect(r.text).not.toMatch(/Orietta/);
  });
  it("renders the booking notice with code, field, slot, player and a single action", () => {
    const r = renderNotification(
      "booking.notice",
      {
        bookingId: CHECK,
        code: "CC-1042",
        structureName: "Sporting",
        fieldName: "Campo 2",
        startAt: "2026-11-06T19:30:00Z",
        endAt: "2026-11-06T21:00:00Z",
        player: { firstName: "Luca", lastName: "Rossi", phone: "+393331234567" },
      },
      brand,
    );
    expect(r.title).toBe("Prenotazione effettuata");
    expect(r.text).toContain("#CC-1042");
    expect(r.text).toContain("Campo 2");
    expect(r.text).toContain("20:30");
    expect(r.text).toContain("Luca Rossi");
    expect(r.text).toContain("+393331234567");
    expect(r.text).toContain("Campo Test");
    expect(r.buttons).toEqual([{ id: `cfl:${CHECK}`, title: "Segnala variazione" }]);
  });
  it("voice variables come from the brand", () => {
    const v = baseVoiceVariables("inbound", brand);
    expect(v.agent_name).toBe("Gaia");
    expect(v.service_name).toBe("Campo Test");
    expect(openingLine(brand)).toContain("Gaia");
    expect(openingLine(brand)).toContain("Campo Test");
  });
});

const user = { email: "a@b.it", emailVerifiedAt: new Date(), phoneE164: "+393331234567", phoneVerifiedAt: new Date() };
const link = (provider: "telegram" | "whatsapp" | "email", isPrimary = false) => ({
  provider,
  status: "active" as const,
  isPrimary,
  chatId: `${provider}-chat`,
  externalUserId: `${provider}-ext`,
});
const base = (o: Partial<ResolveInput>): ResolveInput => ({ role: "gestore", user, links: [], structure: null, ...o });

describe("channel resolution (D2 bis)", () => {
  it("gestore with no verified channel falls back to the verified phone", () => {
    expect(pickChannel(base({}))).toEqual({ channel: "phone", address: "+393331234567" });
  });
  it("gestore uses the structure contact phone when the user has none", () => {
    const r = pickChannel(base({ user: { ...user, phoneVerifiedAt: null }, structure: { preferredChannel: null, contactPhoneE164: "+39061234567" } }));
    expect(r).toEqual({ channel: "phone", address: "+39061234567" });
  });
  it("primary active link wins over the phone", () => {
    expect(pickChannel(base({ links: [link("telegram", true), link("whatsapp")] }))).toEqual({ channel: "telegram", address: "telegram-chat" });
  });
  it("is_primary is the single source: the structure column is only a fallback when no link is primary", () => {
    const s = { preferredChannel: "whatsapp" as const, contactPhoneE164: null };
    expect(pickChannel(base({ links: [link("telegram", true), link("whatsapp")], structure: s }))).toEqual({ channel: "telegram", address: "telegram-chat" });
    expect(pickChannel(base({ links: [link("telegram"), link("whatsapp")], structure: s }))).toEqual({ channel: "whatsapp", address: "whatsapp-chat" });
    expect(pickChannel(base({ links: [link("telegram")], structure: s })).channel).toBe("phone");
  });
  it("email channel needs a verified email", () => {
    expect(pickChannel(base({ links: [link("email", true)] }))).toEqual({ channel: "email", address: "a@b.it" });
    expect(pickChannel(base({ user: { ...user, emailVerifiedAt: null }, links: [link("email", true)] })).channel).toBe("phone");
  });
  it("players never resolve to the phone", () => {
    expect(pickChannel(base({ role: "player" }))).toEqual({ channel: "pwa", address: null });
    expect(pickChannel(base({ role: "player", links: [link("whatsapp", true)] })).channel).toBe("whatsapp");
  });
});

describe("whatsapp code", () => {
  it("has DM-WA- prefix, 16 base32 chars and normalizes with spaces or dashes", () => {
    const code = generateWhatsAppCode();
    expect(code).toMatch(/^DM-WA-([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
    const canon = normalizeWhatsAppCode(code.toLowerCase().replace(/-/g, " "));
    expect(canon).toMatch(/^DMWA[A-Z2-7]{16}$/);
    expect(normalizeWhatsAppCode("ciao")).toBeNull();
    expect(normalizeWhatsAppCode("DM-WA-0000-0000-0000-0000")).toBeNull();
  });
});

describe("email layout", () => {
  it("puts the absolute app logo above the body", async () => {
    const { wrapEmail } = await import("../src/channels/email-layout");
    const html = wrapEmail("<p>ciao</p>", { serviceName: 'C"è', logoUrl: "https://app.example/icons/email-logo.png" });
    expect(html).toMatch(/<img src="https:\/\/app\.example\/icons\/email-logo\.png" width="64" height="64" alt="C&quot;è"/);
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("<p>ciao</p>"));
  });
});
