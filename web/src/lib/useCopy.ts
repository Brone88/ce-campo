import { useCallback, useMemo } from "react";
import { agentForms } from "@cecampo/shared";
import { useBrand } from "../config/ConfigProvider";
import { t, type CopyKey, type CopyVars } from "../copy/it";

/**
 * `t` con i nomi del brand già interpolati dalla configurazione a runtime.
 * Il nome dell'agente arriva in più forme (articolo, preposizioni, genere): `{agentName}`, `{agentNameMid}`,
 * `{alAgent}`, `{delAgent}`, `{conAgent}`, `{agentO}` — vedi `agentForms` in @cecampo/shared.
 */
export function useCopy() {
  const { agentName, agentGender, serviceName } = useBrand();
  const forms = useMemo(() => agentForms(agentName, agentGender), [agentName, agentGender]);
  return useCallback(
    (key: CopyKey, vars?: CopyVars) => t(key, { ...forms, serviceName, ...vars }),
    [forms, serviceName],
  );
}
