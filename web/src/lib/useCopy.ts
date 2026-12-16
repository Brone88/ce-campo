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
  const brand = useBrandVars();
  return useCallback((key: CopyKey, vars?: CopyVars) => t(key, { ...brand, ...vars }), [brand]);
}

/** I segnaposto del brand (nome dell'agente nelle sue forme, `serviceName`): per interpolare testi che non sono chiavi del copy (es. le schede del tutorial). */
export function useBrandVars(): CopyVars {
  const { agentName, agentGender, serviceName } = useBrand();
  return useMemo(() => ({ ...agentForms(agentName, agentGender), serviceName }), [agentName, agentGender, serviceName]);
}
