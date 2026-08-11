// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AccountDto } from "@codex-switcher/shared-ipc";

import { OverviewAccountCard, type OverviewAccountCardProps } from "./account-card.js";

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

function props(overrides: Partial<OverviewAccountCardProps> = {}): OverviewAccountCardProps {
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

describe("OverviewAccountCard interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the current-mode action visible and moves infrequent actions behind More", async () => {
    const onUseNative = vi.fn();
    const onTest = vi.fn();
    const user = userEvent.setup();
    render(<OverviewAccountCard {...props({ onTest, onUseNative })} />);

    await user.click(screen.getByRole("button", { name: "Use and restart Codex" }));
    expect(onUseNative).toHaveBeenCalledOnce();
    const details = screen.getByText("More").closest("details");
    expect(details?.hasAttribute("open")).toBe(false);

    await user.click(screen.getByText("More"));
    expect(details?.hasAttribute("open")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Test" }));
    expect(onTest).toHaveBeenCalledOnce();
  });

  it("never exposes native activation while automatic routing is active", () => {
    render(
      <OverviewAccountCard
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
      <OverviewAccountCard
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

    await user.click(screen.getByText("More"));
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
      <OverviewAccountCard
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
      <OverviewAccountCard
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
