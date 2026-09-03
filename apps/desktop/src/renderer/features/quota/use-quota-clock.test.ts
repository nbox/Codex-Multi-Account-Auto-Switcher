// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useQuotaClock } from "./use-quota-clock.js";

describe("quota display clock", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("ticks once per minute, catches up on focus, and removes its timer and listener", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-03T00:00:00.000Z"));
    const removeListener = vi.spyOn(window, "removeEventListener");
    const { result, unmount } = renderHook(useQuotaClock);
    expect(result.current.toISOString()).toBe("2026-09-03T00:00:00.000Z");
    await act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.toISOString()).toBe("2026-09-03T00:01:00.000Z");
    vi.setSystemTime(new Date("2026-09-03T04:00:00.000Z"));
    await act(() => window.dispatchEvent(new Event("focus")));
    expect(result.current.toISOString()).toBe("2026-09-03T04:00:00.000Z");
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(removeListener).toHaveBeenCalledWith("focus", expect.any(Function));
  });
});
