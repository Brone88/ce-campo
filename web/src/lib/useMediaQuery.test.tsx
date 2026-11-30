import "@testing-library/jest-dom/vitest";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { stubQueries } from "../test/media";
import { DOCK_QUERY, SHELL_QUERY, useMediaQuery } from "./useMediaQuery";

afterEach(() => vi.unstubAllGlobals());

describe("useMediaQuery", () => {
  test("senza matchMedia vale falso", () => {
    vi.stubGlobal("matchMedia", undefined);
    const { result } = renderHook(() => useMediaQuery(SHELL_QUERY));
    expect(result.current).toBe(false);
  });

  test("segue la query e si aggiorna quando la query cambia", () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: false });
    const { result, rerender } = renderHook(({ q }) => useMediaQuery(q), { initialProps: { q: SHELL_QUERY } });
    expect(result.current).toBe(true);
    rerender({ q: DOCK_QUERY });
    expect(result.current).toBe(false);
    act(() => set(DOCK_QUERY, true));
    expect(result.current).toBe(true);
  });
});
