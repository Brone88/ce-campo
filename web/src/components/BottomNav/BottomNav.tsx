import { useEffect, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { registerNavFrame } from "./navFrame";
import type { CopyKey } from "../../copy/it";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { Icon, type IconName } from "../Icon/Icon";
import styles from "./BottomNav.module.css";
import { SidebarLogout } from "./SidebarLogout";

interface NavItem {
  to: string;
  label: CopyKey;
  icon: IconName;
  end?: boolean;
  /** Altri percorsi su cui la voce risulta attiva. */
  also?: string;
}

const ITEMS: Record<"player" | "gestore", NavItem[]> = {
  player: [
    { to: "/prenota", label: "nav.player.book", icon: "plus" },
    { to: "/storico", label: "nav.player.history", icon: "calendar" },
    { to: "/account", label: "nav.player.account", icon: "account" },
  ],
  gestore: [
    { to: "/gestore", label: "nav.gestore.chat", icon: "chat", end: true },
    { to: "/gestore/calendario", label: "nav.gestore.calendar", icon: "calendar", also: "/gestore/notifiche" },
    { to: "/gestore/account", label: "nav.gestore.account", icon: "account" },
  ],
};

/** «Navigazione mobile · persistente». */
/** `hideChat`: con la chat fissa del gestore la voce «Chat» non c'è (la chat è sempre a destra). */
/** `footer`: in fondo alla barra laterale del gestore (card del piano), sopra «Esci» (#142), che c'è su ogni pagina del gestore. */
export function BottomNav({ variant, hideChat = false, footer }: { variant: "player" | "gestore"; hideChat?: boolean; footer?: ReactNode }) {
  const t = useCopy();
  const { pathname } = useLocation();
  // la navigazione del gestore è montata: da qui il dialog in diretta delle verifiche può aprirsi (una sola fonte, per ogni pagina)
  useEffect(() => (variant === "gestore" ? registerNavFrame() : undefined), [variant]);
  return (
    <nav className={cx(styles.nav, variant === "gestore" && styles.gestore)}>
      {ITEMS[variant].filter((item) => !(hideChat && item.to === "/gestore")).map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => cx(styles.item, (isActive || (!!item.also && pathname.startsWith(item.also))) && styles.active)}>
          <span className={styles.icon}>
            <Icon name={item.icon} />
          </span>
          <span className={styles.label}>{t(item.label)}</span>
        </NavLink>
      ))}
      {variant === "gestore" && (
        <div className={styles.footer}>
          {footer}
          <SidebarLogout />
        </div>
      )}
    </nav>
  );
}
