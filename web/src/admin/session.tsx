import { useQuery } from "@tanstack/react-query";
import { adminApi, errorInfo } from "./api";

/** Sessione admin (GET /admin/api/auth/me): 401 = non autenticato, 403 = utente senza permessi admin. */
export function useAdminSession() {
  const q = useQuery({
    queryKey: ["admin", "me"],
    queryFn: () => adminApi.me(),
    retry: false,
    staleTime: 60_000,
  });
  const status = q.error ? errorInfo(q.error).status : 0;
  return {
    ...q,
    email: q.data?.email,
    unauthenticated: status === 401,
    forbidden: status === 403,
    failed: Boolean(q.error) && status !== 401 && status !== 403,
  };
}
