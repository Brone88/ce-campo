import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { AddressCombobox, addressParts, emptyAddress, needsPick, type AddressResult, type AddressValue } from "./AddressCombobox";

const roma: AddressResult = { label: "Via Roma, Torino", lat: 45.07, lng: 7.68, street: "Via Roma", houseNumber: null, postalCode: "10121", city: "Torino", province: "TO" };
const quattro: AddressResult = { label: "Via 4 Novembre 12, Bolzano - Bozen", lat: 46.5, lng: 11.35, street: "Via 4 Novembre", houseNumber: "12", postalCode: "39100", city: "Bolzano - Bozen", province: "BZ" };

function Harness({ results, onValue, error }: { results: AddressResult[]; onValue?: (v: AddressValue) => void; error?: string }) {
  const [value, setValue] = useState<AddressValue>(emptyAddress);
  return (
    <AddressCombobox
      kind="address"
      label="Via"
      value={value}
      error={error}
      search={async () => ({ results })}
      onChange={(v) => {
        setValue(v);
        onValue?.(v);
      }}
    />
  );
}

function setup(results: AddressResult[] = [roma, quattro], error?: string) {
  const seen: AddressValue[] = [];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <StaticConfigProvider config={testConfig()}>
      <QueryClientProvider client={qc}>
        <Harness results={results} onValue={(v) => seen.push(v)} error={error} />
      </QueryClientProvider>
    </StaticConfigProvider>,
  );
  return { seen, last: () => seen[seen.length - 1]!, input: screen.getByRole("combobox", { name: "Via" }) };
}

describe("AddressCombobox", () => {
  test("ruoli ARIA: combobox, listbox e opzioni, ricerca solo da tre caratteri", async () => {
    const user = userEvent.setup();
    const { input } = setup();
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(input).toHaveAttribute("aria-expanded", "false");
    await user.type(input, "Vi");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.type(input, "a");
    expect(await screen.findAllByRole("option")).toHaveLength(2);
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
  });

  test("frecce, Invio ed Esc", async () => {
    const user = userEvent.setup();
    const { input, last } = setup();
    await user.type(input, "Via");
    await screen.findAllByRole("option");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    const second = screen.getAllByRole("option")[1]!;
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", second.id);
    await user.keyboard("{ArrowUp}");
    expect(input).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0]!.id);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("option")).toBeNull();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(last().picked).toEqual(quattro);
    expect(input).toHaveValue("Via 4 Novembre 12");
    expect(screen.queryByRole("option")).toBeNull();
  });

  test("la scelta con il mouse riempie via e civico e fornisce le parti da inviare", async () => {
    const user = userEvent.setup();
    const { input, last } = setup();
    await user.type(input, "Via");
    await user.click(await screen.findByRole("option", { name: quattro.label }));
    expect(input).toHaveValue("Via 4 Novembre 12");
    expect(addressParts(last())).toEqual({ street: "Via 4 Novembre", streetNumber: "12", lat: 46.5, lng: 11.35 });
  });

  test("cambiare solo il civico mantiene la scelta; qualunque altra modifica la perde", async () => {
    const user = userEvent.setup();
    const { input, last } = setup();
    await user.type(input, "Via");
    await user.click(await screen.findByRole("option", { name: roma.label }));
    expect(input).toHaveValue("Via Roma");
    // civico aggiunto a mano
    await user.type(input, " 7a");
    expect(last().picked).toEqual(roma);
    expect(addressParts(last())).toMatchObject({ street: "Via Roma", streetNumber: "7a" });
    await user.clear(input);
    await user.type(input, "Via Roma");
    expect(last().picked).toBeNull();
    await user.click(await screen.findByRole("option", { name: roma.label }));
    await user.type(input, " bis");
    expect(last().picked).toBeNull();
    expect(addressParts(last())).toBeNull();
    expect(needsPick(last())).toBe(true);
    // la lista si riapre con i suggerimenti
    expect(await screen.findAllByRole("option")).toHaveLength(2);
  });

  test.each(["12", "12 bis", "12bis", "12-14", "12/B", "12 A", "snc", "SNC", "12 "])("civico «%s» mantiene la scelta", async (n) => {
    const user = userEvent.setup();
    const { input, last } = setup();
    await user.type(input, "Via");
    await user.click(await screen.findByRole("option", { name: roma.label }));
    await user.type(input, ` ${n}`);
    expect(last().picked).toEqual(roma);
    expect(addressParts(last())?.streetNumber).toBe(n.trim());
  });

  test("a11y: elenco con nome, errore e stato collegati al campo", async () => {
    const user = userEvent.setup();
    const { input } = setup([roma, quattro], "Scegli un indirizzo");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const err = screen.getByRole("alert");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(err.id);
    await user.type(input, "Via");
    const list = await screen.findByRole("listbox", { name: "Via" });
    expect(list).toBeInTheDocument();
    await screen.findAllByRole("option");
  });

  test("senza errore niente aria-invalid", () => {
    const { input } = setup();
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  test("il civico di una via con numeri nel nome non viene confuso", async () => {
    const user = userEvent.setup();
    const { input, last } = setup();
    await user.type(input, "Via");
    await user.click(await screen.findByRole("option", { name: quattro.label }));
    await user.clear(input);
    await user.type(input, "Via 4 Novembre");
    // riscritto da capo: la scelta è persa
    expect(last().picked).toBeNull();
    await user.click(await screen.findByRole("option", { name: quattro.label }));
    await user.type(input, "{Backspace}{Backspace}");
    expect(last().picked).toEqual(quattro);
    expect(last().number).toBeNull();
    await user.type(input, " 3");
    expect(addressParts(last())).toMatchObject({ street: "Via 4 Novembre", streetNumber: "3" });
  });

  test("mostra l'errore passato dal modulo e non cerca finché c'è una scelta", async () => {
    const search = vi.fn(async () => ({ results: [roma] }));
    const qc = new QueryClient();
    const Wrap = () => {
      const [v, setV] = useState<AddressValue>(emptyAddress);
      return <AddressCombobox kind="address" label="Via" value={v} onChange={setV} search={search} error="Scegli un indirizzo dall'elenco" />;
    };
    const user = userEvent.setup();
    render(
      <StaticConfigProvider config={testConfig()}>
        <QueryClientProvider client={qc}>
          <Wrap />
        </QueryClientProvider>
      </StaticConfigProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Scegli un indirizzo dall'elenco");
    await user.type(screen.getByRole("combobox"), "Via Roma");
    await user.click(await screen.findByRole("option"));
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 400));
    expect(search).toHaveBeenCalledTimes(1);
  });
});
