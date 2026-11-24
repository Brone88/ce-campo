import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ActionButton } from "../components/ActionButton/ActionButton";
import { InfoTip } from "../components/InfoTip/InfoTip";
import { cx } from "../lib/cx";
import { useCopy } from "../lib/useCopy";
import styles from "./ui.module.css";

export { styles as ui };

export function Heading({ eyebrow, title, lede, badge, actions }: { eyebrow?: string; title: string; lede?: string; badge?: ReactNode; actions?: ReactNode }) {
  return (
    <header className={styles.heading}>
      {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
      <h1 className={styles.title}>{title}</h1>
      {lede && <p className={styles.lede}>{lede}</p>}
      {badge}
      {actions && <div className={styles.headingActions}>{actions}</div>}
    </header>
  );
}

export function Card({ title, info, children }: { title?: string; info?: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.card}>
      {title && (
        <h2 className={styles.cardTitle}>
          {title}
          {info && <InfoTip title={title}>{info}</InfoTip>}
        </h2>
      )}
      {children}
    </section>
  );
}

type Tone = "default" | "ok" | "warn" | "bad" | "muted";
const TONE: Record<Tone, string | undefined> = { default: undefined, ok: styles.badgeOk, warn: styles.badgeWarn, bad: styles.badgeBad, muted: styles.badgeMuted };

export function Badge({ tone = "default", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cx(styles.badge, TONE[tone])}>{children}</span>;
}

export function Stat({ label, value, unit, foot }: { label: string; value: ReactNode; unit?: string; foot?: string }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <strong className={styles.statValue}>{value}</strong>
      {unit && <span className={styles.statUnit}>{unit}</span>}
      {foot && <span className={styles.statFoot}>{foot}</span>}
    </div>
  );
}

export function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.line}>
      <span>{label}</span>
      <b>{children}</b>
    </div>
  );
}

export interface TabDef {
  id: string;
  label: string;
  to: string;
}

export function Tabs({ tabs, current, label }: { tabs: TabDef[]; current: string; label: string }) {
  return (
    <nav className={styles.segments} aria-label={label}>
      {tabs.map((tab) => (
        <Link key={tab.id} to={tab.to} className={cx(styles.segment, tab.id === current && styles.segmentOn)} aria-current={tab.id === current ? "page" : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

export function Loading() {
  const t = useCopy();
  return (
    <p role="status" className={styles.small}>
      {t("adm.loading")}
    </p>
  );
}

export function LoadError({ onRetry }: { onRetry?: () => void }) {
  const t = useCopy();
  return (
    <div className={styles.errorBox} role="alert">
      <p>{t("adm.loadError")}</p>
      {onRetry && (
        <ActionButton variant="tertiary" size="xs" onClick={onRetry}>
          {t("adm.retry")}
        </ActionButton>
      )}
    </div>
  );
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <p className={styles.errorBox} role="alert">
      {children}
    </p>
  );
}
