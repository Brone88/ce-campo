/**
 * Sessione e guardie delle route.
 * - `useMe()`: GET /api/me (null se anonimo). Cache su ["me"].
 * - `RequireAccess`: layout route che applica anonimo -> /accedi, ruolo sbagliato -> la home del proprio ruolo
 *   e monta il canale realtime solo per chi ha una sessione (un EventSource senza sessione si riconnetterebbe all'infinito).
 * - `useLogout()`: chiude la sessione e svuota la cache (il gestore toglie prima l'iscrizione push di questo browser).
 */
import { useCallback } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MeResponse, UserRole } from "@cecampo/shared";
import { useCopy } from "../lib/useCopy";
import { MaintenancePage } from "../components/MaintenancePage/MaintenancePage";
import { api, ApiError } from "./api";
import { useMaintenance } from "./maintenance";
import { removePushSubscriptionForLogout } from "./push";
import { RealtimeProvider } from "./realtime";

export const ME_KEY = ["me"] as const;

export const homeFor = (role: UserRole): string => (role === "gestore" ? "/gestore" : "/prenota");

export function useMe() {
  return useQuery<MeResponse | null>({
    queryKey: ME_KEY,
    queryFn: async () => {
      try {
        return await api.me.get();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    retry: false,
    staleTime: 30_000,
  });
}

/** Chiamare dopo login/registrazione/switch: la cache riparte dall'utente nuovo. */
export function useSetSession() {
  const qc = useQueryClient();
  return useCallback(
    (me: MeResponse) => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "config" });
      qc.setQueryData(ME_KEY, me);
    },
    [qc],
  );
}

/** Svuota la cache e segna l'utente come anonimo (la sessione è già chiusa sul server). */
export function useClearSession() {
  const qc = useQueryClient();
  return useCallback(() => {
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "config" });
    qc.setQueryData(ME_KEY, null);
  }, [qc]);
}

export function useLogout() {
  const clearSession = useClearSession();
  const navigate = useNavigate();
  const isGestore = useMe().data?.user?.role === "gestore";
  return useCallback(
    async (to = "/accedi") => {
      try {
        // gestore: prima della sessione si toglie l'iscrizione push (sul server e nel browser), con un tempo massimo
        if (isGestore) await removePushSubscriptionForLogout();
        await api.auth.logout();
      } finally {
        clearSession();
        navigate(to, { replace: true });
      }
    },
    [clearSession, navigate, isGestore],
  );
}

export type Access = "guest" | "any" | "player" | "gestore";

export function Waiting() {
  const t = useCopy();
  return (
    <p role="status" aria-live="polite" style={{ padding: "var(--gutter)" }}>
      {t("common.loading")}
    </p>
  );
}

/** Layout route: `guest` = solo anonimi, `any` = qualsiasi utente autenticato, altrimenti il ruolo richiesto. */
export function RequireAccess({ access }: { access: Access }) {
  const me = useMe();
  const maintenance = useMaintenance();
  const location = useLocation();
  const user = me.data?.user;
  // resolver: con un utente del ruolo si aspetta anche lo stato della manutenzione, mai l'app per un istante prima della pagina
  if (me.isPending || (user && access !== "guest" && maintenance.pending)) return <Waiting />;

  if (access === "guest") return user ? <Navigate to={homeFor(user.role)} replace /> : <Outlet />;
  if (!user) {
    const from = location.pathname + location.search;
    return <Navigate to="/accedi" replace state={{ from }} />;
  }
  if (access !== "any" && user.role !== access) return <Navigate to={homeFor(user.role)} replace />;
  // manutenzione del ruolo (Trello #130): la pagina prende il posto dell'app e del canale realtime
  if (maintenance[user.role]) return <MaintenancePage role={user.role} />;
  return (
    <RealtimeProvider>
      <Outlet />
    </RealtimeProvider>
  );
}
