import { describe, expect, test } from "vitest";
import { navTarget } from "./navTarget";

const FIELD = "00000000-0000-4000-8000-000000000003";
const view = (iso: string) => navTarget(`calendar:${FIELD}:${iso}`);

describe("navTarget: «Vedi evento»", () => {
  test("campo e giorno in Europe/Rome; l'ISO con i suoi due punti non si spezza", () => {
    expect(view("2026-11-11T17:00:00.000Z")).toBe(`/gestore/calendario?campo=${FIELD}&giorno=2026-11-11`);
  });

  test("ora solare (CET): 22:59 UTC è ancora il giorno stesso, 23:00 UTC è già il successivo", () => {
    expect(view("2026-01-15T22:59:59.000Z")).toBe(`/gestore/calendario?campo=${FIELD}&giorno=2026-01-15`);
    expect(view("2026-01-15T23:00:00.000Z")).toBe(`/gestore/calendario?campo=${FIELD}&giorno=2026-01-16`);
  });

  test("ora legale (CEST): 21:59 UTC è ancora il giorno stesso, 22:00 UTC è già il successivo", () => {
    expect(view("2026-07-15T21:59:59.000Z")).toBe(`/gestore/calendario?campo=${FIELD}&giorno=2026-07-15`);
    expect(view("2026-07-15T22:00:00.000Z")).toBe(`/gestore/calendario?campo=${FIELD}&giorno=2026-07-16`);
  });

  test("data non valida o assente: resta il campo, senza giorno, e non lancia", () => {
    expect(view("non-una-data")).toBe(`/gestore/calendario?campo=${FIELD}`);
    expect(navTarget(`calendar:${FIELD}:`)).toBe(`/gestore/calendario?campo=${FIELD}`);
    expect(navTarget(`calendar:${FIELD}`)).toBe(`/gestore/calendario?campo=${FIELD}`);
  });

  test("gli altri target restano come sono", () => {
    for (const target of ["/gestore/notifiche", "/account/verifiche", "/gestore/prenotazioni/abc?x=1", "calendario:abc:2026-01-01T10:00:00.000Z"]) {
      expect(navTarget(target)).toBe(target);
    }
  });
});
