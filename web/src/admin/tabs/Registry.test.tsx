import "@testing-library/jest-dom/vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Structure } from "../api";
import { mockFetch, renderAdmin } from "../testing";
import { Registry } from "./Registry";

const iso = "2026-11-01T10:00:00.000Z";
const structure = {
  id: "44444444-4444-4444-8444-444444444444", name: "Circolo", status: "active", serviceState: "setup", street: "Via Roma", streetNumber: "7", postalCode: "10121", city: "Torino", province: "TO", country: "IT",
  lat: 45.07, lng: 7.68, coordinatesVerified: true, timezone: "Europe/Rome", internalNotes: null, contactName: null, contactPhone: null, preferredChannel: null, cancellationFreeWindowMinutes: 1440,
  operationalAuthorizationAt: iso, managerUserId: null, version: 3, createdAt: iso, updatedAt: iso,
} as unknown as Structure;
const perugia = { label: "Via Alpi 3, Perugia (PG)", lat: 43.11, lng: 12.39, street: "Via Alpi", houseNumber: "3", postalCode: "06121", city: "Perugia", province: "PG" };
const senzaComune = { label: "Via Persa", lat: 43.11, lng: 12.39, street: "Via Persa", houseNumber: null, postalCode: null, city: null, province: null };
const path = `/admin/api/structures/${structure.id}`;

afterEach(() => vi.unstubAllGlobals());

function setup(s: Structure) {
  const calls = mockFetch({
    "GET /admin/api/auth/me": { email: "admin@example.com" },
    "GET /api/geo/suggest": { results: [perugia, senzaComune] },
    [`PATCH ${path}`]: { structure: { ...s, version: 4 }, checklist: { canActivate: false, blocking: [], warnings: [] } },
  });
  renderAdmin(<Registry structure={s} />, { path: "/x", route: "/x" });
  return calls;
}
const patches = (calls: ReturnType<typeof mockFetch>) => calls.filter((c) => c.method === "PATCH");

describe("Anagrafica: indirizzo", () => {
  test("niente campi Comune, Provincia; l'indirizzo salvato mostra via, comune e sigla, il civico a parte e il CAP salvato", async () => {
    const user = userEvent.setup();
    const calls = setup(structure);
    expect(screen.getByRole("combobox", { name: "Indirizzo" })).toHaveValue("Via Roma, Torino (TO)");
    expect(screen.getByLabelText("Civico")).toHaveValue("7");
    expect(screen.queryByLabelText("Comune")).toBeNull();
    expect(screen.queryByLabelText("Provincia")).toBeNull();
    expect(screen.getByLabelText("CAP")).toHaveValue("10121");
    // intatto: l'indirizzo non si tocca
    await user.click(screen.getByRole("button", { name: "Salva modifiche" }));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(patches(calls)[0]!.body).not.toHaveProperty("street");
  });

  test("nuova scelta: civico di Photon modificabile, il CAP scritto a mano e mai riempito da Photon", async () => {
    const user = userEvent.setup();
    const calls = setup(structure);
    await user.clear(screen.getByRole("combobox", { name: "Indirizzo" }));
    await user.clear(screen.getByLabelText("CAP"));
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via Alpi");
    await user.click(await screen.findByRole("option", { name: perugia.label }));
    expect(screen.getByRole("combobox", { name: "Indirizzo" })).toHaveValue("Via Alpi, Perugia (PG)");
    expect(screen.getByLabelText("Civico")).toHaveValue("3");
    expect(screen.getByLabelText("CAP")).toHaveValue("");
    expect(screen.getByLabelText("CAP")).toBeRequired();
    await user.type(screen.getByLabelText("CAP"), "06122");
    await user.click(screen.getByRole("button", { name: "Salva modifiche" }));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(patches(calls)[0]!.body).toMatchObject({ street: "Via Alpi", streetNumber: "3", postalCode: "06122", city: "Perugia", province: "PG", lat: 43.11, lng: 12.39, version: 3 });
  });

  test("nuova scelta senza CAP: non si salva", async () => {
    const user = userEvent.setup();
    const calls = setup(structure);
    await user.clear(screen.getByRole("combobox", { name: "Indirizzo" }));
    await user.clear(screen.getByLabelText("CAP"));
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via Alpi");
    await user.click(await screen.findByRole("option", { name: perugia.label }));
    await user.click(screen.getByRole("button", { name: "Salva modifiche" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(patches(calls)).toHaveLength(0);
  });

  test("una scelta senza comune mostra l'errore invece di non fare nulla", async () => {
    const user = userEvent.setup();
    const calls = setup(structure);
    await user.clear(screen.getByRole("combobox", { name: "Indirizzo" }));
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via Persa");
    await user.click(await screen.findByRole("option", { name: "Via Persa" }));
    // svuotare l'indirizzo ha svuotato anche il CAP: va riscritto
    await user.type(screen.getByLabelText("CAP"), "10121");
    await user.click(screen.getByRole("button", { name: "Salva modifiche" }));
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(patches(calls)).toHaveLength(0);
  });
});
