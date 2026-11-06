import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { Recover } from "./Recover";

function renderRecover() {
  return render(
    <StaticConfigProvider config={testConfig()}>
      <ToastProvider>
        <MemoryRouter initialEntries={["/recupera"]}>
          <Recover />
        </MemoryRouter>
      </ToastProvider>
    </StaticConfigProvider>,
  );
}

function stubForgot(status: number, body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
}

const submit = () => {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "luca@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Invia link" }));
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Recover: richiesta del link", () => {
  test("email non registrata: errore sotto il campo, nessuna conferma", async () => {
    stubForgot(404, { error: "email_not_found" });
    renderRecover();
    submit();
    expect(await screen.findByText("Nessun account con questa email.")).toBeInTheDocument();
    expect(screen.queryByText("Controlla la tua email. Se il link non è più valido, richiedine un altro.")).not.toBeInTheDocument();
  });

  test("email registrata: conferma", async () => {
    stubForgot(200, { ok: true });
    renderRecover();
    submit();
    expect(await screen.findByText("Controlla la tua email. Se il link non è più valido, richiedine un altro.")).toBeInTheDocument();
  });
});
