import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { AddressCombobox, StructureAddress, addressParts, emptyAddress, needsPick, pickAddress, sameAddress, savedAddress, type AddressResult, type AddressValue } from "./AddressCombobox";

const roma: AddressResult = { label: "Via Roma, Torino (TO)", lat: 45.07, lng: 7.68, street: "Via Roma", houseNumber: null, postalCode: "10121", city: "Torino", province: "TO" };
const quattro: AddressResult = { label: "Via 4 Novembre 12, Bolzano - Bozen (BZ)", lat: 46.5, lng: 11.35, street: "Via 4 Novembre", houseNumber: "12", postalCode: "39100", city: "Bolzano - Bozen", province: "BZ" };
/** Senza comune: la scelta non è utilizzabile. */
const senzaComune: AddressResult = { label: "Via Persa", lat: 41.9, lng: 12.48, street: "Via Persa", houseNumber: null, postalCode: null, city: null, province: null };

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

function renderStructure(results: AddressResult[], seen: AddressValue[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrap = () => {
    const [v, setV] = useState<AddressValue>(emptyAddress);
    return (
      <StructureAddress
        labels={{ address: "Indirizzo", civico: "Civico", cap: "CAP" }}
        value={v}
        search={async () => ({ results })}
        onChange={(n) => {
          setV(n);
          seen.push(n);
        }}
      />
    );
  };
  render(
    <StaticConfigProvider config={testConfig()}>
      <QueryClientProvider client={qc}>
        <Wrap />
      </QueryClientProvider>
    </StaticConfigProvider>,
  );
}

const last = (seen: AddressValue[]) => seen[seen.length - 1]!;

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
    const { input, last: lastValue } = setup();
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
    expect(lastValue().picked).toEqual(quattro);
    expect(input).toHaveValue("Via 4 Novembre, Bolzano - Bozen (BZ)");
    expect(screen.queryByRole("option")).toBeNull();
  });

  test("la scelta mostra via, comune e sigla senza CAP né civico; le parti da inviare hanno civico, CAP, comune e provincia", async () => {
    const user = userEvent.setup();
    const { input, last: lastValue } = setup();
    await user.type(input, "Via");
    await user.click(await screen.findByRole("option", { name: quattro.label }));
    expect(input).toHaveValue("Via 4 Novembre, Bolzano - Bozen (BZ)");
    expect(lastValue().postalCode).toBeNull();
    expect(addressParts({ ...lastValue(), postalCode: "39100" })).toEqual({ street: "Via 4 Novembre", streetNumber: "12", postalCode: "39100", city: "Bolzano - Bozen", province: "BZ", lat: 46.5, lng: 11.35 });
  });

  test("qualunque modifica del testo toglie la scelta, anche un numero in coda", async () => {
    const user = userEvent.setup();
    const { input, last: lastValue } = setup();
    await user.type(input, "Via");
    await user.click(await screen.findByRole("option", { name: roma.label }));
    expect(lastValue().picked).toEqual(roma);
    await user.type(input, " 7");
    expect(lastValue()).toMatchObject({ picked: null });
    expect(addressParts(lastValue())).toBeNull();
    expect(needsPick(lastValue())).toBe(true);
    // la lista si riapre con i suggerimenti
    expect(await screen.findAllByRole("option")).toHaveLength(2);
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

  test("StructureAddress: il civico è facoltativo e libero, Photon lo precompila e la scelta non lo cancella", async () => {
    const user = userEvent.setup();
    const seen: AddressValue[] = [];
    renderStructure([roma, quattro], seen);
    const civico = screen.getByRole("textbox", { name: "Civico" });
    expect(civico).not.toBeRequired();
    await user.type(civico, "12 bis");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via");
    await user.click(await screen.findByRole("option", { name: roma.label }));
    expect(civico).toHaveValue("12 bis");
    await user.type(screen.getByLabelText("CAP"), "10121");
    expect(addressParts(last(seen))).toMatchObject({ streetNumber: "12 bis", postalCode: "10121" });
    // la scelta con un civico di Photon lo sostituisce
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "x");
    await user.click(await screen.findByRole("option", { name: quattro.label }));
    expect(civico).toHaveValue("12");
    await user.clear(civico);
    expect(addressParts(last(seen))?.streetNumber).toBeNull();
  });

  test("StructureAddress: il CAP è un campo di testo sempre presente e vuoto dopo la scelta, mai riempito da Photon", async () => {
    const user = userEvent.setup();
    const seen: AddressValue[] = [];
    renderStructure([roma], seen);
    const cap = screen.getByLabelText("CAP");
    expect(cap.tagName).toBe("INPUT");
    expect(cap).toHaveAttribute("inputmode", "numeric");
    expect(cap).toHaveAttribute("pattern", "^\\d{5}$");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via");
    await user.click(await screen.findByRole("option", { name: roma.label }));
    expect(screen.getByLabelText("CAP")).toHaveValue("");
    expect(screen.getByLabelText("CAP")).toBeRequired();
    // senza CAP non ci sono parti da inviare; con un CAP non valido neppure
    expect(addressParts(last(seen))).toBeNull();
    await user.type(screen.getByLabelText("CAP"), "1012");
    expect(addressParts(last(seen))).toBeNull();
    await user.type(screen.getByLabelText("CAP"), "1");
    expect(addressParts(last(seen))?.postalCode).toBe("10121");
  });

  test("StructureAddress: un CAP già scritto resta alla scelta e alla modifica del testo", async () => {
    const user = userEvent.setup();
    const seen: AddressValue[] = [];
    renderStructure([roma, quattro], seen);
    await user.type(screen.getByLabelText("CAP"), "39100");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via");
    await user.click(await screen.findByRole("option", { name: quattro.label }));
    expect(screen.getByLabelText("CAP")).toHaveValue("39100");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "x");
    expect(last(seen)).toMatchObject({ picked: null, postalCode: "39100" });
    expect(screen.getByLabelText("CAP")).toHaveValue("39100");
  });

  test("StructureAddress: il CAP non è obbligatorio se l'indirizzo salvato è intatto", () => {
    const saved = savedAddress({ street: "Via Roma", streetNumber: null, postalCode: "10121", city: "Torino", province: "TO", lat: 45.07, lng: 7.68 });
    const qc = new QueryClient();
    const Wrap = () => {
      const [v, setV] = useState<AddressValue>(saved);
      return <StructureAddress labels={{ address: "Indirizzo", civico: "Civico", cap: "CAP" }} required initial={saved} value={v} onChange={setV} />;
    };
    render(
      <StaticConfigProvider config={testConfig()}>
        <QueryClientProvider client={qc}>
          <Wrap />
        </QueryClientProvider>
      </StaticConfigProvider>,
    );
    expect(screen.getByLabelText("CAP")).toHaveValue("10121");
    expect(screen.getByLabelText("CAP")).not.toBeRequired();
  });

  test("una scelta senza comune non è utilizzabile: nessuna parte da inviare e l'errore va mostrato", () => {
    const v = pickAddress(senzaComune, "address");
    expect(addressParts({ ...v, postalCode: "00100" })).toBeNull();
    expect(needsPick(v)).toBe(true);
  });

  test("savedAddress: con le coordinate vale come scelto (via, comune e sigla), senza resta testo con il civico a parte", () => {
    const base = { street: "Via Roma", streetNumber: "12", postalCode: "10121", city: "Torino", province: "TO" };
    const withCoords = savedAddress({ ...base, lat: 45.07, lng: 7.68 });
    expect(withCoords).toMatchObject({ text: "Via Roma, Torino (TO)", number: "12", postalCode: "10121" });
    expect(addressParts(withCoords)).toMatchObject({ street: "Via Roma", streetNumber: "12", postalCode: "10121", lat: 45.07 });
    const legacy = savedAddress({ ...base, lat: null, lng: null });
    expect(legacy).toMatchObject({ text: "Via Roma, Torino", picked: null, number: "12" });
    expect(needsPick(legacy)).toBe(true);
    expect(sameAddress(legacy, savedAddress({ ...base, lat: null, lng: null }))).toBe(true);
    expect(sameAddress(legacy, { ...legacy, number: "13" })).toBe(false);
  });
});
