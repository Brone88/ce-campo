import type { PinnedData } from "./useBookingGroups";

/**
 * L'identità della pratica per tutta la sua vita: la prenotazione nata da una ricerca ha la chiave della ricerca, così la sua
 * barra si aggiorna (stessa barra, stessa apertura) invece di sparire e ricomparire.
 */
export const practiceKey = (p: PinnedData): string => (p.kind === "booking" && p.booking.searchId ? `search:${p.booking.searchId}` : p.kind === "search" ? `search:${p.id}` : p.group);
