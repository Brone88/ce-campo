import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { AppConfig } from "@cecampo/shared";
import { StaticConfigProvider } from "../config/ConfigProvider";

export const testConfig = (over: Partial<AppConfig> = {}): AppConfig => ({
  brand: { agentName: "AgenteProva", serviceName: "ServizioProva", companyName: "Azienda", tagline: "", poweredBy: "" },
  appMode: "dev",
  features: {
    providers: {} as AppConfig["features"]["providers"],
    perSearchStructures: true,
    moveRequests: false,
  },
  vapidPublicKey: null,
  ...over,
});

export function renderWithApp(ui: ReactElement, opts: { config?: AppConfig; route?: string } = {}) {
  return render(
    <StaticConfigProvider config={opts.config ?? testConfig()}>
      <MemoryRouter initialEntries={[opts.route ?? "/"]}>{ui}</MemoryRouter>
    </StaticConfigProvider>,
  );
}
