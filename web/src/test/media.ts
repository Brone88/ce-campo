import { vi } from "vitest";

/** matchMedia finto che risponde in base alla query; il setter restituito cambia una query e avvisa chi la ascolta. */
export function stubQueries(initial: Record<string, boolean>) {
  const state = { ...initial };
  const listeners = new Map<string, Set<() => void>>();
  const of = (q: string) => {
    let set = listeners.get(q);
    if (!set) listeners.set(q, (set = new Set()));
    return set;
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({
      get matches() {
        return state[q] ?? false;
      },
      addEventListener: (_: string, l: () => void) => of(q).add(l),
      removeEventListener: (_: string, l: () => void) => of(q).delete(l),
    })),
  );
  return (q: string, value: boolean) => {
    state[q] = value;
    of(q).forEach((l) => l());
  };
}
