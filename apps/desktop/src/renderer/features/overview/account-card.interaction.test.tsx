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
});
