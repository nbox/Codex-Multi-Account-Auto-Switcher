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
  emailVerified: true,
  enabled: true,
  id: "11111111-1111-4111-8111-111111111111",
  mfaRequired: true,
  plan: "plus",
  routingPriority: 3,
  status: "ready",
  subscriptionActiveUntil: "2026-09-13T10:53:35.000Z",
  subscriptionStartedAt: "2026-07-13T10:53:35.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
  workspaceRole: "account-owner",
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
    now: new Date("2026-09-03T00:00:00.000Z"),
    onCopyEmail: vi.fn(),
    onLoadInsights: vi.fn().mockRejectedValue(new Error("insights unavailable")),
    onPin: vi.fn(),
    onPriority: vi.fn(),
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

  it.each(["queued", "checking", "paused"] as const)(
    "keeps quota observation and %s state in hover details without changing account health",
    async (state) => {
      const user = userEvent.setup();
      const { container } = render(
        <OverviewAccountRow
          {...props({
            account: {
              ...ACCOUNT,
              lastSuccessfulRequestAt: "2026-09-02T12:00:00.000Z",
              quota: {
                assessment: "stale",
                availability: "available",
                capturedAt: "2026-09-01T00:00:00.000Z",
                staleAfter: "2026-09-01T01:00:00.000Z",
                windows: [],
                resetCredits: null,
              },
              quotaRefresh: { state, nextCheckNotBefore: "2026-09-03T00:10:00.000Z" },
            },
          })}
        />,
      );
      const quota = container.querySelector(".overview-account-row__quota");
      const tooltip = quota?.querySelector<HTMLElement>('[role="tooltip"]');
      expect(tooltip?.hidden).toBe(true);
      expect(quota?.querySelector("small")).toBeNull();
      expect(quota?.querySelector(".quota-state")).toBeNull();
      await user.hover(screen.getByRole("group", { name: "Quota" }));
      expect(tooltip?.hidden).toBe(false);
      expect(tooltip?.textContent).toContain("Last quota data:");
      expect(tooltip?.textContent).toContain("Sep 1, 2026");
      expect(tooltip?.textContent).not.toContain("Sep 2, 2026");
      expect(tooltip?.textContent).toContain("Next background check no earlier than");
      expect(tooltip?.textContent).toContain(
        state === "queued"
          ? "Quota check queued"
          : state === "checking"
            ? "Checking quota"
            : "Quota checks paused",
      );
      expect(quota?.querySelector(".activity-indicator") !== null).toBe(state !== "paused");
      expect(screen.getByText("Ready")).toBeTruthy();
      expect(tooltip?.textContent).toContain("Stale");
      expect(quota?.getAttribute("aria-describedby")).toBe(tooltip?.id);
      await user.unhover(screen.getByRole("group", { name: "Quota" }));
      expect(tooltip?.hidden).toBe(true);
    },
  );

  it("exposes unknown quota metadata on keyboard focus and dismisses it with Escape", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <OverviewAccountRow
        {...props({
          account: { ...ACCOUNT, quotaRefresh: { state: "idle", nextCheckNotBefore: null } },
        })}
      />,
    );
    const quota = container.querySelector(".overview-account-row__quota");
    const tooltip = quota?.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tooltip?.hidden).toBe(true);
    for (let index = 0; index < 4; index += 1) await user.tab();
    expect(document.activeElement).toBe(quota);
    expect(tooltip?.hidden).toBe(false);
    expect(tooltip?.textContent).toContain("Last quota data unavailable");
    expect(tooltip?.textContent).toContain("Next background check time unavailable");
    expect(tooltip?.textContent).not.toContain("Resets in");
    expect(quota?.querySelector(".activity-indicator")).toBeNull();
    await user.keyboard("{Escape}");
    expect(tooltip?.hidden).toBe(true);
    expect(document.activeElement).toBe(quota);
    await user.tab();
    expect(document.activeElement).not.toBe(quota);
  });

  it("keeps the first quota line stable while its quiet indicator changes", () => {
    const quotaSnapshot: NonNullable<AccountDto["quota"]> = {
      assessment: "fresh",
      availability: "available",
      capturedAt: "2026-09-03T00:00:00.000Z",
      resetCredits: null,
      staleAfter: "2026-09-03T01:00:00.000Z",
      windows: [
        {
          absolute: null,
          confidence: "exact",
          durationSeconds: 18_000,
          kind: "short",
          observedAt: "2026-09-03T00:00:00.000Z",
          remainingPercent: 62,
          resetsAt: "2026-09-03T04:00:00.000Z",
          source: "upstream",
          state: "available",
          usedPercent: 38,
        },
      ],
    };
    const account: AccountDto = {
      ...ACCOUNT,
      quota: quotaSnapshot,
      quotaRefresh: { state: "idle", nextCheckNotBefore: null },
    };
    const { container, rerender } = render(<OverviewAccountRow {...props({ account })} />);
    const quota = container.querySelector(".overview-account-row__quota");
    const firstLine = quota?.querySelector(".overview-account-row__quota-window-topline");
    const indicator = firstLine?.querySelector(".overview-account-row__quota-indicator");
    expect(quota?.querySelector(".overview-account-row__quota-value")).toBeNull();
    expect(indicator).toBeTruthy();
    expect(indicator?.textContent).toBe("");
    expect(indicator?.querySelector(".activity-indicator")).toBeNull();

    rerender(
      <OverviewAccountRow
        {...props({
          account: {
            ...account,
            quotaRefresh: { state: "checking", nextCheckNotBefore: null },
          },
        })}
      />,
    );
    expect(quota?.querySelector(".overview-account-row__quota-window-topline")).toBe(firstLine);
    expect(firstLine?.querySelector(".overview-account-row__quota-indicator")).toBe(indicator);
    expect(indicator?.querySelector(".activity-indicator")).toBeTruthy();
    expect(quota?.querySelector('[role="status"]')?.textContent).toBe("Checking quota…");

    rerender(
      <OverviewAccountRow
        {...props({
          account: {
            ...account,
            quota: { ...quotaSnapshot, assessment: "stale" },
          },
        })}
      />,
    );
    expect(quota?.querySelector(".overview-account-row__quota-window-topline")).toBe(firstLine);
    expect(firstLine?.querySelector(".overview-account-row__quota-indicator")).toBe(indicator);
    expect(indicator?.querySelector(".activity-indicator")).toBeNull();
    expect(indicator?.querySelector(".overview-account-row__quota-dot--stale")).toBeTruthy();
    expect(firstLine?.textContent).toBe("5 hours62%");
    expect(quota?.querySelector(".quota-state")).toBeNull();
  });

  it("renders imported credentials with the full quota model and dedicated actions", async () => {
    const onRotateTokens = vi.fn();
    const onUseNative = vi.fn();
    const user = userEvent.setup();
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            credentialSource: "sub2api-oauth",
            quota: {
              assessment: "fresh",
              availability: "available",
              capturedAt: "2026-09-03T00:00:00.000Z",
              resetCredits: null,
              staleAfter: "2026-09-03T01:00:00.000Z",
              windows: [
                {
                  absolute: null,
                  confidence: "exact",
                  durationSeconds: 18_000,
                  kind: "short",
                  observedAt: "2026-09-03T00:00:00.000Z",
                  remainingPercent: 62,
                  resetsAt: "2026-09-03T04:00:00.000Z",
                  source: "upstream",
                  state: "available",
                  usedPercent: 38,
                },
              ],
            },
          },
          onRotateTokens,
          onUseNative,
        })}
      />,
    );

    expect(screen.getByText("Sub2API OAuth export")).toBeTruthy();
    expect(screen.getByText("62%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use and restart Codex" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Rotate OAuth tokens" }));
    expect(onRotateTokens).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Use and restart Codex" }));
    expect(onUseNative).toHaveBeenCalledOnce();
  });

  it("exposes the same routing-priority control in native mode", async () => {
    const onPriority = vi.fn();
    const user = userEvent.setup();
    render(<OverviewAccountRow {...props({ onPriority })} />);

    const priority = screen.getByRole("combobox", {
      name: "Routing priority for owner@example.com",
    });
    expect((priority as HTMLSelectElement).value).toBe("3");
    await user.selectOptions(priority, "5");
    expect(onPriority).toHaveBeenCalledWith(5);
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

  it("allows native recovery switching when Codex is signed out", async () => {
    const onUseNative = vi.fn();
    const user = userEvent.setup();
    render(
      <OverviewAccountRow
        {...props({
          integrationMode: {
            activeAccountId: null,
            apiVersion: 1,
            available: true,
            errorCode: "native-auth-missing",
            mode: "native-manual",
          },
          onUseNative,
        })}
      />,
    );

    const switchButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Use and restart Codex",
    });
    expect(switchButton.disabled).toBe(false);
    await user.click(switchButton);
    expect(onUseNative).toHaveBeenCalledOnce();
  });

  it("shows the plan, subscription end, and all available non-secret metadata on the name", () => {
    render(<OverviewAccountRow {...props()} />);

    expect(screen.getAllByText("Plus")).toHaveLength(2);
    const subscription = screen.getByText("10d 10h left");
    expect(subscription.tagName).toBe("TIME");
    expect(subscription.getAttribute("title")).toContain("Active until Sep 13, 2026");
    expect(subscription.getAttribute("datetime")).toBe(ACCOUNT.subscriptionActiveUntil);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent).toContain("Account details");
    expect(tooltip.textContent).toContain("Subscription active until");
    expect(tooltip.textContent).toContain("Workspace role");
    expect(tooltip.textContent).toContain("account-owner");
    expect(tooltip.textContent).toContain("MFA required");
    expect(tooltip.textContent).not.toContain("accessToken");
    expect(tooltip.textContent).not.toContain("refreshToken");
  });

  it.each([
    ["2026-09-11T14:53:35.000Z", "1d 20h left"],
    ["2026-09-12T10:53:35.000Z", "1d 0h left"],
    ["2026-09-12T11:53:35.000Z", "23h left"],
    ["2026-09-13T08:23:35.000Z", "2h left"],
    ["2026-09-13T10:53:34.000Z", "<1h left"],
    ["2026-09-13T10:53:35.000Z", "0h left"],
    ["2026-09-14T10:53:35.000Z", "0h left"],
  ])("shows a bounded subscription countdown at %s", (now, label) => {
    render(<OverviewAccountRow {...props({ now: new Date(now) })} />);
    expect(screen.getByText(label).getAttribute("title")).toContain("Sep 13, 2026");
  });

  it("updates the subscription countdown when the clock changes", () => {
    const { rerender } = render(<OverviewAccountRow {...props()} />);
    expect(screen.getByText("10d 10h left")).toBeTruthy();
    rerender(<OverviewAccountRow {...props({ now: new Date("2026-09-04T00:00:00.000Z") })} />);
    expect(screen.getByText("9d 10h left")).toBeTruthy();
  });

  it("does not invent a countdown for an unknown subscription date", () => {
    const { container } = render(
      <OverviewAccountRow
        {...props({ account: { ...ACCOUNT, subscriptionActiveUntil: "invalid" } })}
      />,
    );
    expect(container.querySelector(".overview-account-row__subscription")).toBeNull();
    expect(container.textContent).not.toContain("NaN");
  });

  it("loads extended account insights once on first hover", async () => {
    const user = userEvent.setup();
    const onLoadInsights = vi.fn().mockResolvedValue({
      apiVersion: 1,
      accountId: ACCOUNT.id,
      fetchedAt: "2026-09-03T12:01:00.000Z",
      access: { canAccessWithSession: true, role: "account-owner" },
      profile: { lifetimeTokens: 9_876, totalThreads: 42 },
    });
    render(<OverviewAccountRow {...props({ onLoadInsights })} />);

    await user.hover(screen.getByRole("heading", { name: "Owner" }));
    expect(await screen.findByText("Latest account details")).toBeTruthy();
    expect(screen.getByText("Session access")).toBeTruthy();
    expect(screen.getByText("9,876")).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    await user.unhover(screen.getByRole("heading", { name: "Owner" }));
    await user.hover(screen.getByRole("heading", { name: "Owner" }));
    expect(onLoadInsights).toHaveBeenCalledTimes(1);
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
    expect(screen.getByText("Due")).toBeTruthy();
    expect(screen.getByRole("group", { name: /Weekly window.*August 3, 2026/ })).toBeTruthy();
    expect(screen.queryByText("5H")).toBeNull();
    expect(screen.getByText("1W")).toBeTruthy();
    expect(screen.getByRole("tooltip").textContent).toContain(ACCOUNT.id);
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getAllByText(ACCOUNT.id)).toHaveLength(2);
    expect(screen.getByText("Quota windows")).toBeTruthy();
  });

  it("renders short canonical labels and keeps extra product limits in details", async () => {
    const user = userEvent.setup();
    render(
      <OverviewAccountRow
        {...props({
          now: new Date("2026-07-27T01:00:00.000Z"),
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
    expect(screen.getByText("5H")).toBeTruthy();
    expect(screen.getByText("1W")).toBeTruthy();
    expect(screen.getByText("4h 35m")).toBeTruthy();
    expect(screen.getByText("7d")).toBeTruthy();
    expect(
      Array.from(document.querySelectorAll(".overview-account-row__reset-code")).map(
        (element) => element.textContent,
      ),
    ).toEqual(["5H", "1W"]);
    const reset = screen.getByRole("group", { name: /5-hour window.*July 27, 2026/ });
    expect(reset.getAttribute("tabindex")).toBe("0");
    expect(reset.querySelector(".overview-account-row__reset-tooltip")?.textContent).toContain(
      "July 27, 2026",
    );
    expect(screen.queryByText("1M")).toBeNull();
    expect(screen.queryByText("Research tokens")).toBeNull();
    expect(screen.queryByText(/more/u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use reset credit" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByText("Research tokens")).toBeTruthy();
  });

  it("renders a monthly-only reset and handles missing or invalid times without inventing dates", () => {
    const accountWithReset = (resetsAt: string | null): AccountDto => ({
      ...ACCOUNT,
      quota: {
        assessment: "stale",
        availability: "available",
        capturedAt: "2026-09-03T00:00:00.000Z",
        resetCredits: null,
        staleAfter: "2026-09-03T01:00:00.000Z",
        windows: [
          {
            absolute: null,
            confidence: "exact",
            durationSeconds: 2_592_000,
            kind: "monthly",
            observedAt: "2026-09-03T00:00:00.000Z",
            remainingPercent: 20,
            resetsAt,
            source: "upstream",
            state: "available",
            usedPercent: 80,
          },
        ],
      },
    });
    const { rerender } = render(
      <OverviewAccountRow {...props({ account: accountWithReset("2026-09-05T04:51:00.000Z") })} />,
    );
    expect(screen.getByText("1M")).toBeTruthy();
    expect(screen.getByText("2d 4h 51m")).toBeTruthy();
    expect(screen.queryByText("5H")).toBeNull();
    expect(screen.queryByText("1W")).toBeNull();
    for (const resetsAt of [null, "invalid"]) {
      rerender(<OverviewAccountRow {...props({ account: accountWithReset(resetsAt) })} />);
      expect(screen.getByText("—")).toBeTruthy();
      expect(
        screen.getByRole("group", { name: /Monthly window.*Reset time unknown/ }),
      ).toBeTruthy();
    }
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

  it("shows a single reset expiry and an urgent indicator within 24 hours", () => {
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            quota: {
              assessment: "fresh",
              availability: "available",
              capturedAt: "2026-09-03T00:00:00.000Z",
              resetCredits: {
                availableCount: 1,
                nextExpiresAt: "2026-09-04T00:00:00.000Z",
                availableExpirations: ["2026-09-04T00:00:00.000Z"],
              },
              staleAfter: "2026-09-03T01:00:00.000Z",
              windows: [],
            },
          },
        })}
      />,
    );
    expect(document.querySelector(".account-action-button__badge")).toBeNull();
    expect(document.querySelector(".account-action-button__urgent")?.textContent).toBe("🔥");
    expect(
      document.querySelector(".account-reset-expiries summary .account-action-button__urgent"),
    ).not.toBeNull();
    expect(document.querySelector(".account-action-tooltip__content--reset")?.textContent).toMatch(
      /Sep 4, 2026/u,
    );
  });

  it("lists known reset expiries, reports missing dates, and keeps the count authoritative", () => {
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            quota: {
              assessment: "fresh",
              availability: "available",
              capturedAt: "2026-09-03T00:00:00.000Z",
              resetCredits: {
                availableCount: 4,
                nextExpiresAt: "2026-09-03T12:00:00.000Z",
                availableExpirations: [
                  "2026-09-06T00:00:00.000Z",
                  null,
                  "2026-09-03T12:00:00.000Z",
                ],
              },
              staleAfter: "2026-09-03T01:00:00.000Z",
              windows: [],
            },
          },
        })}
      />,
    );
    expect(document.querySelector(".account-action-button__badge")?.textContent).toBe("4");
    expect(
      document.querySelector(".account-reset-expiries summary .account-action-button__badge"),
    ).not.toBeNull();
    expect(document.querySelector(".account-action-button__urgent")).not.toBeNull();
    const popup = document.querySelector(".account-action-tooltip__content--reset");
    expect(popup?.querySelectorAll("li")).toHaveLength(3);
    expect(popup?.textContent).toContain("Expiration date unavailable");
    expect(popup?.textContent).toContain("Remaining without dates: 1");
    expect(popup?.querySelector("li")?.textContent).toMatch(/Sep 3, 2026/u);
  });

  it("opens long reset expiry lists without activating a reset and lets keyboard users close them", async () => {
    const user = userEvent.setup();
    const onResetQuota = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const expirations = Array.from({ length: 30 }, (_, index) =>
      new Date(Date.UTC(2026, 8, 4 + index)).toISOString(),
    );
    render(
      <OverviewAccountRow
        {...props({
          account: {
            ...ACCOUNT,
            quota: {
              assessment: "fresh",
              availability: "available",
              capturedAt: "2026-09-03T00:00:00.000Z",
              resetCredits: {
                availableCount: expirations.length,
                nextExpiresAt: expirations[0] ?? null,
                availableExpirations: expirations,
              },
              staleAfter: "2026-09-03T01:00:00.000Z",
              windows: [],
            },
          },
          onResetQuota,
        })}
      />,
    );

    const disclosure = document.querySelector<HTMLDetailsElement>(".account-reset-expiries");
    const trigger = disclosure?.querySelector<HTMLElement>("summary");
    const panel = disclosure?.querySelector<HTMLElement>(".account-reset-expiries__panel");
    expect(trigger?.getAttribute("aria-label")).toBe("30 resets available");
    expect(disclosure?.open).toBe(false);
    await user.click(trigger!);
    expect(disclosure?.open).toBe(true);
    expect(panel?.querySelectorAll("li")).toHaveLength(30);
    expect(panel?.tabIndex).toBe(0);
    panel?.focus();
    expect(document.activeElement).toBe(panel);
    await user.keyboard("{Escape}");
    expect(disclosure?.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(confirm).not.toHaveBeenCalled();
    expect(onResetQuota).not.toHaveBeenCalled();

    await user.click(trigger!);
    await user.click(screen.getByRole("button", { name: "Use reset credit" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(onResetQuota).toHaveBeenCalledOnce();
  });

  it("does not mark a reset urgent after expiration or more than 24 hours ahead", () => {
    const withExpiry = (expiry: string | null): AccountDto => ({
      ...ACCOUNT,
      quota: {
        assessment: "fresh",
        availability: "available",
        capturedAt: "2026-09-03T00:00:00.000Z",
        resetCredits: { availableCount: 1, nextExpiresAt: expiry },
        staleAfter: "2026-09-03T01:00:00.000Z",
        windows: [],
      },
    });
    const { rerender } = render(
      <OverviewAccountRow {...props({ account: withExpiry("2026-09-04T00:00:00.001Z") })} />,
    );
    expect(document.querySelector(".account-action-button__urgent")).toBeNull();
    rerender(
      <OverviewAccountRow {...props({ account: withExpiry("2026-09-02T23:59:59.999Z") })} />,
    );
    expect(document.querySelector(".account-action-button__urgent")).toBeNull();
    rerender(<OverviewAccountRow {...props({ account: withExpiry(null) })} />);
    expect(
      document.querySelector(".account-action-tooltip__content--reset")?.textContent,
    ).toContain("Expiration date unavailable");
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
            accountPoolMode: "compatible",
            customAccountIds: [],
            requireModelCompatibility: true,
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxRetryAttempts: 6,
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
