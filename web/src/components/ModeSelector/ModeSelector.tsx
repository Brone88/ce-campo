import { useId } from "react";
import type { SearchMode } from "@cecampo/shared";
import { useCopy } from "../../lib/useCopy";
import { ActionButton } from "../ActionButton/ActionButton";
import styles from "./ModeSelector.module.css";

interface ModeSelectorProps {
  value: SearchMode;
  onChange: (mode: SearchMode) => void;
  /** Mostra la spiegazione sotto i pulsanti (UC03). */
  showHelp?: boolean;
  disabled?: boolean;
}

/** Figma «Modalità prenotazione»: titolo, scelta Automatica / Scelta manuale, spiegazione. */
export function ModeSelector({ value, onChange, showHelp = true, disabled }: ModeSelectorProps) {
  const t = useCopy();
  const titleId = useId();
  return (
    <section className={styles.block} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.title}>
        {t("mode.title")}
      </h3>
      <div className={styles.options} role="radiogroup" aria-labelledby={titleId}>
        <ActionButton variant="radio" selected={value === "auto"} disabled={disabled} onClick={() => onChange("auto")}>
          {t("mode.auto")}
        </ActionButton>
        <ActionButton variant="radio" selected={value === "manual"} disabled={disabled} onClick={() => onChange("manual")}>
          {t("mode.manual")}
        </ActionButton>
      </div>
      {showHelp && <p className={styles.help}>{t("mode.autoHelp")}</p>}
    </section>
  );
}
