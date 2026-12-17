import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { cap, periodOf } from "../../core/format";
import { Icon } from "../Icon/Icon";
import styles from "./NoticeList.module.css";

export interface Notice {
  id: string;
  text: string;
  /** Assente o null = tutta la struttura. */
  fieldName?: string | null;
  /** Periodo del problema (ISO): se c'è, apre il prefisso in grassetto. */
  startsAt?: string | null;
  endsAt?: string | null;
}

interface NoticeListProps {
  notices: Notice[];
  /** Oltre il massimo: una riga «+N altri avvisi». */
  max?: number;
  /** Ogni avviso su al più due righe. */
  clamp?: boolean;
  /** Porta il proprio riempimento: solo fuori da un contenitore già riempito. */
  boxed?: boolean;
  /** Id del titolo che già nomina l'elenco: sostituisce l'etichetta, così non si annuncia due volte. */
  labelledBy?: string;
}

const prefixOf = (n: Notice): string => {
  const parts = [cap(periodOf(n.startsAt, n.endsAt)), n.fieldName].filter(Boolean);
  return parts.length ? `${parts.join(" · ")}: ` : "";
};

/** Avvisi attivi della struttura o di un campo: l'ordine è già deciso da chi li passa (core/notices). */
export function NoticeList({ notices, max, clamp, boxed, labelledBy }: NoticeListProps) {
  const t = useCopy();
  if (notices.length === 0) return null;
  const shown = max !== undefined ? notices.slice(0, max) : notices;
  const more = notices.length - shown.length;
  return (
    <ul className={cx(styles.list, clamp && styles.clamp, boxed && styles.boxed)} {...(labelledBy ? { "aria-labelledby": labelledBy } : { "aria-label": t("player.notice.label") })}>
      {shown.map((n) => (
        <li key={n.id} className={styles.item}>
          <span className={styles.icon}>
            <Icon name="info" />
          </span>
          {prefixOf(n) && <strong className={styles.field}>{prefixOf(n)}</strong>}
          {n.text}
        </li>
      ))}
      {more > 0 && <li className={styles.more}>{more === 1 ? t("player.notice.moreOne") : t("player.notice.more", { n: more })}</li>}
    </ul>
  );
}
