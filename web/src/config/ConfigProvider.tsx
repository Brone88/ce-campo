import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { createApiClient, type AppConfig } from "@cecampo/shared";
import { t } from "../copy/it";
import styles from "./ConfigProvider.module.css";

const baseUrl = import.meta.env.VITE_API_BASE_URL ?? "";
export const api = createApiClient(baseUrl);

const ConfigContext = createContext<AppConfig | null>(null);

function useConfig(): AppConfig {
  const c = useContext(ConfigContext);
  if (!c) throw new Error("ConfigProvider mancante");
  return c;
}

export const useBrand = () => useConfig().brand;
export const useFeatures = () => useConfig().features;
export const useVapidPublicKey = () => useConfig().vapidPublicKey;

/** Provider per test e pagine statiche che hanno già una configurazione. */
export function StaticConfigProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  useEffect(() => {
    document.title = config.brand.serviceName;
  }, [config.brand.serviceName]);
  return <ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>;
}

/** Legge GET /api/config una sola volta e blocca l'app finché non è disponibile. */
export function ConfigProvider({ children }: { children: ReactNode }) {
  const query = useQuery({ queryKey: ["config"], queryFn: () => api.getConfig(), staleTime: Infinity, retry: 1 });
  const config = query.data;
  const value = useMemo(() => config ?? null, [config]);

  if (!value) {
    return (
      <div className={styles.state} role="status" aria-live="polite">
        <p>{query.isError ? t("app.loadError") : t("app.loading")}</p>
      </div>
    );
  }
  return <StaticConfigProvider config={value}>{children}</StaticConfigProvider>;
}
