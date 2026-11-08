import { Suspense } from "react";
import { Outlet, RouterProvider, createBrowserRouter, type RouteObject } from "react-router-dom";
import { ToastProvider } from "./components/Toast/Toast";
import { RequireAccess, type Access } from "./core/session";
import { routes } from "./routes";
import { StubPage } from "./pages/StubPage";

const GUARDED: Access[] = ["guest", "any", "player", "gestore"];

/** Radice comune: toast e Suspense per i chunk lazy, poi la pagina della route. */
function Root() {
  return (
    <ToastProvider>
      <Suspense fallback={null}>
        <Outlet />
      </Suspense>
    </ToastProvider>
  );
}

/**
 * Le route con `access` stanno sotto un layout route di guardia (core/session): il layout resta montato
 * tra una pagina e l'altra, così il canale realtime non si riapre a ogni navigazione.
 * Router a oggetti (data router): serve a `useBlocker` per le uscite dai form con dati non salvati.
 */
export function buildRoutes(): RouteObject[] {
  return [
    {
      element: <Root />,
      children: [
        ...routes.filter((r) => !r.access).map((r) => ({ path: r.path, element: r.element })),
        ...GUARDED.map((access) => ({
          element: <RequireAccess access={access} />,
          children: routes.filter((r) => r.access === access).map((r) => ({ path: r.path, element: r.element })),
        })),
        { path: "*", element: <StubPage frame="player" title="page.soon" /> },
      ],
    },
  ];
}

export function App() {
  return <RouterProvider router={router} />;
}

const router = createBrowserRouter(buildRoutes());
