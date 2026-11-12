import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Icon } from "../../components/Icon/Icon";
import { api } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import styles from "./Bell.module.css";
import { GK } from "./hooks";

/** Campanella dell'intestazione: il pallino è acceso finché c'è almeno una verifica in attesa. */
export function Bell() {
  const t = useCopy();
  const checks = useQuery({ queryKey: GK.checks, queryFn: async () => (await api.gestore.checks()).checks });
  const pending = (checks.data ?? []).length > 0;
  return (
    <NavLink to="/gestore/notifiche" className={styles.bell} aria-label={t("gestore.notifiche.title")}>
      <Icon name="bell" />
      {pending && <span className={styles.dot} data-testid="bell-dot" aria-hidden="true" />}
    </NavLink>
  );
}
