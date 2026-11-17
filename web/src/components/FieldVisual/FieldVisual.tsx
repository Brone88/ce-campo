import { useState } from "react";
import { apiUrl } from "../../core/api";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import { PitchIcon } from "./PitchIcon";
import styles from "./FieldVisual.module.css";

interface FieldVisualProps {
  footballType: number;
  /** Percorso del server (`/api/fields/…`), URL assoluto o `blob:` dell'anteprima. */
  photoUrl?: string | null;
  variant: "row" | "preview" | "card" | "list";
  /** Solo `row`: marca il campo preferito per il suo formato. */
  preferred?: boolean;
  /** Solo `list`: posizione di preferenza, come badge sul visual. */
  order?: number;
  className?: string;
}

const resolve = (url: string): string => (url.startsWith("/") ? apiUrl(url) : url);

/** Visual del campo: la foto, o il segnaposto colorato per formato con «N vs N». */
export function FieldVisual({ footballType, photoUrl, variant, preferred, order, className }: FieldVisualProps) {
  const t = useCopy();
  const [failed, setFailed] = useState<string | null>(null);
  const showPhoto = !!photoUrl && failed !== photoUrl;
  const label = t("gestore.fields.versus", { n: footballType });
  const cls = cx(styles.visual, styles[variant], styles[`f${footballType}`], className);

  return (
    <span className={cls} data-football-type={footballType}>
      {showPhoto ? (
        <img className={styles.photo} src={resolve(photoUrl)} alt="" onError={() => setFailed(photoUrl)} />
      ) : variant === "preview" ? (
        <span className={styles.pair}>
          <PitchIcon className={styles.pitch} />
          <span className={styles.label}>{label}</span>
        </span>
      ) : (
        <>
          <PitchIcon className={styles.pitch} />
          <span className={styles.label} aria-hidden="true">
            {label}
          </span>
        </>
      )}
      {order != null && variant === "list" && (
        <span className={styles.order} aria-hidden="true">
          {String(order).padStart(2, "0")}
        </span>
      )}
      {preferred && variant === "row" && (
        <span className={styles.badge} role="img" aria-label={t("gestore.fields.preferredBadge")} title={t("gestore.fields.preferredBadge")}>
          <span className={styles.badgeIcon}>
            <Icon name="star" />
          </span>
        </span>
      )}
    </span>
  );
}
