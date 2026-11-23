import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import ledger from "../../assets/ledger.webp";
import page from "../../pages/Page.module.css";
import styles from "./ChatEmptyState.module.css";

interface ChatEmptyStateProps {
  /** `false`: niente stato vuoto, resta solo il titolo di pagina per gli screen reader. */
  visible: boolean;
  eyebrow: string;
  title: string;
  lede: string;
  /** Solo sul blocco visibile: il titolo nascosto è fuori dal flusso e non porta spaziature. */
  className?: string;
}

/** Stato vuoto della chat (giocatore #83, gestore #84): libro mastro, occhiello, titolo e sottotitolo centrati. La pagina ha sempre un solo h1. */
export function ChatEmptyState({ visible, eyebrow, title, lede, className }: ChatEmptyStateProps) {
  const t = useCopy();
  if (!visible) return <h1 className={styles.srOnly}>{t("chat.heading")}</h1>;
  return (
    <section className={cx(styles.empty, className)} data-fill>
      <img className={styles.illustration} src={ledger} alt="" />
      <p className={styles.eyebrow}>{eyebrow}</p>
      <h1 className={cx(page.title, styles.title)}>{title}</h1>
      <p className={cx(page.lede, styles.lede)}>{lede}</p>
    </section>
  );
}
