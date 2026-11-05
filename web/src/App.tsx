import { Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { ToastProvider } from "./components/Toast/Toast";
import { RequireAccess, type Access } from "./core/session";
import { routes } from "./routes";
import { StubPage } from "./pages/StubPage";

const GUARDED: Access[] = ["guest", "any", "player", "gestore"];

/**
 * Le route con `access` stanno sotto un layout route di guardia (core/session): il layout resta montato
 * tra una pagina e l'altra, così il canale realtime non si riapre a ogni navigazione.
 */
export function App() {
  return (
    <ToastProvider>
      <Suspense fallback={null}>
        <Routes>
          {routes
            .filter((r) => !r.access)
            .map((r) => (
              <Route key={r.path} path={r.path} element={r.element} />
            ))}
          {GUARDED.map((access) => (
            <Route key={access} element={<RequireAccess access={access} />}>
              {routes
                .filter((r) => r.access === access)
                .map((r) => (
                  <Route key={r.path} path={r.path} element={r.element} />
                ))}
            </Route>
          ))}
          <Route path="*" element={<StubPage frame="player" title="page.soon" />} />
        </Routes>
      </Suspense>
    </ToastProvider>
  );
}
