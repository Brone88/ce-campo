import type { AdminStructureCreate, AdminStructurePatch } from "@cecampo/shared";
import { addressParts, emptyAddress, type AddressValue } from "../components/AddressCombobox/AddressCombobox";
import { adminApi } from "./api";
import { eurosToCents, timeToMinutes } from "./format";

export interface WizardField {
  /** Presente quando il campo esiste già sul server. */
  id?: string;
  name: string;
  footballType: number;
  environment: "" | "indoor" | "outdoor";
  price: string;
}

export interface WizardState {
  id?: string;
  version?: number;
  name: string;
  /** Via e civico scelti dall'elenco; da lì arrivano anche coordinate e provincia. */
  address: AddressValue;
  city: string;
  postalCode: string;
  province: string;
  fields: WizardField[];
  from: string;
  to: string;
  hours: string;
  /** Id dei campi rimossi dal wizard dopo essere stati salvati. */
  removed: string[];
}

export const initialState = (): WizardState => ({
  name: "",
  address: emptyAddress,
  city: "",
  postalCode: "",
  province: "",
  fields: [{ name: "", footballType: 7, environment: "", price: "" }],
  from: "09:00",
  to: "19:00",
  hours: "24",
  removed: [],
});

const orNull = (v: string) => (v.trim() === "" ? null : v.trim());

export const fieldIsValid = (f: WizardField) => f.name.trim() !== "" && f.environment !== "" && Number.isFinite(eurosToCents(f.price));

/** Corpo anagrafico comune a creazione e modifica; i valori non validi diventano null. */
function structureBody(s: WizardState): AdminStructurePatch {
  const hours = Number(s.hours);
  // l'indirizzo viaggia solo se scelto dall'elenco: con lui vanno le coordinate
  const parts = addressParts(s.address);
  return {
    name: s.name.trim(),
    ...(parts
      ? {
          street: parts.street,
          streetNumber: parts.streetNumber,
          city: orNull(s.city),
          province: orNull(s.province),
          postalCode: /^\d{5}$/.test(s.postalCode.trim()) ? s.postalCode.trim() : null,
          lat: parts.lat,
          lng: parts.lng,
        }
      : {}),
    cancellationFreeWindowMinutes: s.hours !== "" && Number.isInteger(hours) && hours >= 0 ? hours * 60 : null,
  };
}

/**
 * Salva sul server quanto compilato: crea la struttura in Bozza (o, se `id` c'è già, la aggiorna con `version`),
 * poi i campi e la fascia di chiamata (lun-ven). Restituisce lo stato aggiornato con gli id assegnati dal server,
 * così un nuovo tentativo dopo un errore aggiorna la stessa struttura invece di crearne un'altra.
 */
export async function persist(state: WizardState, onProgress?: (partial: WizardState) => void): Promise<WizardState> {
  let id = state.id;
  let version = state.version;
  if (!id) {
    const r = await adminApi.createStructure(structureBody(state) as AdminStructureCreate);
    id = r.structure.id;
    version = r.structure.version;
  } else {
    const r = await adminApi.updateStructure(id, { ...structureBody(state), version });
    version = r.structure.version;
  }
  // l'id è già noto: se un passo successivo fallisce, il chiamante lo conserva per il nuovo tentativo
  state = { ...state, id, version };
  onProgress?.(state);

  const fields: WizardField[] = [...state.fields];
  // prima i campi rimossi: il nome di un campo disattivato resta riservato, ma non confligge con la sua stessa riga
  for (const fid of state.removed) await adminApi.deactivateField(fid);
  for (const [i, f] of state.fields.entries()) {
    if (!fieldIsValid(f)) continue;
    const body = { name: f.name.trim(), footballType: f.footballType as 5, environment: f.environment as "indoor", price90Cents: eurosToCents(f.price) };
    const saved = f.id ? await adminApi.updateField(f.id, body) : await adminApi.addField(id, body);
    fields[i] = { ...f, id: saved.field.id };
    // i campi già creati restano agganciati allo stato anche se un passo successivo fallisce
    onProgress?.({ ...state, fields: [...fields] });
  }

  const from = timeToMinutes(state.from);
  const to = timeToMinutes(state.to);
  if (from >= 0 && to > from) {
    await adminApi.setCallWindows(id, {
      windows: [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startMinute: from, endMinute: to })),
      exceptions: [],
    });
  }
  return { ...state, fields, removed: [] };
}
