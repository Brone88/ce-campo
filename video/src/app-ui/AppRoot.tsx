// Contesto minimo per i componenti reali della PWA (web/src): configurazione del brand, router in memoria, stili scoped.
import React from "react";
import { MemoryRouter } from "react-router-dom";
import type { AppConfig } from "@cecampo/shared";
import { StaticConfigProvider } from "../../../web/src/config/ConfigProvider";
import "../../../web/src/styles/tokens.css";
import "./app-base.css";

const CONFIG = {
  brand: { agentName: "Il Joker", agentGender: "m", serviceName: "C'è Campo", companyName: "C'è Campo", tagline: "", poweredBy: "" },
  appMode: "production",
  features: { providers: {}, moveRequests: true },
  vapidPublicKey: null,
} as unknown as AppConfig;

export const AppRoot: React.FC<{ children: React.ReactNode; style?: React.CSSProperties; path?: string }> = ({ children, style, path = "/prenota" }) => (
  <div className="app-root" style={style}>
    <MemoryRouter initialEntries={[path]}>
      <StaticConfigProvider config={CONFIG}>{children}</StaticConfigProvider>
    </MemoryRouter>
  </div>
);
