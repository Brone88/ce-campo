import { InfoNote } from "../components/InfoNote/InfoNote";
import { useCopy } from "../lib/useCopy";
import type { Checklist as ChecklistData } from "./api";
import { checkKey } from "./labels";
import { ui } from "./ui";

/** Errori bloccanti e avvisi dei requisiti di attivazione (docs/06 §5.3). */
export function Checklist({ checklist, readyTitle, readyBody }: { checklist: ChecklistData; readyTitle?: string; readyBody?: string }) {
  const t = useCopy();
  const label = (code: string) => {
    const k = checkKey(code);
    return k ? t(k) : code;
  };
  return (
    <div className={ui.stack} data-testid="checklist">
      {checklist.blocking.length > 0 ? (
        <section className={ui.errorBox} aria-label={t("adm.check.blocking")}>
          <h3 className={ui.cardTitle}>{t("adm.check.blocking")}</h3>
          <ul className={ui.list}>
            {checklist.blocking.map((c) => (
              <li key={c}>{label(c)}</li>
            ))}
          </ul>
        </section>
      ) : (
        <InfoNote>
          <b>{readyTitle ?? t("adm.check.ok")}</b> {readyBody}
        </InfoNote>
      )}
      {checklist.warnings.length > 0 && (
        <section aria-label={t("adm.check.warnings")}>
          <h3 className={ui.cardTitle}>{t("adm.check.warnings")}</h3>
          <ul className={ui.list}>
            {checklist.warnings.map((c) => (
              <li key={c}>{label(c)}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
