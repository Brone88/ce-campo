import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { GestoreStructure } from "./Structure";

const id = "00000000-0000-4000-8000-000000000002";
const me = {
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Nome", email: "g@example.com", role: "gestore", phone: "+393331112233" },
  verification: { email: true, phone: true, identity: false, identityMethod: null },
  missing: [],
  canBook: false,
  primaryChannel: "phone",
  authMethods: [],
  structures: [{ id, name: "Circolo", status: "active", serviceState: "trial" }],
};
const base = {
  id,
  name: "Circolo",
  status: "active",
  serviceState: "trial",
  street: "Via degli Ulivi",
  streetNumber: "24",
  postalCode: "00100",
  city: "Roma",
  province: "RM",
  entranceNotes: null,
  lat: null as number | null,
  lng: null as number | null,
  coordinatesVerified: false,
  contactName: null,
  contactPhone: null,
  openingTime: "08:00",
  closingTime: "23:00",
  timezone: "Europe/Rome",
  cancellationFreeWindowMinutes: null,
  geocoded: false,
};
const pick = { label: "Via Roma, Napoli", lat: 40.84, lng: 14.25, street: "Via Roma", houseNumber: null, postalCode: "80132", city: "Napoli", province: "NA" };

function setup(structure: typeof base) {
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    let out: unknown;
    if (url.includes("/api/geo/suggest")) out = { results: [pick] };
    else if (url.endsWith("/api/me")) out = me;
    else if (url.includes("/api/gestore/structure")) out = { structure, fields: [], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    else out = {};
    return new Response(JSON.stringify(out), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>
            <GestoreStructure />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return fn;
}
const saves = (fn: ReturnType<typeof setup>) => fn.mock.calls.filter(([u, i]) => String(u).includes("/api/gestore/structure") && (i as RequestInit | undefined)?.method && (i as RequestInit).method !== "GET");
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;

afterEach(() => vi.unstubAllGlobals());

describe("/gestore/struttura: indirizzo", () => {
  test("indirizzo senza coordinate: CAP, Comune e Provincia salvati restano visibili in sola lettura; salvare senza toccarlo invia solo nome e note", async () => {
    const fn = setup(base);
    const street = await screen.findByRole("combobox", { name: "Via / piazza e numero civico" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi 24"));
    expect(screen.getByLabelText("CAP")).toHaveValue("00100");
    expect(screen.getByLabelText("Comune")).toHaveValue("Roma");
    expect(screen.getByLabelText("Provincia (sigla)")).toHaveValue("RM");
    expect(screen.getByLabelText("Comune")).toHaveAttribute("readonly");
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    const body = bodyOf(saves(fn)[0]!);
    expect(Object.keys(body).sort()).toEqual(["entranceNotes", "name"]);
  });

  test("indirizzo senza coordinate modificato a mano senza scegliere: errore e nessun invio", async () => {
    const fn = setup(base);
    const street = await screen.findByRole("combobox", { name: "Via / piazza e numero civico" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi 24"));
    fireEvent.change(street, { target: { value: "Via Nuova 3" } });
    fireEvent.click(screen.getByText("Salva dati struttura"));
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(saves(fn)).toHaveLength(0);
  });

  test("con le coordinate: cambiare solo il civico mantiene lat e lng", async () => {
    const fn = setup({ ...base, lat: 41.9, lng: 12.5, geocoded: true });
    const street = await screen.findByRole("combobox", { name: "Via / piazza e numero civico" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi 24"));
    fireEvent.change(street, { target: { value: "Via degli Ulivi 5" } });
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    expect(bodyOf(saves(fn)[0]!)).toMatchObject({ street: "Via degli Ulivi", streetNumber: "5", lat: 41.9, lng: 12.5, postalCode: "00100", city: "Roma", province: "RM" });
  });
});
