import { useQuery } from "@tanstack/react-query";
import { Bell as SharedBell } from "../../components/Bell/Bell";
import { api } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { GK } from "./hooks";

/** Campanella del gestore: il pallino è acceso finché c'è almeno una verifica in attesa. */
export function Bell() {
  const t = useCopy();
  const checks = useQuery({ queryKey: GK.checks, queryFn: async () => (await api.gestore.checks()).checks });
  return <SharedBell to="/gestore/notifiche" label={t("gestore.notifiche.title")} on={(checks.data ?? []).length > 0} />;
}
