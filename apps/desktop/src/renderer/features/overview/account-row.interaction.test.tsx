// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AccountDto } from "@codex-switcher/shared-ipc";

import { OverviewAccountRow, type OverviewAccountRowProps } from "./account-row.js";

const ACCOUNT: AccountDto = {
  createdAt: "2026-07-27T00:00:00.000Z",
  displayName: "Owner",
  email: "owner@example.com",
  enabled: true,
  id: "11111111-1111-4111-8111-111111111111",
  plan: "Personal",
  status: "ready",
  updatedAt: "2026-07-27T00:00:00.000Z",
};

function props(overrides: Partial<OverviewAccountRowProps> = {}): OverviewAccountRowProps {
  return {
    account: ACCOUNT,
    automaticConnected: false,
    automaticMode: false,
    busy: false,
    integrationMode: {
      activeAccountId: null,
      apiVersion: 1,
      available: true,
      errorCode: null,
      mode: "native-manual",
    },
    onCopyEmail: vi.fn(),
    onPin: vi.fn(),
    onReauthenticate: vi.fn(),
    onRefreshQuota: vi.fn(),
    onRemove: vi.fn(),
    onRemoveActive: vi.fn(),
    onResetQuota: vi.fn(),
    onTest: vi.fn(),
    onToggle: vi.fn(),
    onUseNative: vi.fn(),
    pending: null,
    routing: null,
    ...overrides,
  };
}

