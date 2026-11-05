import { useCallback } from "react";
import { useBrand } from "../config/ConfigProvider";
import { t, type CopyKey, type CopyVars } from "../copy/it";

/** `t` con i nomi del brand già interpolati dalla configurazione a runtime. */
export function useCopy() {
  const { agentName, serviceName } = useBrand();
  return useCallback(
    (key: CopyKey, vars?: CopyVars) => t(key, { agentName, serviceName, ...vars }),
    [agentName, serviceName],
  );
}
