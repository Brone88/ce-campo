import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { it } from "../../copy/it";
import { testConfig } from "../../test/helpers";
import { Register } from "./Register";

function stubFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

function renderRegister() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={["/registrati"]}>
            <Register />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

const fillAndSubmit = () => {
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Luca" } });
  fireEvent.change(screen.getByLabelText("Cognome"), { target: { value: "Rossi" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "luca@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: it["action.crea-account"] }));
};

/** Il messaggio d'errore sta nello stesso FieldBox del campo: label, controllo e alert hanno lo stesso contenitore. */
const boxOf = (label: string) => {
  const input = screen.getByLabelText(label);
  let el = input.parentElement as HTMLElement;
  while (!el.querySelector(`label[for="${input.id}"]`)) el = el.parentElement as HTMLElement;
  return el;
};

afterEach(() => vi.unstubAllGlobals());

describe("registrazione giocatore", () => {
  const changes: Array<[string, () => void]> = [
    ["nome", () => fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Luca R" } })],
    ["email", () => fireEvent.change(screen.getByLabelText("Email"), { target: { value: "altra@example.com" } })],
    ["password", () => fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password456" } })],
    ["termini", () => fireEvent.click(screen.getByRole("checkbox"))],
  ];

  test.each(changes)("email già registrata: l'errore sta sull'email e sparisce modificando %s", async (_name, change) => {
    stubFetch(409, { error: "email_in_use" });
    renderRegister();
    fillAndSubmit();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(it["register.exists"]);
    expect(boxOf("Email")).toContainElement(alert);
    expect(boxOf("Password")).not.toContainElement(alert);
    change();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("invia nome e cognome separati", async () => {
    const fn = stubFetch(201, {});
    renderRegister();
    fillAndSubmit();
    await vi.waitFor(() => expect(fn).toHaveBeenCalled());
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ firstName: "Luca", lastName: "Rossi", email: "luca@example.com" });
    expect(screen.getByLabelText("Nome")).toHaveAttribute("autocomplete", "given-name");
    expect(screen.getByLabelText("Cognome")).toHaveAttribute("autocomplete", "family-name");
  });

  test("errore 400: sta sulla password", async () => {
    stubFetch(400, { error: "invalid_body" });
    renderRegister();
    fillAndSubmit();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(it["register.invalid"]);
    expect(within(boxOf("Password")).getByRole("alert")).toBe(alert);
    expect(within(boxOf("Email")).queryByRole("alert")).toBeNull();
  });

  test("termini e informativa sono link che si aprono in una nuova scheda; la frase è quella del catalogo", () => {
    renderRegister();
    const label = screen.getByRole("checkbox").closest("label")!;
    expect(label.textContent).toBe(it["register.accetta-termini-e-informativa-privac"]);
    const terms = screen.getByRole("link", { name: "termini" });
    const privacy = screen.getByRole("link", { name: "informativa privacy" });
    expect(terms).toHaveAttribute("href", "/termini");
    expect(privacy).toHaveAttribute("href", "/privacy");
    for (const a of [terms, privacy]) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(screen.getByRole("button", { name: it["action.crea-account"] })).toBeDisabled();
  });
});
