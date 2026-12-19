import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { ToastProvider } from "../Toast/Toast";
import { ContactChange, normalizePhone } from "./ContactChange";

type Reply = { status?: number; body?: unknown };
type Replies = Record<string, Reply | Reply[]>;

/** fetch finto: per percorso una risposta fissa o una sequenza; ritorna le chiamate fatte. */
function stub(replies: Replies) {
  const calls: Array<{ path: string; body: unknown }> = [];
  const idx: Record<string, number> = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const r = replies[path];
      const reply = Array.isArray(r) ? r[Math.min(idx[path] ?? 0, r.length - 1)] : r;
      idx[path] = (idx[path] ?? 0) + 1;
      return new Response(JSON.stringify(reply?.body ?? { ok: true, expiresAt: "2026-12-19T10:00:00.000Z" }), { status: reply?.status ?? 200 });
    }),
  );
  return calls;
}

const fail = (status: number, error: string, extra: object = {}): Reply => ({ status, body: { error, ...extra } });

function setup(props: Partial<React.ComponentProps<typeof ContactChange>> = {}) {
  const qc = new QueryClient();
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  const all = {
    kind: "phone" as const,
    role: "player" as const,
    current: "+39 333 1112233",
    channelLinked: false,
    channelsPath: "/account/canali",
    hasPassword: true,
    ...props,
  };
  const ui = (p: typeof all) => (
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>
            <ContactChange {...p} />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>
  );
  const r = render(ui(all));
  return { ...r, invalidate, rerenderWith: (p: Partial<typeof all>) => r.rerender(ui({ ...all, ...p })) };
}

const type = async (label: RegExp | string, text: string) => userEvent.type(screen.getByLabelText(label), text);
/** Il riquadro dell'esito (il toast ha lo stesso ruolo ma non è focalizzabile). */
const outcome = async () => waitFor(() => {
  const el = screen.getAllByRole("status").find((e) => e.getAttribute("tabindex") === "-1");
  expect(el).toBeDefined();
  return el!;
});
const click = (name: RegExp | string) => userEvent.click(screen.getByRole("button", { name }));

async function passPassword() {
  await click("Cambia telefono");
  await type("Password attuale", "segreta");
  await click("Continua");
}

afterEach(() => vi.unstubAllGlobals());

describe("ContactChange: telefono con password", () => {
  test("con WhatsApp collegato avvisa, poi mostra l'esito e «Collega WhatsApp»", async () => {
    const calls = stub({});
    const { invalidate } = setup({ channelLinked: true });
    await passPassword();
    expect(await screen.findByText(/Con il nuovo numero WhatsApp viene scollegato/)).toBeInTheDocument();
    await type("Telefono", "333 9998877");
    await click("Invia il codice");
    await type("Codice", "123456");
    await click("Verifica codice");
    const status = await outcome();
    expect(status).toHaveTextContent("Numero aggiornato. WhatsApp è stato scollegato");
    expect(screen.getByRole("link", { name: "Collega WhatsApp" })).toHaveAttribute("href", "/account/canali");
    expect(calls.find((c) => c.path === "/api/auth/reauth/password")?.body).toEqual({ password: "segreta" });
    expect(calls.find((c) => c.path === "/api/auth/phone/otp/verify")?.body).toEqual({ phone: "333 9998877", code: "123456" });
    const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    expect(keys).toEqual(expect.arrayContaining(['["me"]', '["me","channels"]']));
    await waitFor(() => expect(status).toHaveFocus());
  });

  test("senza WhatsApp collegato nessun avviso e nessun link", async () => {
    stub({});
    setup();
    await passPassword();
    await type("Telefono", "333 9998877");
    expect(screen.queryByText(/WhatsApp viene scollegato/)).toBeNull();
    await click("Invia il codice");
    await type("Codice", "1234");
    await click("Verifica codice");
    expect(await outcome()).toHaveTextContent("Numero aggiornato.");
    expect(screen.queryByRole("link", { name: "Collega WhatsApp" })).toBeNull();
  });

  test("password sbagliata: errore sul campo, si resta sul passo", async () => {
    stub({ "/api/auth/reauth/password": fail(400, "invalid_password") });
    setup();
    await passPassword();
    expect(await screen.findByRole("alert")).toHaveTextContent("Password non corretta. Riprova.");
    expect(screen.getByLabelText("Password attuale")).toBeInTheDocument();
  });

  test("403 reauth_required: torna alla conferma e il nuovo numero resta", async () => {
    stub({ "/api/auth/phone/otp/request": fail(403, "reauth_required") });
    setup();
    await passPassword();
    await type("Telefono", "333 9998877");
    await click("Invia il codice");
    expect(await screen.findByLabelText("Password attuale")).toBeInTheDocument();
    await type("Password attuale", "segreta");
    await click("Continua");
    expect(await screen.findByLabelText("Telefono")).toHaveValue("333 9998877");
  });

  test("phone_in_use alla verifica: torna al numero con l'errore sul campo", async () => {
    stub({ "/api/auth/phone/otp/verify": fail(409, "phone_in_use") });
    setup();
    await passPassword();
    await type("Telefono", "333 9998877");
    await click("Invia il codice");
    await type("Codice", "123456");
    await click("Verifica codice");
    expect(await screen.findByRole("alert")).toHaveTextContent("Questo telefono è già collegato a un altro account.");
    expect(screen.getByLabelText("Telefono")).toHaveValue("333 9998877");
  });

  test("stesso numero dell'attuale: errore senza chiamare il server", async () => {
    const calls = stub({});
    setup();
    await passPassword();
    await type("Telefono", "(333) 111-2233");
    await click("Invia il codice");
    expect(await screen.findByRole("alert")).toHaveTextContent("È già il tuo numero attuale.");
    expect(calls.some((c) => c.path.includes("otp/request"))).toBe(false);
  });

  test("cooldown: il nuovo codice è disabilitato con il conto alla rovescia", async () => {
    stub({ "/api/auth/phone/otp/request": [{}, fail(429, "cooldown", { retryAfterSeconds: 42 })] });
    setup();
    await passPassword();
    await type("Telefono", "333 9998877");
    await click("Invia il codice");
    expect(screen.getByRole("button", { name: /Nuovo codice tra \d+ s/ })).toBeDisabled();
  });

  test("Annulla e Esc chiudono il flusso e riportano il fuoco su «Cambia»", async () => {
    stub({});
    setup();
    await click("Cambia telefono");
    await click("Annulla");
    await waitFor(() => expect(screen.getByRole("button", { name: "Cambia telefono" })).toHaveFocus());
    await click("Cambia telefono");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByLabelText("Password attuale")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Cambia telefono" })).toHaveFocus());
  });
});

