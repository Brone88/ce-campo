import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { StructureProfile } from "@cecampo/shared";
import { api } from "./api";

/** Profili di strutture del giocatore, per nome. `ready` = l'elenco è arrivato almeno una volta: un aggiornamento fallito tiene l'ultimo elenco buono (il profilo scelto non sparisce). */
export function useProfiles() {
  const query = useQuery({ queryKey: ["me", "profiles"], queryFn: () => api.me.profiles.list() });
  const profiles = useMemo<StructureProfile[]>(
    () => [...(query.data?.profiles ?? [])].sort((a, b) => a.name.localeCompare(b.name, "it")),
    [query.data],
  );
  return { query, profiles, ready: query.data !== undefined };
}