describe("OverviewAccountRow interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the current-mode action visible and moves infrequent actions behind More", async () => {
    const onUseNative = vi.fn();
    const onTest = vi.fn();
    const user = userEvent.setup();
    render(<OverviewAccountRow {...props({ onTest, onUseNative })} />);

    await user.click(screen.getByRole("button", { name: "Use and restart Codex" }));
    expect(onUseNative).toHaveBeenCalledOnce();
    const switchButton = screen.getByRole("button", { name: "Use and restart Codex" });
    expect(
      switchButton.parentElement?.querySelector(".account-action-tooltip__content")?.textContent,
    ).toBe("Use and restart Codex");
    const refreshButton = screen.getByRole("button", { name: "Refresh quota" });
    expect(
      refreshButton.parentElement?.querySelector(".account-action-tooltip__content")?.textContent,
    ).toBe("Refresh quota");
    const details = screen.getByRole("button", { name: "More" }).closest("details");
    expect(details?.hasAttribute("open")).toBe(false);

    await user.click(screen.getByRole("button", { name: "More" }));
    expect(details?.hasAttribute("open")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Test" }));
    expect(onTest).toHaveBeenCalledOnce();
  });

  it("keeps technical metadata and complete quota information behind details", async () => {
    const user = userEvent.setup();
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            quota: {
              assessment: "fresh",
              availability: "available",
              capturedAt: "2026-07-27T01:00:00.000Z",
              resetCredits: null,
              staleAfter: "2026-07-27T02:00:00.000Z",
              windows: [
                {
                  absolute: null,
                  confidence: "exact",
                  durationSeconds: 604_800,
                  kind: "weekly",
                  observedAt: "2026-07-27T01:00:00.000Z",
                  remainingPercent: 74,
                  resetsAt: "2026-08-03T01:00:00.000Z",
                  source: "upstream",
                  state: "available",
                  usedPercent: 26,
                },
              ],
            },
          },
        })}
      />,
    );

    expect(screen.getByText("74%")).toBeTruthy();
    const quotaPeriod = screen.getByText("Week");
    expect(
      quotaPeriod.closest(".overview-account-row__quota-window")?.getAttribute("title"),
    ).toContain("August 3, 2026");
    expect(screen.getByText("Reset due").getAttribute("title")).toContain("August 3, 2026");
    expect(screen.queryByText(ACCOUNT.id)).toBeNull();
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByText(ACCOUNT.id)).toBeTruthy();
    expect(screen.getByText("Quota windows")).toBeTruthy();
  });

  it("renders short canonical labels and keeps extra product limits in details", async () => {
    const user = userEvent.setup();
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            quota: {
              assessment: "fresh",
              availability: "available",
              capturedAt: "2026-07-27T01:00:00.000Z",
              resetCredits: null,
              staleAfter: "2026-07-27T02:00:00.000Z",
              windows: [
                {
                  absolute: null,
                  confidence: "exact",
                  durationSeconds: 18_000,
                  kind: "short",
                  observedAt: "2026-07-27T01:00:00.000Z",
                  remainingPercent: 32,
                  resetsAt: "2026-07-27T05:35:00.000Z",
                  source: "upstream",
                  state: "available",
                  usedPercent: 68,
                },
                {
                  absolute: null,
                  confidence: "exact",
                  durationSeconds: 604_800,
                  kind: "weekly",
                  observedAt: "2026-07-27T01:00:00.000Z",
                  remainingPercent: 81,
                  resetsAt: "2026-08-03T01:00:00.000Z",
                  source: "upstream",
                  state: "available",
                  usedPercent: 19,
                },
                {
                  absolute: null,
                  confidence: "exact",
                  durationSeconds: 2_592_000,
                  kind: "monthly",
                  limitId: "research",
                  limitName: "Research tokens",
                  observedAt: "2026-07-27T01:00:00.000Z",
                  remainingPercent: 50,
                  resetsAt: "2026-08-27T01:00:00.000Z",
                  source: "upstream",
                  state: "available",
                  usedPercent: 50,
                },
              ],
            },
          },
        })}
      />,
    );

    expect(screen.getByText("5 hours")).toBeTruthy();
    expect(screen.getByText("Week")).toBeTruthy();
    expect(screen.getByText("32%")).toBeTruthy();
    expect(screen.getByText("81%")).toBeTruthy();
    expect(screen.getAllByLabelText(/percent remaining/)).toHaveLength(2);
    expect(screen.queryByText("Research tokens")).toBeNull();
    expect(screen.queryByText(/more/u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use reset credit" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByText("Research tokens")).toBeTruthy();
  });

  it("shows a reset badge only when multiple credits are available", () => {
    const accountWithCredits = (availableCount: number): AccountDto => ({
      ...ACCOUNT,
      quota: {
        assessment: "fresh",
        availability: "available",
        capturedAt: "2026-07-27T01:00:00.000Z",
        resetCredits: { availableCount, nextExpiresAt: "2026-08-01T00:00:00.000Z" },
        staleAfter: "2026-07-27T02:00:00.000Z",
        windows: [],
      },
    });

    const { rerender } = render(
      <OverviewAccountRow {...props({ account: accountWithCredits(1) })} />,
    );
    expect(document.querySelector(".account-action-button__badge")).toBeNull();

    rerender(<OverviewAccountRow {...props({ account: accountWithCredits(3) })} />);
    expect(document.querySelector(".account-action-button__badge")?.textContent).toBe("3");
  });

  it("uses a subtle active-row state instead of an in-use badge", () => {
    render(
      <OverviewAccountRow
        {...props({
          integrationMode: {
            activeAccountId: ACCOUNT.id,
            apiVersion: 1,
            available: true,
            errorCode: null,
            mode: "native-manual",
          },
        })}
      />,
    );

    const row = screen.getByRole("listitem");
    expect(row.className).toContain("overview-account-row--active");
    expect(row.querySelector(".account-routing-role")).toBeNull();
  });

  it("never exposes native activation while automatic routing is active", () => {
    render(
      <OverviewAccountRow
        {...props({
          automaticConnected: true,
          automaticMode: true,
          integrationMode: {
            activeAccountId: null,
            apiVersion: 1,
            available: true,
            errorCode: null,
            mode: "automatic-router",
          },
          routing: {
            activeAccountId: null,
            apiVersion: 1,
            automaticStrategy: "active-first",
            globalPinAccountId: null,
            mode: "automatic",
          },
        })}
      />,
    );

    expect(screen.queryByRole("button", { name: "Use and restart Codex" })).toBeNull();
    expect(screen.getByRole("button", { name: "Use only this account" })).toBeTruthy();
  });

  it("keeps reauthorization available but protects the active native credential", async () => {
    const user = userEvent.setup();
    const onRemoveActive = vi.fn();
    render(
      <OverviewAccountRow
        {...props({
          integrationMode: {
            activeAccountId: ACCOUNT.id,
            apiVersion: 1,
            available: true,
            errorCode: null,
            mode: "native-manual",
          },
          onRemoveActive,
        })}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Re-authenticate" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(screen.getByRole("button", { name: "Test" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Disable" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Remove" }).hasAttribute("disabled")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(onRemoveActive).toHaveBeenCalledOnce();
    expect(screen.getByText(/Codex is using this account/)).toBeTruthy();
  });

  it("renders a blocking account issue as a compact recovery row", async () => {
    const user = userEvent.setup();
    const onCopyEmail = vi.fn();
    const onRefreshQuota = vi.fn();
    const onReauthenticate = vi.fn();
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            issue: {
              code: "refresh-rejected",
              httpStatus: 400,
              observedAt: "2026-07-27T01:00:00.000Z",
              providerCode: "invalid_grant",
              source: "credential-refresh",
            },
            status: "reauth-required",
          },
          onCopyEmail,
          onReauthenticate,
          onRefreshQuota,
        })}
      />,
    );

    expect(screen.queryByText("Limit periods")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use and restart Codex" })).toBeNull();
    expect(screen.getByText("Error code: invalid_grant")).toBeTruthy();
    expect(screen.getByText("HTTP 400")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Check" }));
    await user.click(screen.getByRole("button", { name: "Re-authenticate" }));
    await user.click(screen.getByRole("button", { name: "Copy owner@example.com" }));
    expect(onRefreshQuota).toHaveBeenCalledOnce();
    expect(onReauthenticate).toHaveBeenCalledOnce();
    expect(onCopyEmail).toHaveBeenCalledOnce();
  });

  it("does not recommend reauthorization for an entitlement failure", () => {
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            issue: {
              code: "entitlement-required",
              observedAt: "2026-07-27T01:00:00.000Z",
              source: "quota-refresh",
            },
            status: "error",
          },
        })}
      />,
    );

    expect(screen.queryByRole("button", { name: "Re-authenticate" })).toBeNull();
    expect(screen.getByRole("button", { name: "Check" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });
});
