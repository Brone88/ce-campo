import { AppHeader } from "../AppHeader/AppHeader";
import { Screen } from "../Screen/Screen";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import page from "../../pages/Page.module.css";
import styles from "./MaintenancePage.module.css";

interface MaintenancePageProps {
  role: "player" | "gestore";
}

/** Manutenzione del ruolo (Trello #130): al posto dell'app o del portale, senza azioni. Si riapre da sola quando lo stato torna libero. */
export function MaintenancePage({ role }: MaintenancePageProps) {
  const t = useCopy();
  return (
    <Screen header={<AppHeader variant={role} />} className={role === "gestore" ? styles.gestoreScreen : undefined}>
      <section className={styles.maintenance} data-fill role="status">
        <svg className={styles.illustration} viewBox="0 0 160 160" aria-hidden="true" focusable="false">
          <ellipse cx="80" cy="155" rx="34" ry="4" fill="var(--color-rule)" />
          <circle cx="80" cy="114" r="40" fill="var(--color-surface)" />
          <g fill="var(--color-primary)">
            <path d="M80 101l12.4 9-4.8 14.5H72.4L67.6 110z" />
            <path d="M80 87l7.2-4.2 3.2-7.4H69.6l3.2 7.4z" />
            <path d="M105.7 105.7l6.2 5.5 8 .7-6.4-19.7-6.1 5.3z" />
            <path d="M95.9 135.8l8.3-.8 6.9 4.2-16.8 12.1-1.8-7.8z" />
            <path d="M64.1 135.8l-8.3-.8-6.9 4.2 16.8 12.1 1.8-7.8z" />
            <path d="M54.3 105.7l-6.2 5.5-8 .7 6.4-19.7 6.1 5.3z" />
          </g>
          <path d="M80 101V87M92.4 110l13.3-4.3M87.6 124.5l8.3 11.3M72.4 124.5l-8.3 11.3M67.6 110l-13.3-4.3" fill="none" stroke="var(--color-primary)" strokeWidth="2" strokeLinecap="round" />
          <circle cx="80" cy="114" r="40" fill="none" stroke="var(--color-primary)" strokeWidth="3" />
          <g transform="rotate(-8 80 78) translate(0 2)">
            <ellipse cx="80" cy="73" rx="30" ry="7" fill="var(--color-conflict-text)" />
            <path d="M62 72L74 24q6-5 12 0l12 48q-18 6-36 0z" fill="var(--color-conflict-rule)" />
            <g fill="var(--color-surface)">
              <path d="M70.2 38q9.8 2.5 19.6 0l2.4 10q-12.2 3-24.4 0z" />
              <path d="M65.8 56q14.2 3 28.4 0l1.9 8q-16.1 3.5-32.2 0z" />
            </g>
          </g>
        </svg>
        <h1 className={cx(page.title, styles.title)}>{t(`maintenance.${role}.title`)}</h1>
        <p className={cx(page.lede, styles.lede)}>{t(`maintenance.${role}.body`)}</p>
      </section>
    </Screen>
  );
}
