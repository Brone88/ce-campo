import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { loadDraft, saveDraft } from "../../core/draft";
import { testConfig } from "../../test/helpers";
import { SearchForm } from "./SearchForm";

const prefsBody = { orderedStructureIds: [], excludedStructureIds: [], automaticBookingDefault: false, footballType: null, radiusKm: 10, environment: "indoor", maxPriceCents: null, home: null };

function renderForm(environment?: "indoor" | "outdoor", prefs?: object) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      prefs && String(url).includes("/api/me/prefs") ? new Response(JSON.stringify(prefs), { status: 200, headers: { "content-type": "application/json" } }) : new Response(JSON.stringify({ error: "not_found" }), { status: 404 }),
    ),
  );
  saveDraft({ request: { startAt: "2099-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "manual" }, ...(environment ? { environment } : {}) } });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: "/prenota/modulo", state: { fromRecap: true } }]}>
            <SearchForm />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}
const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const submitted = () => {
  fireEvent.click(screen.getByRole("button", { name: /Rivedi la richiesta/ }));
  return loadDraft()?.request.environment;
};

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("SearchForm: Indoor e Outdoor", () => {
  test("di default sono spuntate entrambe e vale nessun filtro", () => {
    renderForm();
    expect(box("Indoor").checked).toBe(true);
    expect(box("Outdoor").checked).toBe(true);
    expect(box("Indoor").disabled).toBe(false);
    expect(box("Outdoor").disabled).toBe(false);
    expect(screen.getByLabelText("Prezzo massimo")).toBeInTheDocument();
    expect(screen.getByLabelText("Tipologia di campi")).toBeInTheDocument();
    expect(screen.queryByLabelText("Ambiente e budget")).toBeNull();
    expect(submitted()).toBeNull();
  });

  test("spegnendone una resta solo l'altra, che non si può spegnere", () => {
    renderForm();
    fireEvent.click(box("Indoor"));
    expect(box("Outdoor").checked).toBe(true);
    expect(box("Outdoor").disabled).toBe(true);
    expect(box("Indoor").disabled).toBe(false);
    expect(submitted()).toBe("outdoor");
    fireEvent.click(box("Indoor"));
    expect(box("Outdoor").disabled).toBe(false);
  });

  test("con Outdoor spenta vale indoor", () => {
    renderForm();
    fireEvent.click(box("Outdoor"));
    expect(box("Indoor").disabled).toBe(true);
    expect(submitted()).toBe("indoor");
  });

  test("una bozza con l'ambiente spunta solo quella casella", () => {
    renderForm("indoor");
    expect(box("Indoor").checked).toBe(true);
    expect(box("Outdoor").checked).toBe(false);
    expect(box("Indoor").disabled).toBe(true);
    expect(submitted()).toBe("indoor");
  });

  test("le preferenze salvate con un ambiente non lo spuntano: vale solo la scelta della ricerca", async () => {
    renderForm(undefined, prefsBody);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(box("Indoor").checked).toBe(true);
    expect(box("Outdoor").checked).toBe(true);
    expect(submitted()).toBeNull();
  });
});
