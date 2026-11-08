import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { clearGeoCache } from "../../src/routes/api/geo";
import { ProviderError } from "../../src/metering/providers/errors";
import { failNext, sent } from "../fakes/providers";
import { app, makeApp } from "./helpers";

beforeEach(() => clearGeoCache());

describe("GET /api/geo/suggest (pubblico)", () => {
  it("funziona senza sessione; 400 per testo troppo corto o kind mancante/sconosciuto", async () => {
    const ok = await request(app).get("/api/geo/suggest?q=via%20del%20corso&kind=address");
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      results: [{ label: "Via del Corso, 00186, Roma, Lazio, Italia", lat: 41.9028, lng: 12.4796, street: "Via del Corso", houseNumber: null, postalCode: "00186", city: "Roma", province: "RM" }],
    });
    for (const q of ["?q=ab&kind=address", "?kind=address", "?q=via%20roma", "?q=via%20roma&kind=boh", `?q=${"x".repeat(201)}&kind=place`]) {
      expect((await request(app).get(`/api/geo/suggest${q}`)).status).toBe(400);
    }
    expect((await request(app).get("/api/geo/suggest?q=nessuno%20qui&kind=place")).body).toEqual({ results: [] });
  });

  it("kind=address scarta i luoghi senza via, kind=place li tiene", async () => {
    expect((await request(app).get("/api/geo/suggest?q=ostia&kind=address")).body.results).toEqual([]);
    const place = await request(app).get("/api/geo/suggest?q=ostia&kind=place");
    expect(place.body.results).toHaveLength(1);
    expect(sent.geocodes.map((g) => g.kind)).toEqual(["address", "place"]);
  });

  it("nessun bias di default; con lat/lng il bias arriva al provider", async () => {
    await request(app).get("/api/geo/suggest?q=via%20roma&kind=address");
    expect(sent.geocodes[0]!.bias).toBeUndefined();
    await request(app).get("/api/geo/suggest?q=via%20roma&kind=address&lat=45.07&lng=7.68");
    expect(sent.geocodes[1]!.bias).toEqual({ lat: 45.07, lng: 7.68 });
    // lat/lng non validi: nessun bias
    await request(app).get("/api/geo/suggest?q=via%20roma&kind=place&lat=abc&lng=7");
    expect(sent.geocodes[2]!.bias).toBeUndefined();
  });

  it("un solo candidato per etichetta", async () => {
    const res = await request(app).get("/api/geo/suggest?q=via%20dante&kind=address");
    expect(res.body.results).toHaveLength(1);
  });

  it("cache: la stessa ricerca non richiama il provider; kind e bias diversi si", async () => {
    await request(app).get("/api/geo/suggest?q=Via%20Roma&kind=address");
    await request(app).get("/api/geo/suggest?q=via%20roma&kind=address");
    expect(sent.geocodes).toHaveLength(1);
    await request(app).get("/api/geo/suggest?q=via%20roma&kind=place");
    await request(app).get("/api/geo/suggest?q=via%20roma&kind=address&lat=45&lng=7");
    expect(sent.geocodes).toHaveLength(3);
  });

  it("errore del provider -> 502 e non si mette in cache", async () => {
    failNext.geocode = new ProviderError("down", "photon", true);
    const bad = await request(app).get("/api/geo/suggest?q=via%20roma&kind=address");
    expect(bad.status).toBe(502);
    expect(bad.body.error).toBe("geocoder_unavailable");
    expect((await request(app).get("/api/geo/suggest?q=via%20roma&kind=address")).status).toBe(200);
  });

  it("limitatore: la 61a richiesta in un minuto -> 429", async () => {
    const limited = makeApp({ rateLimit: true });
    let last = 200;
    for (let i = 0; i < 61; i++) last = (await request(limited).get("/api/geo/suggest?q=via%20roma&kind=address")).status;
    expect(last).toBe(429);
  });

  it("le vecchie route /api/me/geocode non esistono piu", async () => {
    expect((await request(app).get("/api/me/geocode?q=via%20roma")).status).toBe(401);
  });
});

describe("GET /api/geo/reverse (pubblico)", () => {
  it("indirizzo dalla coordinata, 400 se non valida, 502 se il provider cade", async () => {
    const ok = await request(app).get("/api/geo/reverse?lat=41.88&lng=12.45");
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      results: [{ label: "Via di Monteverde, 00152, Roma, Lazio, Italia", lat: 41.88, lng: 12.45, street: "Via di Monteverde", houseNumber: null, postalCode: "00152", city: "Roma", province: "RM" }],
    });
    for (const q of ["", "?lat=41.88", "?lat=abc&lng=12", "?lat=91&lng=12", "?lat=41&lng=181"]) {
      expect((await request(app).get(`/api/geo/reverse${q}`)).status).toBe(400);
    }
    failNext.geocode = new ProviderError("down", "photon", true);
    expect((await request(app).get("/api/geo/reverse?lat=41.88&lng=12.45")).status).toBe(502);
  });
});
