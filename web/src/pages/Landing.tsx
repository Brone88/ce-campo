import { Navigate, useSearchParams } from "react-router-dom";
import { DELETION_CANCELLED_STATE } from "../components/AccountDeletion/AccountDeletion";
import { homeFor, useMe } from "../core/session";

/** «/»: porta alla home del proprio ruolo; dopo Google porta anche l'avviso di richiesta annullata. */
export function Landing() {
  const [params] = useSearchParams();
  const me = useMe();
  const cancelled = params.get("notice") === "deletion_cancelled";
  if (!cancelled) return <Navigate to="/prenota" replace />;
  if (me.isPending) return null;
  const user = me.data?.user;
  return <Navigate to={user ? homeFor(user.role) : "/accedi"} replace state={user ? DELETION_CANCELLED_STATE : undefined} />;
}
