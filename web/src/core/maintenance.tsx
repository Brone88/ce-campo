/**
 * Manutenzione per ruolo (Trello #130): `GET /api/status` (pubblico) dice quale ruolo e' fermo. La pagina di manutenzione
 * sostituisce l'app (RequireAccess) e la registrazione; un 503 `maintenance` da qualunque chiamata riallinea subito lo stato.
 */
import type { ReactNode } from "react";
import { MutationCache, QueryCache, QueryClient, useQuery } from "@tanstack/react-query";
import type { MaintenanceStatus } from "@cecampo/shared";
import { MaintenancePage } from "../components/MaintenancePage/MaintenancePage";
import { api, ApiError } from "./api";
import { Waiting } from "./session";

export const STATUS_KEY = ["status"] as const;
const OFF: MaintenanceStatus = { player: false, gestore: false };

/**
 * Stato della manutenzione e `pending` finche' la prima lettura non e' arrivata: chi disegna l'app aspetta il `pending`
 * (niente app visibile per un istante prima della pagina). Un errore di lettura tiene l'ultimo stato noto; se non ce n'e'
 * uno, nessuna manutenzione. Si riallinea ogni 30 secondi.
 */
export function useMaintenance(): MaintenanceStatus & { pending: boolean } {
  const q = useQuery<MaintenanceStatus>({
    queryKey: STATUS_KEY,
    queryFn: () => api.status.get(),
    refetchInterval: 30_000,
    retry: false,
  });
  return { ...(q.data ?? OFF), pending: q.isPending && q.fetchStatus === "fetching" };
}

export const isMaintenanceError = (e: unknown): boolean => e instanceof ApiError && e.status === 503 && e.code === "maintenance";

/** QueryClient dell'app: un 503 `maintenance` (query o mutazione) rilegge subito lo stato, e la pagina compare. */
export function createAppQueryClient(): QueryClient {
  const onError = (e: unknown) => {
    if (isMaintenanceError(e)) void client.invalidateQueries({ queryKey: STATUS_KEY });
  };
  const client: QueryClient = new QueryClient({ queryCache: new QueryCache({ onError }), mutationCache: new MutationCache({ onError }) });
  return client;
}

/** Registrazione (anonima): in manutenzione del ruolo compare la pagina di manutenzione al posto del modulo. */
export function UnlessMaintenance({ role, children }: { role: "player" | "gestore"; children: ReactNode }) {
  const maintenance = useMaintenance();
  if (maintenance.pending) return <Waiting />;
  return maintenance[role] ? <MaintenancePage role={role} /> : children;
}
