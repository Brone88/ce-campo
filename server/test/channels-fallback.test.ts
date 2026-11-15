import { describe, expect, it } from "vitest";
import { fallbackChannels, type ResolveInput } from "../src/domain/channels";

const link = (provider: "telegram" | "whatsapp" | "email", extra: Partial<ResolveInput["links"][number]> = {}): ResolveInput["links"][number] => ({
  provider,
  status: "active",
  isPrimary: false,
  chatId: `${provider}-chat`,
  externalUserId: null,
  ...extra,
});

const input = (links: ResolveInput["links"], user: Partial<ResolveInput["user"]> = {}): ResolveInput => ({
  role: "gestore",
  user: { email: "g@test.invalid", emailVerifiedAt: new Date(), phoneE164: "+393331234567", phoneVerifiedAt: new Date(), ...user },
  links,
  structure: { preferredChannel: null, contactPhoneE164: "+390612345678" },
});

describe("fallbackChannels", () => {
  it("restituisce WhatsApp -> Telegram -> Email nell'ordine fisso, a prescindere dal primario", () => {
    const r = fallbackChannels(input([link("email"), link("telegram", { isPrimary: true }), link("whatsapp")]), []);
    expect(r.map((c) => c.channel)).toEqual(["whatsapp", "telegram", "email"]);
    expect(r[2]).toEqual({ channel: "email", address: "g@test.invalid" });
  });

  it("esclude i canali indicati", () => {
    const r = fallbackChannels(input([link("whatsapp"), link("telegram"), link("email")]), ["whatsapp"]);
    expect(r.map((c) => c.channel)).toEqual(["telegram", "email"]);
  });

  it("l'email richiede emailVerifiedAt", () => {
    expect(fallbackChannels(input([link("email")], { emailVerifiedAt: null }), [])).toEqual([]);
  });

  it("salta i link revocati e usa externalUserId se manca chatId", () => {
    const r = fallbackChannels(
      input([link("whatsapp", { status: "revoked" }), link("telegram", { chatId: null, externalUserId: "ext-1" })]),
      [],
    );
    expect(r).toEqual([{ channel: "telegram", address: "ext-1" }]);
  });

  it("non restituisce mai telefono ne' pwa", () => {
    expect(fallbackChannels(input([]), [])).toEqual([]);
    const all = fallbackChannels(input([link("whatsapp"), link("telegram"), link("email")]), []);
    expect(all.some((c) => c.channel === "phone" || c.channel === "pwa")).toBe(false);
  });
});
