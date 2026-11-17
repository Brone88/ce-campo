import { FieldVisual } from "../../components/FieldVisual/FieldVisual";

/** Testa della riga di una struttura nelle liste di ricerca: il visual del formato cercato con il numero d'ordine; senza formato, il numero di sempre. */
export function rowLead(footballType: number | null | undefined, photoUrl: string | null, index: number) {
  if (footballType == null) return { indicator: String(index + 1).padStart(2, "0") };
  return { dense: true, visual: <FieldVisual variant="list" footballType={footballType} photoUrl={photoUrl} order={index + 1} /> };
}
