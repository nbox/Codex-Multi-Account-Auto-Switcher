// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AccountDto,
  IntegrationModeStatusResponse,
  RendererApi,
} from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../../test/install-renderer-api.js";
import { OverviewScreen } from "./overview-screen.js";

const FLOW_ID = "11111111-1111-4111-8111-111111111111";
const REPLACEMENT_ID = "22222222-2222-4222-8222-222222222222";
const ALTERNATIVE_ID = "33333333-3333-4333-8333-333333333333";

function replacementQuota(remaining: number): NonNullable<AccountDto["quota"]> {
  return {
    capturedAt: "2026-10-06T00:00:00.000Z",
    staleAfter: "2030-01-01T00:00:00.000Z",
    assessment: "fresh",
    availability: "available",
    windows: [
      {
        kind: "weekly",
        state: "available",
        remainingPercent: remaining,
        usedPercent: 100 - remaining,
        absolute: null,
        resetsAt: null,
        durationSeconds: null,
        observedAt: "2026-10-06T00:00:00.000Z",
        source: "upstream",
        confidence: "exact",
      },
    ],
  };
}

function staleFocusAccount(id = FLOW_ID, name = "Focus account"): AccountDto {
  return {
    id,
    email: `${id}@example.com`,
    displayName: name,
    enabled: true,
    status: "ready",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    quota: { ...replacementQuota(15), assessment: "stale" },
  };
}

function installFocusAccounts(
  accounts: readonly AccountDto[],
  overrides: Partial<RendererApi> = {},
): void {
  installRendererApi({
    getIntegrationMode: vi.fn().mockResolvedValue(nativeMode(null)),
    getRoutingStatus: vi.fn().mockResolvedValue({
      apiVersion: 1,
      activeAccountId: null,
      automaticStrategy: "active-first",
      globalPinAccountId: null,
      mode: "automatic",
    }),
    listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts }),
    ...overrides,
  });
}

