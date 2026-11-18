import { useId, type ReactNode } from "react";
import type { SearchMode } from "@cecampo/shared";
import { useCopy } from "../../lib/useCopy";
import { InfoTip } from "../InfoTip/InfoTip";
import { RadioChoice, RadioChoiceGroup } from "../RadioChoice/RadioChoice";
import styles from "./ModeSelector.module.css";

interface ModeSelectorProps {
  value: SearchMode;
  onChange: (mode: SearchMode) => void;
  /** Mostra la spiegazione sotto la scelta (UC03). */
  showHelp?: boolean;
  disabled?: boolean;
  /** Nota esplicativa dietro l'icona info accanto al titolo. */
  info?: ReactNode;
}

/** Figma «Modalità prenotazione»: titolo, scelta Automatica / Scelta manuale, spiegazione. */
export function ModeSelector({ value, onChange, showHelp = true, disabled, info }: ModeSelectorProps) {
  const t = useCopy();
  const titleId = useId();
  return (
    <section className={styles.block} aria-labelledby={titleId}>
      <h3 className={styles.title}>
        <span id={titleId}>{t("mode.title")}</span>
        {info && <InfoTip title={t("mode.title")}>{info}</InfoTip>}
      </h3>
      <RadioChoiceGroup aria-labelledby={titleId}>
        <RadioChoice selected={value === "auto"} disabled={disabled} onClick={() => onChange("auto")}>
          {t("mode.auto")}
        </RadioChoice>
        <RadioChoice selected={value === "manual"} disabled={disabled} onClick={() => onChange("manual")}>
          {t("mode.manual")}
        </RadioChoice>
      </RadioChoiceGroup>
      {showHelp && <p className={styles.help}>{t("mode.autoHelp")}</p>}
    </section>
  );
}
