import { Icon } from "../Icon/Icon";
import styles from "./BottomNav.module.css";
import { useLogout } from "../../core/session";
import { useCopy } from "../../lib/useCopy";

/** «Esci» in fondo alla barra laterale del gestore desktop (da 1024px; sotto, il CSS la nasconde), sotto la card del piano: uscita immediata, come nella pagina Account. */
export function SidebarLogout() {
  const t = useCopy();
  const logout = useLogout();
  return (
    <button type="button" className={styles.logout} onClick={() => void logout()}>
      <span className={styles.icon}>
        <Icon name="logout" />
      </span>
      {t("account.logout")}
    </button>
  );
}
