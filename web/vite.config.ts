import { loadEnv } from "vite";
import { defineConfig, type Plugin } from "vitest/config";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

const target = "http://localhost:3000";
const proxied = ["/api", "/webhooks", "/identity", "/spid", "/admin/api", "/manifest.webmanifest", "/healthz"];

/**
 * Il manifest lo genera il server (URL assoluti su WEB_BASE_URL): con il FE su un'altra origine
 * (Cloudflare Pages) il link punta all'API. VITE_API_BASE_URL vuoto = stessa origine, href invariato.
 */
function manifestFromApi(apiBase: string): Plugin {
  return {
    name: "manifest-from-api",
    transformIndexHtml: (html) => (apiBase ? html.replace('href="/manifest.webmanifest"', `href="${apiBase}/manifest.webmanifest"`) : html),
  };
}

export default defineConfig(({ mode }) => {
  const apiBase = (loadEnv(mode, process.cwd(), "VITE_").VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
  return {
  plugins: [
    react(),
    manifestFromApi(apiBase),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      manifest: false,
      injectRegister: false,
      // Le icone (manifest, favicon, notifiche, email) non servono offline alla pagina: fuori dal precache.
      // Nemmeno i chunk dell'admin, che non è una PWA (Trello #133); quelli condivisi col resto dell'app restano.
      injectManifest: {
        globPatterns: ["**/*.{js,css,html,svg,png,webp,ico,woff2}"],
        globIgnores: ["icons/**", "favicon.ico", "assets/404.html", "assets/Admin*"],
      },
    }),
  ],
  server: {
    proxy: Object.fromEntries(proxied.map((p) => [p, { target }])),
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
};
});
