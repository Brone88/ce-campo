/**
 * Dati condivisi dalle schermate del gestore. Le chiavi di query coincidono con quelle invalidate dal canale
 * realtime (core/realtime): ["gestore","checks" | "calendar" | "bookings" | "delegations", ...].
 */
import { useCallback, useSyncExternalStore } from "react";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import type { GestoreStructureResponse } from "@cecampo/shared";
import { api } from "../../core/api";
import { useMe } from "../../core/session";

export const GK = {
  checks: ["gestore", "checks"] as const,
  bookings: ["gestore", "bookings"] as const,
  delegations: ["gestore", "delegations"] as const,
  calendar: ["gestore", "calendar"] as const,
  notices: (id: string | undefined) => ["gestore", "notices", id] as const,
  structure: (id: string | undefined) => ["gestore", "structure", id] as const,
  channels: (id: string | undefined) => ["gestore", "channels", id] as const,
  service: (id: string | undefined) => ["gestore", "service-state", id] as const,
};

/* ───────── Struttura selezionata (il gestore può averne più d'una) ───────── */

const STORAGE_KEY = "gestore.structure";
const listeners = new Set<() => void>();
let memory: string | null = null;

const read = (): string | null => {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? memory;
  } catch {
    return memory;
  }
};
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

/** La struttura su cui lavorano le schermate dell'account; di default la prima di `me.structures`. */
export function useActiveStructure() {
  const me = useMe().data;
  const structures = me?.structures ?? [];
  const stored = useSyncExternalStore(subscribe, read, () => null);
  const active = structures.find((s) => s.id === stored) ?? structures[0];
  const select = useCallback((id: string) => {
    memory = id;
    try {
      sessionStorage.setItem(STORAGE_KEY, id);
    } catch {
      /* storage non disponibile: resta in memoria */
    }
    listeners.forEach((l) => l());
  }, []);
  return { structures, active, select };
}

/** Struttura, campi e fasce della struttura selezionata. */
export function useStructureData(structureId: string | undefined) {
  return useQuery({
    queryKey: GK.structure(structureId),
    queryFn: () => api.gestore.structure(structureId),
    enabled: !!structureId,
  });
}

/** Tutte le strutture del gestore (per il calendario, che mescola i campi). */
export function useAllStructures() {
  const { structures } = useActiveStructure();
  const results = useQueries({
    queries: structures.map((s) => ({ queryKey: GK.structure(s.id), queryFn: () => api.gestore.structure(s.id) })),
  });
  const data: GestoreStructureResponse[] = results.flatMap((r) => (r.data ? [r.data] : []));
  return { data, pending: results.some((r) => r.isPending), error: results.some((r) => r.isError) };
}

/** Stato del servizio della struttura selezionata (avviso di prova): lo leggono la chat grande e la chat fissa. */
export function useServiceState() {
  const { active } = useActiveStructure();
  // Lo stato del servizio (scheda della prova) arriva insieme a cronologia e intro: la scheda non arriva dopo e non sposta niente.
  // Cambiando struttura resta il dato precedente finché arriva il nuovo, senza tornare allo stato di attesa.
  return useQuery({
    queryKey: GK.service(active?.id),
    queryFn: () => api.gestore.serviceState(active?.id),
    enabled: !!active,
    placeholderData: keepPreviousData,
    retry: 1, // la conversazione la aspetta: un solo nuovo tentativo
  });
}
