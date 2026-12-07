import type { ReactNode } from "react";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Icon } from "../../components/Icon/Icon";
import { useCopy } from "../../lib/useCopy";
import styles from "./SelectionBar.module.css";

interface SelectionBarProps {
  /** Righe del riepilogo della selezione: giorni interi, tratto continuo o durata. */
  lines: string[];
  openId: string;
  canOpen: boolean;
  opening: boolean;
  onOpen: () => void;
  canClose: boolean;
  onClose: () => void;
  canExternal: boolean;
  onExternal: () => void;
  /** Con una pagina di dettaglio (la selezione è un solo evento) «Visualizza» prende il posto di «Registra occupazione esterna». */
  viewHref: string | null;
  onClear: () => void;
}

/** Barra della selezione del Calendario del gestore (#123): riepilogo e azioni. Compare solo con una selezione. */
export function SelectionBar({ lines, openId, canOpen, opening, onOpen, canClose, onClose, canExternal, onExternal, viewHref, onClear }: SelectionBarProps): ReactNode {
  const t = useCopy();
  return (
    <div className={styles.selBar} role="region" aria-label={t("calendar.selection.label")}>
      <div className={styles.selHead}>
        <p className={styles.selText} role="status">
          {lines.map((line) => (
            <span key={line} className={styles.selLine}>
              {line}
            </span>
          ))}
        </p>
        <button type="button" className={styles.selClear} aria-label={t("action.annulla-selezione")} onClick={onClear}>
          <span className={styles.selClearIcon}>
            <Icon name="close" />
          </span>
        </button>
      </div>
      <div className={styles.selActions}>
        <ActionButton id={openId} size="sm" block disabled={!canOpen || opening} onClick={onOpen}>
          {t("action.segna-aperto")}
        </ActionButton>
        <ActionButton size="sm" block variant="secondary" disabled={!canClose} onClick={onClose}>
          {t("action.segna-chiuso")}
        </ActionButton>
      </div>
      {viewHref ? (
        <ActionButton size="sm" block variant="secondary" to={viewHref}>
          {t("action.visualizza")}
        </ActionButton>
      ) : (
        <ActionButton size="sm" block variant="secondary" disabled={!canExternal} onClick={onExternal}>
          {t("action.registra-occupazione-esterna")}
        </ActionButton>
      )}
    </div>
  );
}