describe("ContactChange: senza password (Google)", () => {
  test("il codice parte una volta sola al clic su «Cambia» e dà accesso al passo del recapito", async () => {
    const calls = stub({});
    setup({ kind: "email", current: "luca@example.com", hasPassword: false });
    await click("Cambia email");
    expect(await screen.findByText("Codice inviato a luca@example.com")).toBeInTheDocument();
    expect(calls.filter((c) => c.path === "/api/auth/reauth/otp/request")).toHaveLength(1);
    await type("Codice di conferma", "123456");
    await click("Continua");
    expect(await screen.findByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByText(/chiudiamo le sessioni aperte/)).toBeInTheDocument();
  });

  test("cooldown sul codice di conferma: si mostra il passo senza errori", async () => {
    stub({ "/api/auth/reauth/otp/request": fail(429, "cooldown", { retryAfterSeconds: 30 }) });
    setup({ kind: "email", current: "luca@example.com", hasPassword: false });
    await click("Cambia email");
    expect(await screen.findByLabelText("Codice di conferma")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("email: la conferma finisce con esito e canale Email scollegato", async () => {
    const calls = stub({});
    setup({ kind: "email", current: "luca@example.com", hasPassword: false, channelLinked: true, channelsPath: "/account/canali" });
    await click("Cambia email");
    await type("Codice di conferma", "123456");
    await click("Continua");
    await type("Email", "Nuova@Example.com");
    await click("Invia il codice");
    await type("Codice", "654321");
    await click("Verifica codice");
    expect(await outcome()).toHaveTextContent("Email aggiornata.");
    expect(await outcome()).toHaveTextContent("Il canale Email è stato scollegato");
    expect(screen.getByRole("link", { name: "Collega Email" })).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/api/auth/email/otp/verify")?.body).toEqual({ email: "nuova@example.com", code: "654321" });
  });
});

describe("ContactChange: gestore", () => {
  test("usa gli endpoint del gestore per il telefono e avvisa delle strutture", async () => {
    const calls = stub({});
    const { invalidate } = setup({ role: "gestore", channelsPath: "/gestore/account/canali" });
    await passPassword();
    expect(await screen.findByText(/chiamerà questo numero/)).toBeInTheDocument();
    await type("Telefono", "333 9998877");
    await click("Invia il codice");
    await type("Codice", "123456");
    await click("Verifica codice");
    expect(await outcome()).toHaveTextContent("Le chiamate per le tue strutture");
    expect(calls.some((c) => c.path === "/api/gestore/phone/otp/request")).toBe(true);
    expect(calls.some((c) => c.path === "/api/gestore/phone/otp/verify")).toBe(true);
    expect(calls.some((c) => c.path === "/api/auth/phone/otp/request")).toBe(false);
    const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    expect(keys).toContain('["gestore","channels"]');
  });
});

describe("ContactChange: esito che sopravvive al ricaricamento", () => {
  test("il messaggio resta anche se le proprietà cambiano", async () => {
    stub({});
    const { rerenderWith } = setup();
    await passPassword();
    await type("Telefono", "333 9998877");
    await click("Invia il codice");
    await type("Codice", "1234");
    await click("Verifica codice");
    await outcome();
    act(() => rerenderWith({ current: "+39 333 9998877", channelLinked: false }));
    expect(await outcome()).toHaveTextContent("Numero aggiornato.");
  });
});

test("normalizePhone: toglie separatori e assume +39", () => {
  expect(normalizePhone("(333) 111-22.33")).toBe("+393331112233");
  expect(normalizePhone("+39 333 1112233")).toBe("+393331112233");
  expect(normalizePhone("0039 333 1112233")).toBe("+393331112233");
});
