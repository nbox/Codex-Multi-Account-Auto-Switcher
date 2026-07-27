// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AccountDto, RendererApi } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../test/install-renderer-api.js";
import { SidebarRouterStatus } from "./app.js";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const TIMESTAMP = "2026-07-27T00:00:00.000Z";

function account(remainingPercent: number): AccountDto {
  return {
    createdAt: TIMESTAMP,
    email: "owner@example.com",
    enabled: true,
    id: ACCOUNT_ID,
    quota: {
      assessment: "fresh",
      availability: "available",
      capturedAt: TIMESTAMP,
      staleAfter: "2026-07-28T00:00:00.000Z",
      windows: [
        {
          absolute: null,
          confidence: "exact",
          durationSeconds: 604_800,
          kind: "weekly",
          observedAt: TIMESTAMP,
          remainingPercent,
          resetsAt: "2026-08-03T00:00:00.000Z",
          source: "upstream",
          state: "available",
          usedPercent: 100 - remainingPercent,
        },
      ],
    },
    status: "ready",
    updatedAt: TIMESTAMP,
  };
}

describe("SidebarRouterStatus interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("refreshes the active account after a debounced usage event", async () => {
    let usageListener: (() => void) | undefined;
    let remainingPercent = 80;
    const unsubscribe = vi.fn();
    const listAccounts = vi.fn<RendererApi["listAccounts"]>(() =>
      Promise.resolve({ accounts: [account(remainingPercent)], apiVersion: 1 }),
    );
    installRendererApi({
      getAppStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        appVersion: "0.1.0",
        closeToTray: true,
        platform: "darwin",
        router: { errorCode: null, host: "127.0.0.1", port: 1456, state: "running" },
      }),
      getIntegrationMode: vi.fn().mockResolvedValue({
        activeAccountId: null,
        apiVersion: 1,
        available: true,
        errorCode: null,
        mode: "automatic-router",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        activeAccountId: ACCOUNT_ID,
        apiVersion: 1,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts,
      onUsageChanged: vi.fn<RendererApi["onUsageChanged"]>((listener) => {
        usageListener = listener;
        return unsubscribe;
      }),
    });

    const { unmount } = render(<SidebarRouterStatus />);

    expect(await screen.findByText("80%")).toBeInstanceOf(HTMLElement);
    remainingPercent = 25;
    if (usageListener === undefined) throw new Error("Usage listener was not registered");
    act(() => usageListener?.());

    await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("25%")).toBeInstanceOf(HTMLElement);

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
