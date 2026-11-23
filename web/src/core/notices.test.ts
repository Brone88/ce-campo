import type { ReactNode } from "react";
import { createElement } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import type { StructureNoticeView } from "@cecampo/shared";
import { api } from "./api";
import { relevantNotices, useStructureNotices } from "./notices";

const n = (id: string, fieldId: string | null, createdAt: string): StructureNoticeView => ({ id, text: id, fieldId, fieldName: fieldId ? `Campo ${fieldId}` : null, createdAt });
const list = [n("f1-old", "1", "2026-01-01T10:00:00Z"), n("s-old", null, "2026-01-01T09:00:00Z"), n("f2", "2", "2026-01-03T10:00:00Z"), n("s-new", null, "2026-01-02T09:00:00Z"), n("f1-new", "1", "2026-01-02T10:00:00Z")];

describe("relevantNotices", () => {
  test("struttura per prima, poi i campi, i più recenti per primi", () => {
    expect(relevantNotices(list, null).map((x) => x.id)).toEqual(["s-new", "s-old", "f2", "f1-new", "f1-old"]);
  });
  test("con i campi noti restano solo i loro avvisi", () => {
    expect(relevantNotices(list, ["1"]).map((x) => x.id)).toEqual(["s-new", "s-old", "f1-new", "f1-old"]);
    expect(relevantNotices(list, []).map((x) => x.id)).toEqual(["s-new", "s-old"]);
  });
  test("senza elenco è vuoto", () => {
    expect(relevantNotices(undefined, null)).toEqual([]);
  });
});

describe("useStructureNotices", () => {
  test("oltre 20 strutture: richieste da 20, riunite in una mappa; la chiave contiene gli id del blocco", async () => {
    const ids = Array.from({ length: 45 }, (_, i) => `s${String(i).padStart(2, "0")}`);
    const spy = vi.spyOn(api.player, "notices").mockImplementation(async (chunk: string[]) => ({ notices: Object.fromEntries(chunk.map((id) => [id, [n(`n-${id}`, null, "2026-01-01T09:00:00Z")]])) }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useStructureNotices([...ids].reverse()), { wrapper });
    await waitFor(() => expect(Object.keys(result.current.byStructure)).toHaveLength(45));
    expect(spy.mock.calls.map((c) => c[0].length)).toEqual([20, 20, 5]);
    expect(result.current.byStructure["s44"]?.[0]?.id).toBe("n-s44");
    expect(qc.getQueryCache().findAll({ queryKey: ["notices"] }).map((q) => q.queryKey.length - 1).sort((a, b) => a - b)).toEqual([5, 20, 20]);
    spy.mockRestore();
  });

  test("enabled false: nessuna richiesta", () => {
    const spy = vi.spyOn(api.player, "notices").mockResolvedValue({ notices: {} });
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    renderHook(() => useStructureNotices(["a"], { enabled: false }), { wrapper });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
