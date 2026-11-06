import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, test } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { Login } from "./Login";

const EXISTS = "Esiste già un account con questa email. Accedi con email e password.";
const FAILED = "Accesso con Google non riuscito. Riprova o accedi con email e password.";

function renderLogin(url: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[url]}>
            <Login />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

describe("Login: errori di Google", () => {
  test("google_email_exists mostra il messaggio dell'email già registrata", () => {
    renderLogin("/accedi?error=google_email_exists");
    expect(screen.getByRole("alert")).toHaveTextContent(EXISTS);
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });

  test("un altro google_* mostra il messaggio generico", () => {
    renderLogin("/accedi?error=google_token");
    expect(screen.getByRole("alert")).toHaveTextContent(FAILED);
    expect(screen.queryByText(EXISTS)).not.toBeInTheDocument();
  });

  test("senza parametro nessun messaggio", () => {
    renderLogin("/accedi");
    expect(screen.queryByText(EXISTS)).not.toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });
});
