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
  authMethods: [], tutorialHidden: true,
  structures: [{ id, name: "Circolo", status: "active", serviceState: "trial" }],
};
const base = {
  id,
  name: "Circolo",
  status: "active",
  serviceState: "trial",
  street: "Via degli Ulivi",
  streetNumber: "24",
  postalCode: "00186",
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
  playerCalendarVisible: true,
  geocoded: false,
};
const pick = { label: "Via Roma, Napoli (NA)", lat: 40.84, lng: 14.25, street: "Via Roma", houseNumber: null, postalCode: "80132", city: "Napoli", province: "NA" };
const senzaComune = { label: "Via Persa", lat: 40.84, lng: 14.25, street: "Via Persa", houseNumber: null, postalCode: null, city: null, province: null };

function setup(structure: typeof base) {
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    let out: unknown;
    if (url.includes("/api/geo/suggest")) out = { results: [pick, senzaComune] };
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
  test("indirizzo senza coordinate: testo (via, comune) e civico a parte, il CAP salvato in un campo (non obbligatorio finché è intatto), nessun campo Comune; salvare senza toccarlo invia solo nome e note", async () => {
    const fn = setup(base);
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma"));
    expect(screen.getByLabelText("Civico")).toHaveValue("24");
    expect(screen.getByLabelText("CAP")).toHaveValue("00186");
    expect(screen.getByLabelText("CAP")).not.toBeRequired();
    expect(screen.queryByLabelText("Comune")).toBeNull();
    expect(screen.queryByLabelText("Provincia (sigla)")).toBeNull();
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    const body = bodyOf(saves(fn)[0]!);
    expect(Object.keys(body).sort()).toEqual(["entranceNotes", "name"]);
  });

  test("indirizzo senza coordinate modificato a mano senza scegliere: errore e nessun invio", async () => {
    const fn = setup(base);
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma"));
    fireEvent.change(street, { target: { value: "Via Nuova 3" } });
    fireEvent.click(screen.getByText("Salva dati struttura"));
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(saves(fn)).toHaveLength(0);
  });

  test("indirizzo senza coordinate: solo il civico cambiato non basta, serve scegliere dall'elenco", async () => {
    const fn = setup(base);
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma"));
    fireEvent.change(screen.getByLabelText("Civico"), { target: { value: "26" } });
    fireEvent.click(screen.getByText("Salva dati struttura"));
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(saves(fn)).toHaveLength(0);
  });

  test("con le coordinate: cambiare solo il civico mantiene lat, lng e CAP salvati", async () => {
    const fn = setup({ ...base, lat: 41.9, lng: 12.5, geocoded: true });
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma (RM)"));
    fireEvent.change(screen.getByLabelText("Civico"), { target: { value: "5" } });
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    expect(bodyOf(saves(fn)[0]!)).toMatchObject({ street: "Via degli Ulivi", streetNumber: "5", lat: 41.9, lng: 12.5, postalCode: "00186", city: "Roma", province: "RM" });
  });

  test("con le coordinate e nessuna modifica: l'indirizzo non viene inviato", async () => {
    const fn = setup({ ...base, lat: 41.9, lng: 12.5, geocoded: true });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Indirizzo" })).toHaveValue("Via degli Ulivi, Roma (RM)"));
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    expect(Object.keys(bodyOf(saves(fn)[0]!)).sort()).toEqual(["entranceNotes", "name"]);
  });

  test("nuova scelta: via e civico dalla scelta, il CAP salvato di un altro comune si svuota (mai riempito da Photon); civico svuotato = null", async () => {
    const fn = setup({ ...base, lat: 41.9, lng: 12.5, geocoded: true });
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma (RM)"));
    fireEvent.change(street, { target: { value: "Via Roma" } });
    fireEvent.click(await screen.findByRole("option", { name: "Via Roma, Napoli (NA)" }));
    expect(street).toHaveValue("Via Roma, Napoli (NA)");
    // altro comune: il CAP salvato (di Roma) si svuota, Photon non lo riempie, ed è richiesto perché l'indirizzo sta per essere inviato
    expect(screen.getByLabelText("CAP")).toHaveValue("");
    expect(screen.getByLabelText("CAP")).toBeRequired();
    fireEvent.change(screen.getByLabelText("CAP"), { target: { value: "80132" } });
    fireEvent.change(screen.getByLabelText("Civico"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    expect(bodyOf(saves(fn)[0]!)).toMatchObject({ street: "Via Roma", streetNumber: null, postalCode: "80132", city: "Napoli", province: "NA", lat: 40.84, lng: 14.25 });
  });

  test("nuova scelta con il CAP svuotato: non si invia", async () => {
    const fn = setup({ ...base, lat: 41.9, lng: 12.5, geocoded: true });
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma (RM)"));
    fireEvent.change(street, { target: { value: "Via Roma" } });
    fireEvent.click(await screen.findByRole("option", { name: "Via Roma, Napoli (NA)" }));
    fireEvent.change(screen.getByLabelText("CAP"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await new Promise((r) => setTimeout(r, 50));
    expect(saves(fn)).toHaveLength(0);
  });

  test("indirizzo svuotato: anche civico e CAP si svuotano", async () => {
    setup({ ...base, lat: 41.9, lng: 12.5, geocoded: true });
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma (RM)"));
    fireEvent.change(street, { target: { value: "" } });
    expect(screen.getByLabelText("Civico")).toHaveValue("");
    expect(screen.getByLabelText("CAP")).toHaveValue("");
  });

  test("una scelta senza comune mostra l'errore invece di non fare nulla", async () => {
    const fn = setup({ ...base, lat: 41.9, lng: 12.5, geocoded: true });
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma (RM)"));
    fireEvent.change(street, { target: { value: "Via Persa" } });
    fireEvent.click(await screen.findByRole("option", { name: "Via Persa" }));
    fireEvent.click(screen.getByText("Salva dati struttura"));
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(saves(fn)).toHaveLength(0);
  });
});

describe("/gestore/struttura: calendario ai giocatori", () => {
  test("la casella è accesa per default; spegnerla salva playerCalendarVisible false", async () => {
    const fn = setup(base);
    const box = await screen.findByRole("checkbox", { name: "Mostra il calendario ai giocatori" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    expect(bodyOf(saves(fn)[0]!)).toMatchObject({ playerCalendarVisible: false });
  });

  test("la casella parte dal valore salvato e, intatta, non viene inviata", async () => {
    const fn = setup({ ...base, playerCalendarVisible: false });
    expect(await screen.findByRole("checkbox", { name: "Mostra il calendario ai giocatori" })).not.toBeChecked();
    fireEvent.click(screen.getByText("Salva dati struttura"));
    await waitFor(() => expect(saves(fn)).toHaveLength(1));
    expect(bodyOf(saves(fn)[0]!)).not.toHaveProperty("playerCalendarVisible");
  });
});
