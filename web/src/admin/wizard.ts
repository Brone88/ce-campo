import type { AdminStructureCreate, AdminStructurePatch } from "@cecampo/shared";
import { adminApi, type AdminStructureDetail, type Checklist } from "./api";
import { centsToEuros, eurosToCents, minutesToTime, timeToMinutes } from "./format";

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
  street: string;
  city: string;
  postalCode: string;
  fields: WizardField[];
  contactName: string;
  phone: string;
  /** Numero già salvato, mascherato dal server: si mostra ma non si rimanda. */
  phoneMasked: string;
  /** Vero dopo una modifica del recapito: solo allora il numero viene (ri)scritto sul server. */
  phoneDirty: boolean;
  authorized: boolean;
  from: string;
  to: string;
  windowsTouched: boolean;
  hours: string;
  /** Id dei campi rimossi dal wizard dopo essere stati salvati. */
  removed: string[];
}

export const initialState = (): WizardState => ({
  name: "",
  street: "",
  city: "",
  postalCode: "",
  fields: [{ name: "", footballType: 7, environment: "", price: "" }],
  contactName: "",
  phone: "",
  phoneMasked: "",
  phoneDirty: false,
  authorized: false,
  from: "09:00",
  to: "19:00",
  windowsTouched: false,
  hours: "24",
  removed: [],
});

const orNull = (v: string) => (v.trim() === "" ? null : v.trim());

/** Stato del wizard a partire da una bozza esistente (ripresa dalla scheda). */
export function fromDetail(d: AdminStructureDetail): WizardState {
  const s = d.structure;
  const monday = d.callWindows.windows.filter((w) => w.dayOfWeek === 1).sort((a, b) => a.startMinute - b.startMinute)[0];
  return {
    ...initialState(),
    id: s.id,
    version: s.version,
    name: s.name,
    street: s.street ?? "",
    city: s.city ?? "",
    postalCode: s.postalCode ?? "",
    fields: d.fields.length
      ? d.fields.map((f) => ({ id: f.id, name: f.name, footballType: f.footballType, environment: f.environment, price: centsToEuros(f.price90Cents) }))
      : [{ name: "", footballType: 7, environment: "", price: "" }],
    contactName: s.contactName ?? "",
    phoneMasked: s.contactPhone ?? "",
    authorized: Boolean(s.operationalAuthorizationAt),
    from: monday ? minutesToTime(monday.startMinute) : "09:00",
    to: monday ? minutesToTime(monday.endMinute) : "19:00",
    hours: s.cancellationFreeWindowMinutes == null ? "24" : String(s.cancellationFreeWindowMinutes / 60),
  };
}

export const fieldIsValid = (f: WizardField) => f.name.trim() !== "" && f.environment !== "" && Number.isFinite(eurosToCents(f.price));

/** Corpo anagrafico comune a creazione e modifica; i valori non validi diventano null. */
function structureBody(s: WizardState): AdminStructurePatch {
  const hours = Number(s.hours);
  return {
    name: s.name.trim(),
    street: orNull(s.street),
    city: orNull(s.city),
    postalCode: /^\d{5}$/.test(s.postalCode.trim()) ? s.postalCode.trim() : null,
    contactName: orNull(s.contactName),
    ...(s.id && !s.phoneDirty ? {} : { contactPhoneE164: orNull(s.phone) }),
    operationalAuthorization: s.authorized,
    cancellationFreeWindowMinutes: s.hours !== "" && Number.isInteger(hours) && hours >= 0 ? hours * 60 : null,
  };
}

/**
 * Salva sul server quanto compilato: crea la struttura in Bozza (o la aggiorna con `version`),
 * poi i campi e, se il passo Reperibilità è stato toccato, le fasce di chiamata (lun-ven).
 * Restituisce lo stato aggiornato con gli id assegnati dal server.
 */
export async function persist(state: WizardState, preserveExceptions: AdminStructureDetail["callWindows"]["exceptions"] = []): Promise<{ state: WizardState; checklist: Checklist }> {
  let id = state.id;
  let version = state.version;
  let checklist: Checklist;
  if (!id) {
    const r = await adminApi.createStructure(structureBody(state) as AdminStructureCreate);
    id = r.structure.id;
    version = r.structure.version;
    checklist = r.checklist;
  } else {
    const r = await adminApi.updateStructure(id, { ...structureBody(state), version });
    version = r.structure.version;
    checklist = r.checklist;
  }

  const fields: WizardField[] = [];
  // prima i campi rimossi: il nome di un campo disattivato resta riservato, ma non confligge con la sua stessa riga
  for (const fid of state.removed) await adminApi.deactivateField(fid);
  for (const f of state.fields) {
    if (!fieldIsValid(f)) {
      fields.push(f);
      continue;
    }
    const body = { name: f.name.trim(), footballType: f.footballType as 5, environment: f.environment as "indoor", price90Cents: eurosToCents(f.price) };
    const saved = f.id ? await adminApi.updateField(f.id, body) : await adminApi.addField(id, body);
    fields.push({ ...f, id: saved.field.id });
  }

  const from = timeToMinutes(state.from);
  const to = timeToMinutes(state.to);
  if (state.windowsTouched && from >= 0 && to > from) {
    await adminApi.setCallWindows(id, {
      windows: [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startMinute: from, endMinute: to })),
      exceptions: preserveExceptions.map((e) => ({ date: e.date, startMinute: e.startMinute, endMinute: e.endMinute, enabled: e.enabled })),
    });
  }
  return { state: { ...state, id, version, fields, removed: [], phoneDirty: false, phoneMasked: state.phoneDirty ? "" : state.phoneMasked }, checklist };
}
