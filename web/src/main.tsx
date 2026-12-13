import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { ConfigProvider } from "./config/ConfigProvider";
import { App } from "./App";
import { createAppQueryClient } from "./core/maintenance";
import { registerServiceWorker } from "./core/swUpdate";
import "./styles/tokens.css";
import "./styles/base.css";

const queryClient = createAppQueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ConfigProvider>
        <App />
      </ConfigProvider>
    </QueryClientProvider>
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  registerServiceWorker();
}
