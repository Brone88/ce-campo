import { afterEach, describe, expect, it, vi } from "vitest";

/** Il parser vero di Photon (il setup dei test sostituisce il modulo): `fetch` finto con risposte come quelle del servizio pubblico. */
const real = () => vi.importActual<typeof import("../src/metering/providers/photon")>("../src/metering/providers/photon");

const feat = (props: Record<string, unknown>, coordinates: [number, number] = [12.48, 41.9]) => ({ geometry: { coordinates }, properties: { countrycode: "IT", ...props } });

function stubFetch(features: unknown[]) {
  const fn = vi.fn(async (_url: string) => new Response(JSON.stringify({ features }), { status: 200 }));
  vi.stubGlobal("fetch", fn);
  return fn;
}
afterEach(() => vi.unstubAllGlobals());

describe("Photon: kind=address", () => {
  it("vie e civici, scarta POI, fermate, comuni e altri paesi; etichetta strutturata", async () => {
    const fn = stubFetch([
      feat({ name: "Via del Corso", postcode: "00187", city: "Roma", county: "Roma Capitale", state: "Lazio", type: "street", osm_key: "highway" }),
      feat({ name: "San Domenico", street: "Via Roma", housenumber: "12", postcode: "10121", city: "Torino", county: "Torino", type: "house", osm_key: "tourism" }),
      feat({ name: "Fermata ARST", street: "Via Roma", housenumber: "1", postcode: "09100", city: "Cagliari", county: "Casteddu/Cagliari", type: "house", osm_key: "highway" }),
      feat({ name: "Museo", postcode: "00186", city: "Roma", type: "house", osm_key: "tourism" }),
      feat({ name: "Roma", county: "Roma Capitale", type: "city" }),
      feat({ name: "Rue de Rivoli", postcode: "75001", city: "Paris", type: "street", countrycode: "FR" }),
      feat({ name: "Via - Rue Jean-Boniface Festaz", postcode: "11100", city: "Aosta - Aoste", state: "Valle d'Aosta", type: "street" }),
    ]);
    const { geocode } = await real();
    const out = await geocode("via", { kind: "address" });
    expect(out.map((r) => r.label)).toEqual([
      "Via del Corso, Roma (RM)",
      "Via Roma 12, Torino (TO)",
      "Via - Rue Jean-Boniface Festaz, Aosta - Aoste (AO)",
    ]);
    expect(out[1]).toMatchObject({ street: "Via Roma", houseNumber: "12", postalCode: "10121", city: "Torino", province: "TO", lat: 41.9, lng: 12.48 });
    const url = new URL(fn.mock.calls[0]![0]);
    expect(url.searchParams.getAll("layer")).toEqual(["street", "house"]);
    expect(url.searchParams.get("bbox")).toBe("6.6,35.4,18.6,47.1");
    expect(url.searchParams.has("lang")).toBe(false);
    expect(url.searchParams.has("lat")).toBe(false);
  });

  it("bias solo se passato", async () => {
    const fn = stubFetch([]);
    const { geocode } = await real();
    await geocode("via roma", { kind: "address", bias: { lat: 45.07, lng: 7.68 } });
    const url = new URL(fn.mock.calls[0]![0]);
    expect(url.searchParams.get("lat")).toBe("45.07");
    expect(url.searchParams.get("lon")).toBe("7.68");
  });

  it("provincia sconosciuta -> null, etichetta senza sigla e senza CAP", async () => {
    stubFetch([feat({ name: "Via Test", postcode: "07026", city: "Olbia", county: "Gallura Nord-Est Sardegna", type: "street" })]);
    const { geocode } = await real();
    const [r] = await geocode("via test", { kind: "address" });
    expect(r).toMatchObject({ province: null, label: "Via Test, Olbia" });
  });

  it("senza comune (city/town/village) il risultato e' scartato", async () => {
    stubFetch([
      feat({ name: "Via Senza Comune", postcode: "07026", county: "Sassari", type: "street" }),
      feat({ name: "Via Paese", street: "Via Paese", housenumber: "3", village: "Borgo", county: "Sassari", type: "house" }),
    ]);
    const { geocode } = await real();
    const out = await geocode("via", { kind: "address" });
    expect(out.map((r) => r.label)).toEqual(["Via Paese 3, Borgo (SS)"]);
    expect(out.every((r) => !/\d{5}/.test(r.label))).toBe(true);
  });
});

describe("Photon: kind=place e reverse", () => {
  it("place tiene i luoghi senza via; solo Italia", async () => {
    const fn = stubFetch([feat({ name: "Ostia", county: "Roma Capitale", type: "district" }), feat({ name: "Nice", countrycode: "FR", type: "city" })]);
    const { geocode } = await real();
    const out = await geocode("ostia");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ street: null, province: "RM" });
    expect(new URL(fn.mock.calls[0]![0]).searchParams.has("layer")).toBe(false);
  });

  it("reverse: parti strutturate dalla feature piu vicina", async () => {
    stubFetch([feat({ street: "Via Appia", housenumber: "5", postcode: "00179", city: "Roma", county: "Roma Capitale", type: "house" })]);
    const { reverseGeocode } = await real();
    const [r] = await reverseGeocode(41.88, 12.5);
    expect(r).toMatchObject({ street: "Via Appia", houseNumber: "5", postalCode: "00179", city: "Roma", province: "RM" });
    // etichetta come per le strutture: civico sì, CAP no
    expect(r!.label).toBe("Via Appia 5, Roma");
  });

  it("HTTP 400/500 -> ProviderError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 400 })));
    const { geocode } = await real();
    await expect(geocode("x", { kind: "place" })).rejects.toMatchObject({ provider: "photon" });
  });
});
