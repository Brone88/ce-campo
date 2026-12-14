import { ActionButton } from "../components/ActionButton/ActionButton";
import type { ReactNode } from "react";
import { NavLink, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Icon } from "../components/Icon/Icon";
import { useBrand } from "../config/ConfigProvider";
import { cx } from "../lib/cx";
import { useCopy } from "../lib/useCopy";
import { adminApi } from "./api";
import { useAdminSession } from "./session";
import { Card, ErrorBox, Loading, ui } from "./ui";
import styles from "./AdminLayout.module.css";

/** Cornice centrata per l'accesso (nessuna navigazione). */
export function AdminCentered({ children }: { children: ReactNode }) {
  return <main className={styles.centered}>{children}</main>;
}

/** Cornice dell'area admin con guardia di sessione: senza sessione porta a /admin/accesso. */
export function AdminLayout({ children }: { children: ReactNode }) {
  const t = useCopy();
  const { serviceName } = useBrand();
  const session = useAdminSession();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();

  if (session.isPending) {
    return (
      <AdminCentered>
        <Loading />
      </AdminCentered>
    );
  }
  if (session.unauthenticated) return <Navigate to="/admin/accesso" replace state={{ from: location.pathname + location.search }} />;
  if (session.forbidden) {
    return (
      <AdminCentered>
        <Card title={t("adm.forbidden")}>
          <p>{t("adm.forbiddenBody")}</p>
          <div className={ui.actions}>
            <ActionButton variant="tertiary" size="xs" to="/admin/accesso">
              {t("adm.toLogin")}
            </ActionButton>
          </div>
        </Card>
      </AdminCentered>
    );
  }
  if (session.failed) {
    return (
      <AdminCentered>
        <ErrorBox>{t("adm.loadError")}</ErrorBox>
      </AdminCentered>
    );
  }

  const logout = async () => {
    try {
      await adminApi.logout();
    } finally {
      qc.removeQueries({ queryKey: ["admin"] });
      navigate("/admin/accesso", { replace: true });
    }
  };
  const link = ({ isActive }: { isActive: boolean }) => cx(styles.link, isActive && styles.current);

  return (
    <div className={styles.shell}>
      <aside className={styles.side}>
        <span className={styles.brand} title={serviceName}>
          {t("adm.area")}
        </span>
        <nav className={styles.nav} aria-label={t("adm.nav.label")}>
          <NavLink to="/admin" end className={link}>
            <span className={styles.linkIcon}>
              <Icon name="building" />
            </span>
            {t("adm.nav.structures")}
          </NavLink>
          <NavLink to="/admin/giocatori" className={link}>
            <span className={styles.linkIcon}>
              <Icon name="account" />
            </span>
            {t("adm.nav.players")}
          </NavLink>
          <NavLink to="/admin/report" className={link}>
            <span className={styles.linkIcon}>
              <Icon name="chart" />
            </span>
            {t("adm.nav.report")}
          </NavLink>
          <NavLink to="/admin/impostazioni" className={link}>
            <span className={styles.linkIcon}>
              <Icon name="settings" />
            </span>
            {t("adm.nav.settings")}
          </NavLink>
        </nav>
        <button type="button" className={styles.logout} onClick={logout}>
          {t("adm.nav.logout")}
        </button>
        <p className={styles.who}>{session.email}</p>
      </aside>
      <main className={styles.main}>
        <div className={styles.inner}>{children}</div>
      </main>
    </div>
  );
}
