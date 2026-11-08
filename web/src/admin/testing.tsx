import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router-dom";
import { vi } from "vitest";
import { ToastProvider } from "../components/Toast/Toast";
import { StaticConfigProvider } from "../config/ConfigProvider";
import { testConfig } from "../test/helpers";

export interface Call {
  method: string;
  path: string;
  search: string;
  body: unknown;
}

type Reply = unknown | { status: number; body: unknown } | ((call: Call) => unknown);

/** Sostituisce `fetch` con un router di risposte JSON, chiave «METODO /percorso». Ritorna la lista delle chiamate. */
export function mockFetch(routes: Record<string, Reply>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const call: Call = { method: init?.method ?? "GET", path: url.pathname, search: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const hit = routes[`${call.method} ${call.path}`];
      if (hit === undefined) return new Response(JSON.stringify({ error: { code: "not_mocked", message: `${call.method} ${call.path}` } }), { status: 404 });
      const out = typeof hit === "function" ? (hit as (c: Call) => unknown)(call) : hit;
      if (out && typeof out === "object" && "status" in out && "body" in out) {
        const o = out as { status: number; body: unknown };
        return new Response(o.status === 204 ? null : JSON.stringify(o.body), { status: o.status });
      }
      return new Response(JSON.stringify(out), { status: 200 });
    }),
  );
  return calls;
}

export const err = (status: number, code: string, message = code, fields?: unknown) => ({ status, body: { error: { code, message, ...(fields ? { fields } : {}) } } });

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}

function Shell() {
  return (
    <>
      <Outlet />
      <Where />
    </>
  );
}

/** Render con React Query, toast, configurazione e router; `routes` permette di aggiungere pagine di arrivo. */
export function renderAdmin(ui: ReactElement, opts: { path: string; route: string; extra?: Array<[string, ReactElement]> }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // router a oggetti: le pagine con useBlocker lo richiedono
  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [{ path: opts.path, element: ui }, ...(opts.extra ?? []).map(([path, element]) => ({ path, element }))],
      },
    ],
    { initialEntries: [opts.route] },
  );
  return render(
    <StaticConfigProvider config={testConfig()}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>
    </StaticConfigProvider>,
  );
}
