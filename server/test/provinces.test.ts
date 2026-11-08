import { describe, expect, it } from "vitest";
import { PROVINCE_CODES, provinceCode } from "@cecampo/shared";

describe("provinceCode", () => {
  it.each([
    ["Roma Capitale", null, "RM"],
    ["Città metropolitana di Milano", null, "MI"],
    ["Milano", null, "MI"],
    ["Torino", null, "TO"],
    ["Bologna", null, "BO"],
    ["Napoli", null, "NA"],
    ["Provincia di Trento", null, "TN"],
    ["Bolzano - Bozen", null, "BZ"],
    ["Udine", null, "UD"],
    ["Trieste", null, "TS"],
    ["Casteddu/Cagliari", null, "CA"],
    ["Tàttari/Sassari", null, "SS"],
    ["Libero consorzio comunale di Siracusa", null, "SR"],
    ["Reggio di Calabria", null, "RC"],
    ["Reggio nell'Emilia", null, "RE"],
    ["Forlì-Cesena", null, "FC"],
    ["Barletta-Andria-Trani", null, "BT"],
    ["Verbano-Cusio-Ossola", null, "VB"],
    ["Monza e della Brianza", null, "MB"],
    ["Pesaro e Urbino", null, "PU"],
    ["Massa-Carrara", null, "MS"],
    ["L'Aquila", null, "AQ"],
    ["Sud Sardegna", null, "SU"],
    // Valle d'Aosta: nessun county, la provincia viene dalla regione
    [null, "Valle d'Aosta", "AO"],
    [null, "Valle d'Aosta - Vallée d'Aoste", "AO"],
  ])("%s / %s -> %s", (county, state, expected) => {
    expect(provinceCode(county, state)).toBe(expected);
  });

  it("nome sconosciuto o assente -> null", () => {
    expect(provinceCode("Gallura Nord-Est Sardegna", "Sardegna")).toBeNull();
    expect(provinceCode(null, "Lazio")).toBeNull();
    expect(provinceCode(null, null)).toBeNull();
    // il Trentino-Alto Adige non dice se TN o BZ: nessuna sigla dalla sola regione
    expect(provinceCode(null, "Trentino-Alto Adige/Südtirol")).toBeNull();
    expect(provinceCode(null, "Trentino-Südtirol")).toBeNull();
    expect(provinceCode("", undefined)).toBeNull();
  });

  it("tutte le 107 sigle sono presenti e uniche", () => {
    expect(PROVINCE_CODES).toHaveLength(107);
    expect(new Set(PROVINCE_CODES).size).toBe(107);
  });
});
