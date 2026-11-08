/**
 * Province italiane: nome (come lo scrive OSM/Photon nel campo `county`) -> sigla.
 * Nessuna dipendenza da Node o dal DOM. Nomi sconosciuti (es. "Gallura Nord-Est Sardegna") danno `null`.
 */

/** Sigla e nomi accettati (ufficiali, bilingui, storici e varianti di scrittura). */
const PROVINCES: [string, ...string[]][] = [
  ["AG", "Agrigento"],
  ["AL", "Alessandria"],
  ["AN", "Ancona"],
  ["AO", "Aosta", "Aoste", "Valle d'Aosta", "Vallée d'Aoste"],
  ["AR", "Arezzo"],
  ["AP", "Ascoli Piceno"],
  ["AT", "Asti"],
  ["AV", "Avellino"],
  ["BA", "Bari"],
  ["BT", "Barletta-Andria-Trani"],
  ["BL", "Belluno"],
  ["BN", "Benevento"],
  ["BG", "Bergamo"],
  ["BI", "Biella"],
  ["BO", "Bologna"],
  ["BZ", "Bolzano", "Bozen", "Südtirol", "Alto Adige"],
  ["BS", "Brescia"],
  ["BR", "Brindisi"],
  ["CA", "Cagliari", "Casteddu"],
  ["CL", "Caltanissetta"],
  ["CB", "Campobasso"],
  ["CE", "Caserta"],
  ["CT", "Catania"],
  ["CZ", "Catanzaro"],
  ["CH", "Chieti"],
  ["CO", "Como"],
  ["CS", "Cosenza"],
  ["CR", "Cremona"],
  ["KR", "Crotone"],
  ["CN", "Cuneo"],
  ["EN", "Enna"],
  ["FM", "Fermo"],
  ["FE", "Ferrara"],
  ["FI", "Firenze"],
  ["FG", "Foggia"],
  ["FC", "Forlì-Cesena", "Forlì Cesena"],
  ["FR", "Frosinone"],
  ["GE", "Genova"],
  ["GO", "Gorizia"],
  ["GR", "Grosseto"],
  ["IM", "Imperia"],
  ["IS", "Isernia"],
  ["SP", "La Spezia"],
  ["AQ", "L'Aquila"],
  ["LT", "Latina"],
  ["LE", "Lecce"],
  ["LC", "Lecco"],
  ["LI", "Livorno"],
  ["LO", "Lodi"],
  ["LU", "Lucca"],
  ["MC", "Macerata"],
  ["MN", "Mantova"],
  ["MS", "Massa-Carrara", "Massa Carrara"],
  ["MT", "Matera"],
  ["ME", "Messina"],
  ["MI", "Milano"],
  ["MO", "Modena"],
  ["MB", "Monza e della Brianza", "Monza e Brianza", "Monza"],
  ["NA", "Napoli"],
  ["NO", "Novara"],
  ["NU", "Nuoro"],
  ["OR", "Oristano"],
  ["PD", "Padova"],
  ["PA", "Palermo"],
  ["PR", "Parma"],
  ["PV", "Pavia"],
  ["PG", "Perugia"],
  ["PU", "Pesaro e Urbino", "Pesaro-Urbino", "Pesaro Urbino"],
  ["PE", "Pescara"],
  ["PC", "Piacenza"],
  ["PI", "Pisa"],
  ["PT", "Pistoia"],
  ["PN", "Pordenone"],
  ["PZ", "Potenza"],
  ["PO", "Prato"],
  ["RG", "Ragusa"],
  ["RA", "Ravenna"],
  ["RC", "Reggio Calabria", "Reggio di Calabria"],
  ["RE", "Reggio Emilia", "Reggio nell'Emilia"],
  ["RI", "Rieti"],
  ["RN", "Rimini"],
  ["RM", "Roma"],
  ["RO", "Rovigo"],
  ["SA", "Salerno"],
  ["SS", "Sassari", "Tàttari"],
  ["SV", "Savona"],
  ["SI", "Siena"],
  ["SR", "Siracusa"],
  ["SO", "Sondrio"],
  ["SU", "Sud Sardegna"],
  ["TA", "Taranto"],
  ["TE", "Teramo"],
  ["TR", "Terni"],
  ["TO", "Torino"],
  ["TP", "Trapani"],
  ["TN", "Trento", "Trient"],
  ["TV", "Treviso"],
  ["TS", "Trieste"],
  ["UD", "Udine"],
  ["VA", "Varese"],
  ["VE", "Venezia"],
  ["VB", "Verbano-Cusio-Ossola", "Verbano Cusio Ossola"],
  ["VC", "Vercelli"],
  ["VR", "Verona"],
  ["VV", "Vibo Valentia"],
  ["VI", "Vicenza"],
  ["VT", "Viterbo"],
];

/** Minuscolo, senza accenti, apostrofi e trattini come spazi, spazi singoli. */
function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’`\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PREFIX = /^(provincia autonoma di|provincia di|citta metropolitana di|libero consorzio comunale di)\s+/;
const SUFFIX = /\s+capitale$/;

const BY_NAME = new Map<string, string>();
for (const [sigla, ...names] of PROVINCES) for (const n of names) BY_NAME.set(normalizeName(n), sigla);

/** Tutte le sigle valide. */
export const PROVINCE_CODES: readonly string[] = PROVINCES.map(([s]) => s);

/**
 * Sigla della provincia dal nome dato da Photon (`county`, in mancanza `state`).
 * Il testo puo' essere bilingue ("Bolzano - Bozen", "Casteddu/Cagliari"): si prova ogni parte.
 */
export function provinceCode(county: string | null | undefined, state?: string | null): string | null {
  const lookup = (raw: string, only?: string): string | null => {
    for (const part of raw.split(/\/|\s-\s/)) {
      let n = normalizeName(part).replace(PREFIX, "");
      n = n.replace(SUFFIX, "");
      const hit = BY_NAME.get(n);
      if (hit && (!only || hit === only)) return hit;
    }
    return null;
  };
  if (county) {
    const hit = lookup(county);
    if (hit) return hit;
  }
  // la regione vale solo per la Valle d'Aosta (provincia unica); "Trentino-Alto Adige/Südtirol" non dice se TN o BZ
  return state ? lookup(state, "AO") : null;
}