async function openAccountRemoval(
  suggestActiveAccountReplacement: RendererApi["suggestActiveAccountReplacement"],
  replacements = true,
) {
  const account: AccountDto = {
    id: FLOW_ID,
    email: "active@example.com",
    displayName: "Active account",
    enabled: true,
    status: "ready",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
  const removeActiveNativeAccount = vi.fn<RendererApi["removeActiveNativeAccount"]>();
  installRendererApi({
    getAppStatus: vi.fn().mockResolvedValue({
      apiVersion: 1,
      appVersion: "0.1.0",
      closeToTray: true,
      platform: "darwin",
      router: { errorCode: null, host: "127.0.0.1", port: 1456, state: "running" },
    }),
    getIntegrationStatus: vi.fn().mockResolvedValue({
      apiVersion: 1,
      bound: true,
      cli: "found",
      code: "connected-and-healthy",
      configExists: true,
      managed: true,
      restartRequired: false,
      router: "healthy",
    }),
    getRoutingStatus: vi.fn().mockResolvedValue({
      apiVersion: 1,
      activeAccountId: null,
      automaticStrategy: "active-first",
      globalPinAccountId: null,
      mode: "automatic",
    }),
    getIntegrationMode: vi.fn().mockResolvedValue({
      apiVersion: 1,
      mode: "automatic-router",
      activeAccountId: FLOW_ID,
      available: true,
      errorCode: null,
    }),
    listAccounts: vi.fn().mockResolvedValue({
      apiVersion: 1,
      accounts: [
        account,
        ...(replacements
          ? [
              {
                ...account,
                id: REPLACEMENT_ID,
                email: "free@example.com",
                displayName: "Free account",
                plan: "free",
                quota: replacementQuota(100),
              },
              {
                ...account,
                id: ALTERNATIVE_ID,
                email: "paid@example.com",
                displayName: "Paid account",
                plan: "pro_20x",
                quota: replacementQuota(80),
              },
              {
                ...account,
                id: "44444444-4444-4444-8444-444444444444",
                email: "unknown@example.com",
                displayName: "Unknown plan account",
              },
            ]
          : []),
      ],
    }),
    suggestActiveAccountReplacement,
    removeActiveNativeAccount,
  });
  const user = userEvent.setup();
  render(<OverviewScreen />);
  await screen.findByText("Active account");
  await screen.findByText("Automatic account selection is running");
  await user.click(screen.getAllByRole("button", { name: "More" })[0]!);
  await user.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
  const dialog = screen.getByRole("dialog", { name: "Remove Active account?" });
  return { user, dialog, removeActiveNativeAccount };
}

function nativeMode(
  observedAccount: IntegrationModeStatusResponse["observedAccount"],
): IntegrationModeStatusResponse {
  return {
    apiVersion: 1,
    activeAccountId: observedAccount?.accountId ?? null,
    available: true,
    errorCode: null,
    mode: "native-manual",
    observedAccount,
  };
}

describe("OverviewScreen interactions", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("orders account actions from primary acquisition to bulk refresh", async () => {
    installRendererApi({
      getIntegrationMode: vi.fn().mockResolvedValue(nativeMode(null)),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    const { container } = render(<OverviewScreen />);
    await screen.findByText("Authorized accounts");

    expect(
      Array.from(container.querySelectorAll(".accounts-toolbar__actions > button"), (button) =>
        button.textContent?.trim(),
      ),
    ).toEqual(["Add account", "Import credential file", "Refresh all limits"]);
  });

  it.each([
    {
      caseName: "all blocked",
      response: {
        apiVersion: 1,
        result: "native-blocked",
        imported: 0,
        updated: 0,
        failed: 1,
        conflicts: 0,
        blockedNative: 1,
      } as const,
      text: /Imported or updated 0 account\(s\); 1 failed, including 1 currently used by Codex/u,
    },
    {
      caseName: "mixed import",
      response: {
        apiVersion: 1,
        result: "partial",
        imported: 1,
        updated: 0,
        failed: 1,
        conflicts: 0,
        blockedNative: 1,
      } as const,
      text: /Imported or updated 1 account\(s\); 1 failed, including 1 currently used by Codex/u,
    },
    {
      caseName: "unavailable native state",
      response: {
        apiVersion: 1,
        result: "native-status-blocked",
        imported: 0,
        updated: 0,
        failed: 1,
        conflicts: 0,
        blockedNativeUnavailable: 1,
      } as const,
      text: /native Codex session could not be verified.*Check or recover/u,
    },
  ])("explains $caseName credential-file imports", async ({ response, text }) => {
    const importCredentialFile = vi
      .fn<RendererApi["importCredentialFile"]>()
      .mockResolvedValue(response);
    installRendererApi({
      getIntegrationMode: vi.fn().mockResolvedValue(nativeMode(null)),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
      importCredentialFile,
    });
    render(<OverviewScreen />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Import credential file" }));

    expect(await screen.findByText(text)).toBeInstanceOf(HTMLElement);
    expect(importCredentialFile).toHaveBeenCalledOnce();
  });

  it("explains a token-update timeout after a native account switch attempt", async () => {
    const account: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      email: "candidate@example.com",
      enabled: true,
      id: FLOW_ID,
      status: "ready",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: "background-work-timeout",
      failurePhase: "preflight",
      outcome: null,
      status: nativeMode(null),
    });
    installRendererApi({
      activateNativeAccount,
      getIntegrationMode: vi.fn().mockResolvedValue(nativeMode(null)),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [account] }),
    });

    const user = userEvent.setup();
    render(<OverviewScreen />);
    await user.click(await screen.findByRole("button", { name: "Use and restart Codex" }));

    expect(await screen.findByText(/Token updates did not finish in time/u)).toBeTruthy();
    expect(activateNativeAccount).toHaveBeenCalledWith(FLOW_ID);
  });

  it("reads the native guard to explain a rejected switch action", async () => {
    const account: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      email: "candidate@example.com",
      enabled: true,
      id: FLOW_ID,
      status: "ready",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const activateNativeAccount = vi
      .fn<RendererApi["activateNativeAccount"]>()
      .mockRejectedValue(new Error("Native credential ownership could not be verified"));
    const getNativeSwitchGuardStatus = vi
      .fn<RendererApi["getNativeSwitchGuardStatus"]>()
      .mockResolvedValue({ apiVersion: 1, state: "ownership-unverified" });
    installRendererApi({
      activateNativeAccount,
      getNativeSwitchGuardStatus,
      getIntegrationMode: vi.fn().mockResolvedValue(nativeMode(null)),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [account] }),
    });

    const user = userEvent.setup();
    render(<OverviewScreen />);
    await user.click(await screen.findByRole("button", { name: "Use and restart Codex" }));

    expect(
      await screen.findByText(/safety of changing sign-in data could not be verified/u),
    ).toBeTruthy();
    expect(getNativeSwitchGuardStatus).toHaveBeenCalledOnce();
  });

  it("offers explicit automatic recovery and native transition when integration is offline", async () => {
    const account: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      email: "owner@example.com",
      enabled: true,
      id: FLOW_ID,
      status: "ready",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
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
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: FLOW_ID,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [account] }),
    });

    render(<OverviewScreen />);

    expect(
      (await screen.findByRole("link", { name: "Resume automatic selection" })).getAttribute(
        "href",
      ),
    ).toBe("#/integration?mode=automatic-router");
    expect(screen.getByRole("link", { name: "Switch to native manual" }).getAttribute("href")).toBe(
      "#/integration?mode=native-manual",
    );
  });

  it("restarts Codex from the overview while automatic switching is active", async () => {
    const account: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      email: "owner@example.com",
      enabled: true,
      id: FLOW_ID,
      status: "ready",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const restartCodex = vi.fn<RendererApi["restartCodex"]>().mockResolvedValue({
      apiVersion: 1,
      historyOutcome: "not-requested",
      outcome: "restarted",
    });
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
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: true,
        cli: "found",
        code: "connected-and-healthy",
        configExists: true,
        managed: true,
        restartRequired: false,
        router: "healthy",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        activeAccountId: FLOW_ID,
        apiVersion: 1,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [account] }),
      restartCodex,
    });

    const user = userEvent.setup();
    render(<OverviewScreen />);
    const button = await screen.findByRole("button", { name: "Restart Codex" });
    expect(screen.getByText(/closes the entire ChatGPT desktop app/u)).toBeTruthy();
    await user.click(button);

    await waitFor(() => expect(restartCodex).toHaveBeenCalledWith(false));
    expect(await screen.findByText("Codex restarted successfully.")).toBeTruthy();
  });

  it("sorts compact account rows by the persisted creation-date preference", async () => {
    const older: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      displayName: "Older account",
      email: "older@example.com",
      enabled: true,
      id: FLOW_ID,
      status: "ready",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const newer: AccountDto = {
      ...older,
      createdAt: "2026-08-10T00:00:00.000Z",
      displayName: "Newer account",
      email: "newer@example.com",
      id: REPLACEMENT_ID,
      updatedAt: "2026-08-10T00:00:00.000Z",
    };
    installRendererApi({
      getIntegrationMode: vi.fn().mockResolvedValue(nativeMode(null)),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [older, newer] }),
    });

    const user = userEvent.setup();
    const { container } = render(<OverviewScreen />);
    await screen.findByText("Newer account");

    const rowIds = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(".overview-account-table [data-account-id]"),
      ).map((row) => row.dataset["accountId"]);
    expect(rowIds()).toEqual([REPLACEMENT_ID, FLOW_ID]);

    const addedHeader = screen.getByRole("button", { name: "Sort by Added" });
    expect(addedHeader.closest('[role="columnheader"]')?.getAttribute("aria-sort")).toBe(
      "descending",
    );
    await user.click(addedHeader);
    expect(rowIds()).toEqual([FLOW_ID, REPLACEMENT_ID]);
    expect(window.localStorage.getItem("codex-switcher.overview-account-sort")).toBe("added-asc");
    expect(addedHeader.closest('[role="columnheader"]')?.getAttribute("aria-sort")).toBe(
      "ascending",
    );
    expect(screen.queryByRole("combobox", { name: "Sort accounts" })).toBeNull();
  });

  it("revalidates stale quota after native credential reconciliation", async () => {
    const quota = (assessment: "fresh" | "stale", remainingPercent: number) => ({
      assessment,
      availability: "available" as const,
      capturedAt: "2026-08-11T12:00:00.000Z",
      resetCredits: null,
      staleAfter: assessment === "fresh" ? "2026-08-11T13:05:00.000Z" : "2026-08-11T12:05:00.000Z",
      windows: [
        {
          absolute: null,
          confidence: "exact" as const,
          durationSeconds: 604_800,
          kind: "weekly" as const,
          limitId: "codex",
          observedAt: "2026-08-11T12:00:00.000Z",
          remainingPercent,
          resetsAt: "2026-08-18T12:00:00.000Z",
          source: "upstream" as const,
          state: "available" as const,
          usedPercent: 100 - remainingPercent,
        },
      ],
    });
    const staleAccount: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      displayName: "Ayla Bell",
      email: "ayla@example.com",
      enabled: true,
      id: FLOW_ID,
      quota: quota("stale", 100),
      status: "ready",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const freshAccount: AccountDto = { ...staleAccount, quota: quota("fresh", 32) };
    let refreshed = false;
    const listAccounts = vi.fn<RendererApi["listAccounts"]>(() =>
      Promise.resolve({ apiVersion: 1, accounts: [refreshed ? freshAccount : staleAccount] }),
    );
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>(() => {
      refreshed = true;
      return Promise.resolve({ apiVersion: 1, account: freshAccount, result: "refreshed" });
    });
    installRendererApi({
      getIntegrationMode: vi.fn().mockResolvedValue(
        nativeMode({
          state: "matched",
          accountId: FLOW_ID,
          displayName: "Ayla Bell",
          email: "ayla@example.com",
          importAvailable: false,
        }),
      ),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts,
      refreshQuota,
    });

    render(<OverviewScreen />);

    await waitFor(() => expect(refreshQuota).toHaveBeenCalledWith(FLOW_ID, "window-focus"));
    await waitFor(() => expect(screen.getByText("32%")).toBeTruthy());
  });

  it("publishes each focus result while another account remains pending and bounds submissions", async () => {
    const first = staleFocusAccount();
    const second = staleFocusAccount(REPLACEMENT_ID, "Second focus account");
    const fresh = { ...first, quota: replacementQuota(73) };
    let resolveFirst!: (value: Awaited<ReturnType<RendererApi["refreshQuota"]>>) => void;
    let resolveSecond!: (value: Awaited<ReturnType<RendererApi["refreshQuota"]>>) => void;
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>(
      (id) =>
        new Promise((resolve) => {
          if (id === first.id) resolveFirst = resolve;
          else resolveSecond = resolve;
        }),
    );
    installFocusAccounts([first, second], { refreshQuota });
    render(<OverviewScreen />);

    await waitFor(() => expect(refreshQuota).toHaveBeenCalledOnce());
    expect(refreshQuota).toHaveBeenCalledWith(first.id, "window-focus");
    act(() => {
      resolveFirst({ apiVersion: 1, account: fresh, result: "refreshed" });
    });
    await screen.findByText("73%");
    expect(refreshQuota).toHaveBeenCalledTimes(2);
    expect(refreshQuota).toHaveBeenLastCalledWith(second.id, "window-focus");

    await act(async () => {
      resolveSecond({ apiVersion: 1, account: second, result: "failed", reason: "probe-network" });
      await Promise.resolve();
    });
  });

  it("refreshes quota when unrelated routing diagnostics fail", async () => {
    const account = staleFocusAccount();
    const fresh = { ...account, quota: replacementQuota(64) };
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>().mockResolvedValue({
      apiVersion: 1,
      account: fresh,
      result: "refreshed",
    });
    installFocusAccounts([account], {
      getRoutingStatus: vi.fn().mockRejectedValue(new Error("Routing status unavailable")),
      refreshQuota,
    });
    render(<OverviewScreen />);

    await screen.findByText("64%");
    expect(refreshQuota).toHaveBeenCalledWith(account.id, "window-focus");
  });

  it.each(["queue-full", "cancelled"] as const)(
    "does not suppress another focus after an unadmitted %s probe",
    async (result) => {
      const account = staleFocusAccount();
      const fresh = { ...account, quota: replacementQuota(81) };
      const refreshQuota = vi
        .fn<RendererApi["refreshQuota"]>()
        .mockResolvedValueOnce({ apiVersion: 1, account, result, reason: "not-admitted" })
        .mockResolvedValue({ apiVersion: 1, account: fresh, result: "refreshed" });
      installFocusAccounts([account], { refreshQuota });
      render(<OverviewScreen />);
      await waitFor(() => expect(refreshQuota).toHaveBeenCalledOnce());
      await act(async () => {
        await Promise.resolve();
        window.dispatchEvent(new Event("focus"));
      });

      await screen.findByText("81%");
      expect(refreshQuota).toHaveBeenCalledTimes(2);
    },
  );

  it("continues the focus pool after an IPC failure and retries that account on the next focus", async () => {
    const first = staleFocusAccount();
    const second = staleFocusAccount(REPLACEMENT_ID, "Second focus account");
    const refreshQuota = vi
      .fn<RendererApi["refreshQuota"]>()
      .mockRejectedValueOnce(new Error("IPC unavailable"))
      .mockResolvedValueOnce({
        apiVersion: 1,
        account: second,
        result: "failed",
        reason: "probe-network",
      })
      .mockResolvedValue({
        apiVersion: 1,
        account: { ...first, quota: replacementQuota(91) },
        result: "refreshed",
      });
    installFocusAccounts([first, second], { refreshQuota });
    render(<OverviewScreen />);
    await waitFor(() => expect(refreshQuota).toHaveBeenCalledTimes(2));
    await act(async () => {
      await Promise.resolve();
      window.dispatchEvent(new Event("focus"));
    });

    await screen.findByText("91%");
    expect(refreshQuota).toHaveBeenCalledTimes(3);
    expect(refreshQuota).toHaveBeenLastCalledWith(first.id, "window-focus");
  });

  it("keeps native reconciliation as a prerequisite for quota probes", async () => {
    const account = staleFocusAccount();
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>();
    installFocusAccounts([account], {
      getIntegrationMode: vi.fn().mockRejectedValue(new Error("Native identity unverified")),
      refreshQuota,
    });
    render(<OverviewScreen />);

    await screen.findByText("Focus account");
    await act(async () => Promise.resolve());
    expect(refreshQuota).not.toHaveBeenCalled();
  });

  it("shows cached accounts before delayed native reconciliation without starting a quota probe", async () => {
    const account = staleFocusAccount();
    let resolveMode!: (value: IntegrationModeStatusResponse) => void;
    const mode = new Promise<IntegrationModeStatusResponse>((resolve) => {
      resolveMode = resolve;
    });
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>().mockResolvedValue({
      apiVersion: 1,
      account: { ...account, quota: replacementQuota(81) },
      result: "refreshed",
    });
    installFocusAccounts([account], {
      getIntegrationMode: vi.fn().mockReturnValue(mode),
      refreshQuota,
    });
    render(<OverviewScreen />);

    await screen.findByText("Focus account");
    expect(refreshQuota).not.toHaveBeenCalled();
    await act(async () => {
      resolveMode(nativeMode(null));
      await Promise.resolve();
    });
    await screen.findByText("81%");
    expect(refreshQuota).toHaveBeenCalledOnce();
  });

  it("does not submit the remaining focus pool after the screen unmounts", async () => {
    const first = staleFocusAccount();
    const second = staleFocusAccount(REPLACEMENT_ID, "Second focus account");
    let resolve!: (value: Awaited<ReturnType<RendererApi["refreshQuota"]>>) => void;
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    installFocusAccounts([first, second], { refreshQuota });
    const { unmount } = render(<OverviewScreen />);
    await waitFor(() => expect(refreshQuota).toHaveBeenCalledOnce());
    unmount();
    await act(async () => {
      resolve({ apiVersion: 1, account: first, result: "refreshed" });
      await Promise.resolve();
    });
    expect(refreshQuota).toHaveBeenCalledOnce();
  });

  it("coalesces background quota invalidations without depending on routing reads", async () => {
    const account = { ...staleFocusAccount(), quota: replacementQuota(15) };
    let current = account;
    let usageListener: (() => void) | undefined;
    const listAccounts = vi.fn<RendererApi["listAccounts"]>(() =>
      Promise.resolve({ apiVersion: 1, accounts: [current] }),
    );
    installFocusAccounts([account], {
      listAccounts,
      getRoutingStatus: vi.fn().mockRejectedValue(new Error("Routing status unavailable")),
      onUsageChanged: (listener) => {
        usageListener = listener;
        return () => undefined;
      },
    });
    render(<OverviewScreen />);
    await screen.findByText("15%");
    await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(2));
    current = { ...account, quota: replacementQuota(92) };
    act(() => {
      for (let index = 0; index < 10; index += 1) usageListener?.();
    });

    await screen.findByText("92%");
    expect(listAccounts).toHaveBeenCalledTimes(3);
  });

  it("does not let an older event list overwrite a newer event list", async () => {
    const old = { ...staleFocusAccount(), quota: replacementQuota(15) };
    const fresh = { ...old, quota: replacementQuota(81) };
    let resolveOld!: (value: Awaited<ReturnType<RendererApi["listAccounts"]>>) => void;
    let usageListener: (() => void) | undefined;
    const listAccounts = vi
      .fn<RendererApi["listAccounts"]>()
      .mockResolvedValueOnce({ apiVersion: 1, accounts: [old] })
      .mockResolvedValueOnce({ apiVersion: 1, accounts: [old] })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue({ apiVersion: 1, accounts: [fresh] });
    installFocusAccounts([old], {
      listAccounts,
      onUsageChanged: (listener) => {
        usageListener = listener;
        return () => undefined;
      },
    });
    render(<OverviewScreen />);
    await screen.findByText("15%");
    act(() => usageListener?.());
    await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(3));
    act(() => usageListener?.());
    await screen.findByText("81%");
    await act(async () => {
      resolveOld({ apiVersion: 1, accounts: [old] });
      await Promise.resolve();
    });
    expect(screen.getByText("81%")).toBeTruthy();
    expect(screen.queryByText("15%")).toBeNull();
  });

  it("does not let an older event list overwrite a progressively refreshed row", async () => {
    const stale = staleFocusAccount();
    const old = { ...stale, quota: replacementQuota(15) };
    const fresh = { ...old, quota: replacementQuota(81) };
    let resolveOld!: (value: Awaited<ReturnType<RendererApi["listAccounts"]>>) => void;
    let usageListener: (() => void) | undefined;
    const listAccounts = vi
      .fn<RendererApi["listAccounts"]>()
      .mockResolvedValueOnce({ apiVersion: 1, accounts: [old] })
      .mockResolvedValueOnce({ apiVersion: 1, accounts: [old] })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue({ apiVersion: 1, accounts: [stale] });
    installFocusAccounts([old], {
      listAccounts,
      refreshQuota: vi
        .fn()
        .mockResolvedValue({ apiVersion: 1, account: fresh, result: "refreshed" }),
      onUsageChanged: (listener) => {
        usageListener = listener;
        return () => undefined;
      },
    });
    render(<OverviewScreen />);
    await screen.findByText("15%");
    act(() => usageListener?.());
    await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(3));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByText("81%");
    await act(async () => {
      resolveOld({ apiVersion: 1, accounts: [old] });
      await Promise.resolve();
    });
    expect(screen.getByText("81%")).toBeTruthy();
    expect(screen.queryByText("15%")).toBeNull();
  });

  it("does not let an older quota response clear a newer Attention state", async () => {
    const stale = staleFocusAccount();
    const fresh = { ...stale, quota: replacementQuota(81) };
    const attention = { ...fresh, status: "reauth-required" as const };
    let resolveQuota!: (value: Awaited<ReturnType<RendererApi["refreshQuota"]>>) => void;
    let usageListener: (() => void) | undefined;
    const listAccounts = vi
      .fn<RendererApi["listAccounts"]>()
      .mockResolvedValueOnce({ apiVersion: 1, accounts: [stale] })
      .mockResolvedValueOnce({ apiVersion: 1, accounts: [stale] })
      .mockResolvedValue({ apiVersion: 1, accounts: [attention] });
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>(
      () =>
        new Promise((resolve) => {
          resolveQuota = resolve;
        }),
    );
    installFocusAccounts([stale], {
      listAccounts,
      refreshQuota,
      onUsageChanged: (listener) => {
        usageListener = listener;
        return () => undefined;
      },
    });
    const { container } = render(<OverviewScreen />);
    await waitFor(() => expect(refreshQuota).toHaveBeenCalledOnce());
    act(() => usageListener?.());
    const attentionRow = () =>
      container.querySelector(`.account-list--attention [data-account-id="${stale.id}"]`);
    await waitFor(() => expect(attentionRow()).not.toBeNull());
    await act(async () => {
      resolveQuota({ apiVersion: 1, account: fresh, result: "refreshed" });
      await Promise.resolve();
    });
    // A conflicting response requests one coalesced authoritative reread rather
    // than guessing freshness from timestamps or replacing the Attention row.
    await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(4));
    expect(attentionRow()).not.toBeNull();
  });

  it("does not let the initial account read overwrite a newer focus read", async () => {
    const old = { ...staleFocusAccount(), quota: replacementQuota(15) };
    const fresh = { ...old, quota: replacementQuota(81) };
    let resolveInitial!: (value: Awaited<ReturnType<RendererApi["listAccounts"]>>) => void;
    const listAccounts = vi
      .fn<RendererApi["listAccounts"]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitial = resolve;
          }),
      )
      .mockResolvedValue({ apiVersion: 1, accounts: [fresh] });
    installFocusAccounts([old], { listAccounts });
    render(<OverviewScreen />);
    await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(2));
    await act(async () => {
      resolveInitial({ apiVersion: 1, accounts: [old] });
      await Promise.resolve();
    });
    await screen.findByText("81%");
    expect(screen.queryByText("15%")).toBeNull();
  });

  it.each([false, true])(
    "reconciles its own quota invalidation and continues current eligible focus accounts (remaining Attention: %s)",
    async (remainingNeedsAttention) => {
      const first = staleFocusAccount();
      const second = staleFocusAccount(REPLACEMENT_ID, "Second focus account");
      const third = staleFocusAccount(ALTERNATIVE_ID, "Third focus account");
      let current: AccountDto[] = [first, second, third];
      let usageListener: (() => void) | undefined;
      let resolveSecond!: (value: Awaited<ReturnType<RendererApi["refreshQuota"]>>) => void;
      const fresh = (account: AccountDto) => ({ ...account, quota: replacementQuota(81) });
      const listAccounts = vi.fn<RendererApi["listAccounts"]>(() =>
        Promise.resolve({ apiVersion: 1, accounts: current }),
      );
      const refreshQuota = vi.fn<RendererApi["refreshQuota"]>((id) => {
        if (id === second.id)
          return new Promise((resolve) => {
            resolveSecond = resolve;
          });
        const row = fresh(id === first.id ? first : third);
        current = current.map((entry) => (entry.id === id ? row : entry));
        if (remainingNeedsAttention && id === first.id) {
          current = current.map((entry) =>
            entry.id === third.id ? { ...entry, status: "reauth-required" } : entry,
          );
        }
        // Reproduce main's quota-commit event, not a separate manual focus.
        usageListener?.();
        return Promise.resolve({ apiVersion: 1, account: row, result: "refreshed" });
      });
      installFocusAccounts(current, {
        listAccounts,
        refreshQuota,
        onUsageChanged: (listener) => {
          usageListener = listener;
          return () => undefined;
        },
      });
      const { container } = render(<OverviewScreen />);
      await waitFor(() => expect(refreshQuota).toHaveBeenCalledTimes(2));
      // A's 100ms coalesced event read completes while slow B is in flight.
      await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(3));
      await act(async () => {
        const row = fresh(second);
        current = current.map((entry) => (entry.id === second.id ? row : entry));
        usageListener?.();
        resolveSecond({ apiVersion: 1, account: row, result: "refreshed" });
        await Promise.resolve();
      });
      await waitFor(() => expect(listAccounts.mock.calls.length).toBeGreaterThanOrEqual(4));
      if (remainingNeedsAttention) {
        expect(refreshQuota.mock.calls.map(([id]) => id)).toEqual([first.id, second.id]);
        expect(
          container.querySelector(`.account-list--attention [data-account-id="${third.id}"]`),
        ).not.toBeNull();
      } else {
        await waitFor(() => expect(refreshQuota).toHaveBeenCalledWith(third.id, "window-focus"));
        expect(refreshQuota.mock.calls.map(([id]) => id)).toEqual([first.id, second.id, third.id]);
      }
    },
  );

  it.each(["queue-full", "cancelled"] as const)(
    "visits a %s account only once while reconciling the remaining focus batch",
    async (result) => {
      const first = staleFocusAccount();
      const second = staleFocusAccount(REPLACEMENT_ID, "Second focus account");
      const third = staleFocusAccount(ALTERNATIVE_ID, "Third focus account");
      let current: AccountDto[] = [first, second, third];
      let usageListener: (() => void) | undefined;
      let resolveSecond!: (value: Awaited<ReturnType<RendererApi["refreshQuota"]>>) => void;
      const listAccounts = vi.fn<RendererApi["listAccounts"]>(() =>
        Promise.resolve({ apiVersion: 1, accounts: current }),
      );
      const refreshQuota = vi.fn<RendererApi["refreshQuota"]>((id) => {
        if (id === first.id) return Promise.resolve({ apiVersion: 1, account: first, result });
        if (id === second.id)
          return new Promise((resolve) => {
            resolveSecond = resolve;
          });
        const row = { ...third, quota: replacementQuota(81) };
        current = current.map((entry) => (entry.id === third.id ? row : entry));
        return Promise.resolve({ apiVersion: 1, account: row, result: "refreshed" });
      });
      installFocusAccounts(current, {
        listAccounts,
        refreshQuota,
        onUsageChanged: (listener) => {
          usageListener = listener;
          return () => undefined;
        },
      });
      render(<OverviewScreen />);
      await waitFor(() => expect(refreshQuota).toHaveBeenCalledTimes(2));
      act(() => usageListener?.());
      await waitFor(() => expect(listAccounts).toHaveBeenCalledTimes(3));
      await act(async () => {
        const row = { ...second, quota: replacementQuota(81) };
        current = current.map((entry) => (entry.id === second.id ? row : entry));
        resolveSecond({ apiVersion: 1, account: row, result: "refreshed" });
        await Promise.resolve();
      });
      await waitFor(() => expect(refreshQuota).toHaveBeenCalledWith(third.id, "window-focus"));
      expect(refreshQuota.mock.calls.map(([id]) => id)).toEqual([first.id, second.id, third.id]);
    },
  );

  it("reconciles the highlighted automatic account after routed usage changes", async () => {
    const exhausted: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      displayName: "Exhausted account",
      email: "exhausted@example.com",
      enabled: true,
      id: FLOW_ID,
      status: "quota-exhausted",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const fallback: AccountDto = {
      ...exhausted,
      displayName: "Working fallback",
      email: "fallback@example.com",
      id: REPLACEMENT_ID,
      status: "ready",
    };
    let usageListener: (() => void) | undefined;
    let activeAccountId = FLOW_ID;
    const getRoutingStatus = vi.fn<RendererApi["getRoutingStatus"]>(() =>
      Promise.resolve({
        accountPoolMode: "compatible",
        activeAccountId,
        apiVersion: 1,
        automaticStrategy: "active-first",
        customAccountIds: [],
        globalPinAccountId: null,
        maxRetryAttempts: 6,
        mode: "automatic",
        requireModelCompatibility: true,
        retryCapacityErrors: true,
        retryTransientErrors: true,
      }),
    );
    const unsubscribe = vi.fn();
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
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: true,
        cli: "found",
        code: "connected-and-healthy",
        configExists: true,
        managed: true,
        restartRequired: false,
        router: "healthy",
      }),
      getRoutingStatus,
      listAccounts: vi.fn().mockResolvedValue({
        apiVersion: 1,
        accounts: [exhausted, fallback],
      }),
      onUsageChanged: vi.fn<RendererApi["onUsageChanged"]>((listener) => {
        usageListener = listener;
        return unsubscribe;
      }),
    });

    const { container, unmount } = render(<OverviewScreen />);
    await screen.findByText(/Last selected account: Exhausted account\./u);
    expect(container.querySelector(`[data-account-id="${FLOW_ID}"]`)?.className).toContain(
      "overview-account-row--active",
    );

    activeAccountId = REPLACEMENT_ID;
    if (usageListener === undefined) throw new Error("Usage listener was not registered");
    act(() => usageListener?.());

    await screen.findByText(/Last selected account: Working fallback\./u);
    expect(container.querySelector(`[data-account-id="${REPLACEMENT_ID}"]`)?.className).toContain(
      "overview-account-row--active",
    );
    expect(getRoutingStatus.mock.calls.length).toBeGreaterThanOrEqual(2);

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("refreshes the account quota after a confirmed reset completes", async () => {
    const quota = (remainingPercent: number, availableCount: number) => ({
      assessment: "fresh" as const,
      availability: "available" as const,
      capturedAt: "2026-08-23T00:00:00.000Z",
      resetCredits: { availableCount, nextExpiresAt: null },
      staleAfter: "2026-08-23T01:00:00.000Z",
      windows: [
        {
          absolute: null,
          confidence: "exact" as const,
          durationSeconds: 604_800,
          kind: "weekly" as const,
          observedAt: "2026-08-23T00:00:00.000Z",
          remainingPercent,
          resetsAt: "2026-08-30T00:00:00.000Z",
          source: "upstream" as const,
          state: "available" as const,
          usedPercent: 100 - remainingPercent,
        },
      ],
    });
    const beforeReset: AccountDto = {
      createdAt: "2026-08-01T00:00:00.000Z",
      displayName: "Reset account",
      email: "reset@example.com",
      enabled: true,
      id: FLOW_ID,
      quota: quota(20, 1),
      status: "ready",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const afterReset: AccountDto = { ...beforeReset, quota: quota(100, 0) };
    let refreshed = false;
    const listAccounts = vi.fn<RendererApi["listAccounts"]>(() =>
      Promise.resolve({ apiVersion: 1, accounts: [refreshed ? afterReset : beforeReset] }),
    );
    const consumeQuotaReset = vi.fn<RendererApi["consumeQuotaReset"]>().mockResolvedValue({
      account: beforeReset,
      apiVersion: 1,
      outcome: "reset",
    });
    const refreshQuota = vi.fn<RendererApi["refreshQuota"]>(() => {
      refreshed = true;
      return Promise.resolve({ account: afterReset, apiVersion: 1, result: "refreshed" });
    });
    installRendererApi({
      consumeQuotaReset,
      getIntegrationMode: vi.fn().mockResolvedValue(nativeMode(null)),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts,
      refreshQuota,
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);

    const user = userEvent.setup();
    render(<OverviewScreen />);
    await screen.findByText("20%");
    await user.click(screen.getByRole("button", { name: "Use reset credit" }));

    await waitFor(() => expect(consumeQuotaReset).toHaveBeenCalledWith(FLOW_ID));
    await waitFor(() => expect(refreshQuota).toHaveBeenCalledWith(FLOW_ID));
    expect(consumeQuotaReset.mock.invocationCallOrder[0]).toBeLessThan(
      refreshQuota.mock.invocationCallOrder[0] ?? 0,
    );
    expect(await screen.findByText("100%")).toBeTruthy();
  });

  it("starts, copies, and cancels a browser authorization without trapping the UI", async () => {
    const listAccounts = vi
      .fn<RendererApi["listAccounts"]>()
      .mockResolvedValue({ apiVersion: 1, accounts: [] });
    const startAuthorization = vi.fn<RendererApi["startAuthorization"]>().mockResolvedValue({
      apiVersion: 1,
      authorizationUrl: "https://auth.openai.com/authorize?fixture=1",
      browser: "opened",
      flowId: FLOW_ID,
    });
    const getAuthorizationStatus = vi
      .fn<RendererApi["getAuthorizationStatus"]>()
      .mockResolvedValue({ apiVersion: 1, flowId: FLOW_ID, state: "pending" });
    const copyAuthorizationUrl = vi
      .fn<RendererApi["copyAuthorizationUrl"]>()
      .mockResolvedValue({ apiVersion: 1, copied: true, flowId: FLOW_ID });
    const cancelAuthorization = vi
      .fn<RendererApi["cancelAuthorization"]>()
      .mockResolvedValue({ apiVersion: 1, cancelled: true, flowId: FLOW_ID });

    installRendererApi({
      cancelAuthorization,
      copyAuthorizationUrl,
      getAuthorizationStatus,
      getIntegrationMode: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        available: true,
        errorCode: null,
        mode: "automatic-router",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts,
      startAuthorization,
    });

    const user = userEvent.setup();
    const { container } = render(<OverviewScreen setupGuideFirstLaunch />);
    const overview = container.querySelector(".overview-panel");
    expect(overview?.firstElementChild?.classList.contains("setup-guide")).toBe(true);
    expect(screen.getByRole("button", { name: /First setup/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );

    await user.click(await screen.findByRole("button", { name: "Add account" }));

    expect(startAuthorization).toHaveBeenCalledWith(undefined);
    expect(
      await screen.findByDisplayValue("https://auth.openai.com/authorize?fixture=1"),
    ).toBeInstanceOf(HTMLInputElement);

    await user.click(screen.getByRole("button", { name: "Copy authorization link" }));
    await waitFor(() => expect(copyAuthorizationUrl).toHaveBeenCalledWith(FLOW_ID));
    expect(await screen.findByText("Authorization link copied.")).toBeInstanceOf(HTMLElement);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancelAuthorization).toHaveBeenCalledWith(FLOW_ID));
    expect(screen.queryByDisplayValue("https://auth.openai.com/authorize?fixture=1")).toBeNull();
    expect(screen.getByText("Authorization cancelled.")).toBeInstanceOf(HTMLElement);
  });

  it("places the collapsed guide after the accounts on later launches", async () => {
    installRendererApi({
      getIntegrationMode: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        available: true,
        errorCode: null,
        mode: "automatic-router",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    const { container } = render(<OverviewScreen />);
    await screen.findByRole("button", { name: "Add account" });
    const overview = container.querySelector(".overview-panel");
    expect(overview?.lastElementChild?.classList.contains("setup-guide")).toBe(true);
    expect(screen.getByRole("button", { name: /First setup/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("offers to import an unmanaged native Codex account below the account actions", async () => {
    const unmanagedMode = nativeMode({
      state: "unmanaged",
      accountId: null,
      displayName: "Hai Hoa",
      email: "hai.hoa@example.com",
      importAvailable: true,
    });
    const matchedMode = nativeMode({
      state: "matched",
      accountId: FLOW_ID,
      displayName: "Hai Hoa",
      email: "hai.hoa@example.com",
      importAvailable: false,
    });
    const importNativeAccount = vi.fn<RendererApi["importNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: null,
      status: matchedMode,
    });

    installRendererApi({
      getAppStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        appVersion: "0.1.0",
        closeToTray: true,
        platform: "darwin",
        router: { errorCode: null, host: "127.0.0.1", port: 1456, state: "running" },
      }),
      getIntegrationMode: vi.fn().mockResolvedValue(unmanagedMode),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      importNativeAccount,
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    const user = userEvent.setup();
    const { container } = render(<OverviewScreen />);

    expect(await screen.findByText("Codex is signed in as Hai Hoa")).toBeInstanceOf(HTMLElement);
    expect(container.querySelector(".accounts-toolbar")?.nextElementSibling?.classList).toContain(
      "native-account-import",
    );

    await user.click(screen.getByRole("button", { name: "Import from Codex" }));

    await waitFor(() => expect(importNativeAccount).toHaveBeenCalledOnce());
    expect(await screen.findByText("The current Codex account was imported.")).toBeInstanceOf(
      HTMLElement,
    );
  });

  it("requires a safe replacement or explicit sign-out before removing the active account", async () => {
    const activeMode = nativeMode({
      state: "matched",
      accountId: FLOW_ID,
      displayName: "Expired account",
      email: "expired@example.com",
      importAvailable: false,
    });
    const replacementMode = nativeMode({
      state: "matched",
      accountId: REPLACEMENT_ID,
      displayName: "Replacement account",
      email: "replacement@example.com",
      importAvailable: false,
    });
    const accounts = [
      {
        createdAt: "2026-08-01T00:00:00.000Z",
        displayName: "Expired account",
        email: "expired@example.com",
        enabled: true,
        id: FLOW_ID,
        status: "reauth-required" as const,
        updatedAt: "2026-08-01T00:00:00.000Z",
      },
      {
        createdAt: "2026-08-01T00:00:00.000Z",
        displayName: "Replacement account",
        plan: "plus",
        email: "replacement@example.com",
        enabled: true,
        id: REPLACEMENT_ID,
        status: "ready" as const,
        updatedAt: "2026-08-01T00:00:00.000Z",
      },
    ];
    const removeActiveNativeAccount = vi
      .fn<RendererApi["removeActiveNativeAccount"]>()
      .mockResolvedValue({
        apiVersion: 1,
        errorCode: null,
        failurePhase: null,
        outcome: "restarted",
        status: replacementMode,
      });
    installRendererApi({
      getAppStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        appVersion: "0.1.0",
        closeToTray: true,
        platform: "darwin",
        router: { errorCode: null, host: "127.0.0.1", port: 1456, state: "running" },
      }),
      getIntegrationMode: vi.fn().mockResolvedValue(activeMode),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts }),
      removeActiveNativeAccount,
    });
    const user = userEvent.setup();
    render(<OverviewScreen />);

    await screen.findByText("Expired account");
    await user.click(screen.getAllByRole("button", { name: "More" })[0]!);
    await user.click(screen.getAllByRole("button", { name: "Remove" })[0]!);

    expect(screen.getByRole("dialog", { name: "Remove Expired account?" })).toBeTruthy();
    const replacementRadio = screen.getByRole<HTMLInputElement>("radio", {
      name: /Replacement account/,
    });
    expect(replacementRadio.checked).toBe(true);
    expect(within(screen.getByRole("dialog")).getByText("Plus")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove account" }));

    await waitFor(() =>
      expect(removeActiveNativeAccount).toHaveBeenCalledWith(FLOW_ID, REPLACEMENT_ID),
    );
    expect(await screen.findByText("Account removed.")).toBeTruthy();
  });

  it("shows plans and selects the main-process recommendation without removing or switching accounts", async () => {
    let resolveSelection!: (
      value: Awaited<ReturnType<RendererApi["suggestActiveAccountReplacement"]>>,
    ) => void;
    const suggest = vi.fn<RendererApi["suggestActiveAccountReplacement"]>().mockReturnValue(
      new Promise((resolve) => {
        resolveSelection = resolve;
      }),
    );
    const { user, dialog, removeActiveNativeAccount } = await openAccountRemoval(suggest);
    const choices = within(dialog);
    expect(choices.getByText("Free")).toBeTruthy();
    expect(choices.getByText("Pro 20x")).toBeTruthy();
    expect(choices.getByText("Plan unknown")).toBeTruthy();
    expect(choices.getByText("free@example.com · 100% remaining")).toBeTruthy();
    expect(choices.getByText("paid@example.com · 80% remaining")).toBeTruthy();
    expect(choices.getByText("unknown@example.com")).toBeTruthy();
    const automaticButton = choices.getByRole("button", { name: "Choose automatically" });
    expect(
      automaticButton.compareDocumentPosition(choices.getByText("What should Codex use next?")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    const free = choices.getByRole<HTMLInputElement>("radio", { name: /Free account/ });
    const paid = choices.getByRole<HTMLInputElement>("radio", { name: /Paid account/ });
    expect(free.checked).toBe(true);
    await user.click(automaticButton);
    expect(suggest).toHaveBeenCalledWith(FLOW_ID);
    expect(
      choices.getByRole<HTMLButtonElement>("button", { name: "Selecting an account…" }).disabled,
    ).toBe(true);
    expect(
      choices.getByRole<HTMLButtonElement>("button", { name: "Remove account" }).disabled,
    ).toBe(true);
    expect(free.disabled).toBe(true);
    await act(() =>
      Promise.resolve(resolveSelection({ apiVersion: 1, replacementAccountId: ALTERNATIVE_ID })),
    );
    await waitFor(() => expect(paid.checked).toBe(true));
    expect(removeActiveNativeAccount).not.toHaveBeenCalled();
    await user.click(free);
    expect(free.checked).toBe(true);
    expect(removeActiveNativeAccount).not.toHaveBeenCalled();
    await user.click(automaticButton);
    await waitFor(() => expect(paid.checked).toBe(true));
    removeActiveNativeAccount.mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: {
        apiVersion: 1,
        mode: "automatic-router",
        activeAccountId: ALTERNATIVE_ID,
        available: true,
        errorCode: null,
      },
    });
    await user.click(choices.getByRole("button", { name: "Remove account" }));
    await waitFor(() =>
      expect(removeActiveNativeAccount).toHaveBeenCalledWith(FLOW_ID, ALTERNATIVE_ID),
    );
  });

  it.each([
    { result: "none", message: /No suitable account is available/, replacements: true },
    { result: "self", message: /No suitable account is available/, replacements: true },
    { result: "missing", message: /No suitable account is available/, replacements: true },
    { result: "failure", message: /Automatic selection failed/, replacements: true },
    { result: "none", message: /No suitable account is available/, replacements: false },
  ])(
    "explains $result selection with replacements=$replacements without clearing a manual choice",
    async ({ result, message, replacements }) => {
      const suggest = vi.fn<RendererApi["suggestActiveAccountReplacement"]>();
      if (result === "failure") suggest.mockRejectedValue(new Error("Read failed"));
      else
        suggest.mockResolvedValue({
          apiVersion: 1,
          replacementAccountId:
            result === "self"
              ? FLOW_ID
              : result === "missing"
                ? "55555555-5555-4555-8555-555555555555"
                : null,
        });
      const { user, dialog, removeActiveNativeAccount } = await openAccountRemoval(
        suggest,
        replacements,
      );
      const choices = within(dialog);
      const paid = replacements
        ? choices.getByRole<HTMLInputElement>("radio", { name: /Paid account/ })
        : null;
      if (paid !== null) await user.click(paid);
      await user.click(choices.getByRole("button", { name: "Choose automatically" }));
      await waitFor(() => expect(choices.getByRole("alert").textContent).toMatch(message));
      if (paid !== null) expect(paid.checked).toBe(true);
      else
        expect(
          choices.getByRole<HTMLButtonElement>("button", { name: "Remove account" }).disabled,
        ).toBe(true);
      expect(removeActiveNativeAccount).not.toHaveBeenCalled();
    },
  );
});
