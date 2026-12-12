// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AccountDto,
  IntegrationModeStatusResponse,
  IntegrationStatusResponse,
  RendererApi,
  SessionHistoryStatusResponse,
} from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../../test/install-renderer-api.js";
import {
  IntegrationPanel,
  IntegrationScreen,
  type IntegrationPanelProps,
} from "./integration-screen.js";

const NOT_CONNECTED: IntegrationStatusResponse = {
  apiVersion: 1,
  bound: false,
  cli: "found",
  code: "not-connected",
  configExists: false,
  managed: false,
  restartRequired: false,
  router: "not-checked",
};

const HISTORY: SessionHistoryStatusResponse = {
  apiVersion: 1,
  backupAvailable: false,
  forward: {
    jsonlFilesMatched: 0,
    jsonlFilesScanned: 0,
    jsonlRecordsMatched: 0,
    methods: [],
    sourceProvider: "openai",
    sqliteDatabasesMatched: 0,
    sqliteDatabasesScanned: 0,
    sqliteRowsMatched: 0,
    targetProvider: "codex-switcher",
  },
  recovery: null,
  repairRequired: false,
  reverse: {
    jsonlFilesMatched: 0,
    jsonlFilesScanned: 0,
    jsonlRecordsMatched: 0,
    methods: [],
    sourceProvider: "codex-switcher",
    sqliteDatabasesMatched: 0,
    sqliteDatabasesScanned: 0,
    sqliteRowsMatched: 0,
    targetProvider: "openai",
  },
};

const FIRST_ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
const TIMESTAMP = "2026-07-27T00:00:00.000Z";

const ACCOUNTS: AccountDto[] = [
  {
    createdAt: TIMESTAMP,
    email: "first@example.com",
    enabled: true,
    id: FIRST_ACCOUNT_ID,
    status: "ready",
    updatedAt: TIMESTAMP,
  },
  {
    createdAt: TIMESTAMP,
    email: "second@example.com",
    enabled: true,
    id: SECOND_ACCOUNT_ID,
    status: "ready",
    updatedAt: TIMESTAMP,
  },
];

const ROUTING_STATUS = {
  activeAccountId: null,
  apiVersion: 1 as const,
  automaticStrategy: "active-first" as const,
  globalPinAccountId: null,
  mode: "automatic" as const,
  accountPoolMode: "compatible" as const,
  customAccountIds: [],
  requireModelCompatibility: true,
  retryTransientErrors: true,
  retryCapacityErrors: true,
  maxRetryAttempts: 6,
};

function modeStatus(
  mode: IntegrationModeStatusResponse["mode"],
  activeAccountId: string | null,
  observedAccount?: IntegrationModeStatusResponse["observedAccount"],
): IntegrationModeStatusResponse {
  return {
    activeAccountId,
    apiVersion: 1,
    available: true,
    errorCode: null,
    mode,
    ...(observedAccount === undefined ? {} : { observedAccount }),
  };
}

function historyWithMatches(direction: "forward" | "reverse"): SessionHistoryStatusResponse {
  return {
    ...HISTORY,
    [direction]: {
      ...HISTORY[direction],
      jsonlFilesMatched: 1,
      jsonlRecordsMatched: 1,
    },
  };
}

function props(overrides: Partial<IntegrationPanelProps> = {}): IntegrationPanelProps {
  return {
    error: null,
    history: HISTORY,
    historyError: null,
    historyLoading: false,
    message: null,
    onConnect: () => undefined,
    onDisconnect: () => undefined,
    onRepair: () => undefined,
    onRestartCodex: () => undefined,
    onRestoreHistory: () => undefined,
    pending: null,
    status: NOT_CONNECTED,
    ...overrides,
  };
}

describe("IntegrationPanel interactions", () => {
  afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    window.location.hash = "";
    vi.restoreAllMocks();
  });

  it("requires consent but does not gate connection on unrelated history analysis", async () => {
    const onConnect = vi.fn();
    const { rerender } = render(
      <IntegrationPanel {...props({ history: null, historyLoading: true, onConnect })} />,
    );
    const connect = screen.getByRole<HTMLButtonElement>("button", { name: "Connect Codex" });
    const consent = screen.getByRole<HTMLInputElement>("checkbox");

    expect(connect.disabled).toBe(true);
    expect(consent.disabled).toBe(false);
    expect(screen.queryByText("Analyzing local chat history…")).toBeNull();

    rerender(<IntegrationPanel {...props({ onConnect })} />);
    const enabledConsent = screen.getByRole<HTMLInputElement>("checkbox");
    const user = userEvent.setup();
    await user.click(enabledConsent);

    const enabledConnect = screen.getByRole<HTMLButtonElement>("button", {
      name: "Connect Codex",
    });
    expect(enabledConnect.disabled).toBe(false);
    await user.click(enabledConnect);
    expect(onConnect).toHaveBeenCalledOnce();
  });

  it("sends separate file-store consent only after the user confirms first setup", async () => {
    const connectIntegration = vi.fn<RendererApi["connectIntegration"]>().mockResolvedValue({
      apiVersion: 1,
      changed: false,
      errorCode: "file-store-policy-blocked",
      status: NOT_CONNECTED,
    });
    installRendererApi({
      connectIntegration,
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getIntegrationMode: vi.fn().mockResolvedValue({
        ...modeStatus("automatic-router", null),
        available: false,
        errorCode: "credential-store-unsupported",
        fileStoreSetupAvailable: true,
      }),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: ACCOUNTS }),
    });
    render(<IntegrationScreen />);
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Set up and connect",
    });
    expect(button.disabled).toBe(true);
    expect(connectIntegration).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: /local auth.json file/u }));
    await user.click(button);
    expect(connectIntegration).toHaveBeenCalledWith(true, true);
    expect(await screen.findByText(/organization's Codex settings/u)).toBeTruthy();
  });

  it("exposes disconnect directly for a healthy managed binding", async () => {
    const onDisconnect = vi.fn();
    render(
      <IntegrationPanel
        {...props({
          onDisconnect,
          status: {
            ...NOT_CONNECTED,
            bound: true,
            code: "connected-and-healthy",
            configExists: true,
            managed: true,
            router: "healthy",
          },
        })}
      />,
    );

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Turn off automatic switching" }));

    expect(onDisconnect).toHaveBeenCalledOnce();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("keeps a stopped router distinct from active routing", async () => {
    installRendererApi({
      getIntegrationStatus: vi.fn().mockResolvedValue({
        ...NOT_CONNECTED,
        managed: true,
        bound: true,
        code: "connected-router-stopped",
        router: "unreachable",
        desktopState: "not-running",
      }),
      getIntegrationMode: vi
        .fn()
        .mockResolvedValue(modeStatus("automatic-router", FIRST_ACCOUNT_ID)),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: ACCOUNTS }),
    });
    render(<IntegrationScreen />);
    expect(await screen.findByText("Codex is not running.")).toBeTruthy();
    expect(screen.queryByText("Automatic selection is active")).toBeNull();
    expect(screen.getByRole("button", { name: "Open Codex" })).toBeTruthy();
    expect(document.querySelector(".automatic-routing-state--active")).toBeNull();
  });

  it("shows a plain running status without a sign-in disclaimer", async () => {
    installRendererApi({
      getIntegrationStatus: vi
        .fn()
        .mockResolvedValue({ ...NOT_CONNECTED, desktopState: "running" }),
      getIntegrationMode: vi.fn().mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: ACCOUNTS }),
    });
    render(<IntegrationScreen />);

    const status = await screen.findByText("Codex is running.");
    expect(status.closest('[role="note"]')?.textContent).toBe("Codex is running.");
  });

  it.each(["forward", "single", "reverse"] as const)(
    "requires a separate preview and explicit action for a %s chat move",
    async (scenario) => {
      const reverse = scenario === "reverse";
      const direction = reverse ? "reverse" : "forward";
      const single = scenario === "single";
      const matches = historyWithMatches(direction);
      const readHistory = vi
        .fn<RendererApi["getSessionHistoryStatus"]>()
        .mockImplementation((detailed) =>
          Promise.resolve(
            detailed
              ? {
                  ...matches,
                  [direction]: { ...matches[direction], requiredFreeBytes: 1_234_000_000 },
                }
              : HISTORY,
          ),
        );
      const restartCodex = vi.fn<RendererApi["restartCodex"]>().mockResolvedValue({
        apiVersion: 1,
        outcome: "restarted",
        historyOutcome: "migrated",
      });
      const integrationStatus: IntegrationStatusResponse = reverse
        ? { ...NOT_CONNECTED, chatHistoryTarget: "openai" }
        : {
            ...NOT_CONNECTED,
            code: "connected-and-healthy",
            router: "healthy",
            managed: true,
            bound: true,
            chatHistoryTarget: "codex-switcher",
          };
      const disconnectIntegration = vi
        .fn<RendererApi["disconnectIntegration"]>()
        .mockResolvedValue({
          apiVersion: 1,
          changed: true,
          status: integrationStatus,
          errorCode: null,
          desktopOutcome: "restarted",
        });
      installRendererApi({
        getIntegrationStatus: vi.fn().mockResolvedValue(integrationStatus),
        getIntegrationMode: vi
          .fn()
          .mockResolvedValue(
            modeStatus(reverse ? "native-manual" : "automatic-router", FIRST_ACCOUNT_ID),
          ),
        getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
        getSessionHistoryStatus: readHistory,
        listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: ACCOUNTS }),
        restartCodex,
        disconnectIntegration,
      });
      render(<IntegrationScreen />);
      const user = userEvent.setup();
      const help = await screen.findByText(
        reverse ? "Can't see older chats?" : "Use Switcher in older chats",
      );
      expect(help.closest("details")?.open).toBe(false);
      await user.click(help);
      expect(readHistory.mock.calls).toEqual([[]]);
      if (single) {
        const input = screen.getByRole("textbox", { name: "Codex chat link" });
        await user.type(input, "bad link");
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name: "Check this chat" }).disabled,
        ).toBe(true);
        await user.clear(input);
        await user.type(input, `codex://threads/${SECOND_ACCOUNT_ID}`);
      }
      await user.click(
        screen.getByRole("button", {
          name: single ? "Check this chat" : "Check for chats to move",
        }),
      );
      expect(readHistory.mock.calls).toEqual([[], single ? [true, SECOND_ACCOUNT_ID] : [true]]);
      expect((await screen.findByText(/1\.24 (GB|gigabytes)/u)).textContent).toContain(
        "temporary rollback copy",
      );
      expect(restartCodex).not.toHaveBeenCalled();
      expect(disconnectIntegration).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole("button", {
          name: reverse
            ? "Return chats to standard mode"
            : single
              ? "Move this chat and restart"
              : "Migrate chats and restart",
        }),
      );
      if (reverse) {
        expect(disconnectIntegration).toHaveBeenCalledWith(true);
        expect(restartCodex).not.toHaveBeenCalled();
      } else {
        expect(restartCodex).toHaveBeenCalledWith(true, ...(single ? [SECOND_ACCOUNT_ID] : []));
        expect(disconnectIntegration).not.toHaveBeenCalled();
      }
    },
  );

  it("times out the history summary without blocking the mode or showing a stale warning", async () => {
    let finishExpired!: (value: SessionHistoryStatusResponse) => void;
    const expired = new Promise<SessionHistoryStatusResponse>((resolve) => {
      finishExpired = resolve;
    });
    const history = vi
      .fn<RendererApi["getSessionHistoryStatus"]>()
      .mockReturnValueOnce(expired)
      .mockResolvedValue(HISTORY);
    const timers = vi.spyOn(window, "setTimeout");
    installRendererApi({
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getIntegrationMode: vi.fn().mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: history,
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: ACCOUNTS }),
    });
    render(<IntegrationScreen />);
    await screen.findByRole("list", { name: "Choose the native Codex account" });
    const timeout = timers.mock.calls.filter(([, ms]) => ms === 10_000).at(-1)?.[0];
    if (typeof timeout !== "function") throw new Error("history timeout was not scheduled");
    await act(async () => {
      timeout();
      await Promise.resolve();
    });
    expect(history).toHaveBeenCalledOnce();
    await act(async () => {
      finishExpired({ ...HISTORY, repairRequired: true });
      await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: "Check chats again" })).toBeNull();
    expect(screen.queryByText("An interrupted chat-visibility operation needs repair.")).toBeNull();
  });

  it.each(["manual", "automatic"] as const)(
    "unblocks %s switching without waiting for or mutating chat recovery",
    async (direction) => {
      let blocked = true;
      let finishAssessment!: (value: SessionHistoryStatusResponse) => void;
      const incident = {
        ...HISTORY,
        repairRequired: true,
        backupAvailable: true,
        failureCause: "insufficient-storage" as const,
      };
      const assess = new Promise<SessionHistoryStatusResponse>((resolve) => {
        finishAssessment = resolve;
      });
      const getSessionHistoryStatus = vi.fn<RendererApi["getSessionHistoryStatus"]>((explicit) =>
        explicit ? assess : Promise.resolve(incident),
      );
      const getIntegrationStatus = vi.fn<RendererApi["getIntegrationStatus"]>(() =>
        Promise.resolve({
          ...NOT_CONNECTED,
          stoppedActionPreflight: blocked ? "codex-cli-running" : "ready",
        }),
      );
      let mode = modeStatus("native-manual", FIRST_ACCOUNT_ID);
      const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>(() =>
        Promise.resolve({
          apiVersion: 1,
          errorCode: null,
          failurePhase: null,
          outcome: "restarted",
          status: (mode = modeStatus("native-manual", SECOND_ACCOUNT_ID)),
        }),
      );
      const activateAutomaticIntegration = vi.fn<RendererApi["activateAutomaticIntegration"]>(() =>
        Promise.resolve({
          apiVersion: 1,
          errorCode: null,
          failurePhase: null,
          outcome: "restarted",
          status: (mode = modeStatus("automatic-router", null)),
        }),
      );
      const restoreSessionHistory = vi.fn();
      installRendererApi({
        getIntegrationStatus,
        getSessionHistoryStatus,
        getIntegrationMode: vi.fn(() => Promise.resolve(mode)),
        getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
        listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: ACCOUNTS }),
        activateNativeAccount,
        activateAutomaticIntegration,
        restoreSessionHistory,
      });
      const user = userEvent.setup();
      render(<IntegrationScreen />);
      const actionName =
        direction === "automatic"
          ? "Enable automatic switching and restart Codex"
          : "Use and restart Codex";
      if (direction === "automatic") {
        await user.click(await screen.findByRole("tab", { name: "Automatic switching" }));
      }
      expect(
        (await screen.findByRole<HTMLButtonElement>("button", { name: actionName })).disabled,
      ).toBe(true);
      expect(screen.getByText(/A separate Codex session is still running/)).toBeTruthy();
      expect(await screen.findByText(/disk ran out of space/)).toBeTruthy();
      expect(getSessionHistoryStatus).toHaveBeenCalledOnce();
      const timers = vi.spyOn(window, "setTimeout");
      await user.click(screen.getByRole("button", { name: "Check recovery options" }));
      expect(getSessionHistoryStatus).toHaveBeenLastCalledWith(true);
      expect(timers.mock.calls.some(([, delay]) => delay === 10_000)).toBe(false);

      blocked = false;
      await user.click(screen.getByRole("button", { name: "Check processes again" }));
      await waitFor(() =>
        expect(screen.getByRole<HTMLButtonElement>("button", { name: actionName }).disabled).toBe(
          false,
        ),
      );
      expect(screen.queryByText(/A separate Codex session is still running/)).toBeNull();
      expect(activateAutomaticIntegration).not.toHaveBeenCalled();
      expect(activateNativeAccount).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: actionName }));
      if (direction === "automatic") {
        expect(activateAutomaticIntegration).toHaveBeenCalledOnce();
      } else {
        expect(activateNativeAccount).toHaveBeenCalledWith(SECOND_ACCOUNT_ID);
      }
      expect(restoreSessionHistory).not.toHaveBeenCalled();
      expect(await screen.findByText(/disk ran out of space/)).toBeTruthy();
      await act(async () => {
        finishAssessment(incident);
        await assess;
      });
    },
  );

  it("ignores an older focus response after a newer mode status", async () => {
    let finishOld!: (value: IntegrationModeStatusResponse) => void;
    const old = new Promise<IntegrationModeStatusResponse>((resolve) => {
      finishOld = resolve;
    });
    const modes = vi
      .fn<RendererApi["getIntegrationMode"]>()
      .mockResolvedValueOnce(modeStatus("native-manual", FIRST_ACCOUNT_ID))
      .mockReturnValueOnce(old)
      .mockResolvedValue(modeStatus("automatic-router", FIRST_ACCOUNT_ID));
    installRendererApi({
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getIntegrationMode: modes,
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: ACCOUNTS }),
    });
    render(<IntegrationScreen />);
    await screen.findByRole("list", { name: "Choose the native Codex account" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByText("Current mode: Automatic switching");
    await act(async () => {
      finishOld(modeStatus("native-manual", SECOND_ACCOUNT_ID));
      await Promise.resolve();
    });
    expect(screen.getByText("Current mode: Automatic switching")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Choose the native Codex account" })).toBeNull();
  });

  it("offers only retry when a history repair has no valid backup", async () => {
    const onRetryHistory = vi.fn();
    const onRestoreHistory = vi.fn();
    render(
      <IntegrationPanel
        {...props({
          history: { ...HISTORY, repairRequired: true, backupAvailable: false },
          onRetryHistory,
          onRestoreHistory,
        })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Restore backup and restart Codex" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Check recovery options" }));
    expect(onRetryHistory).toHaveBeenCalledOnce();
    expect(onRestoreHistory).not.toHaveBeenCalled();
  });

  it("routes disconnect through the existing native transition before changing configuration", async () => {
    const connected: IntegrationStatusResponse = {
      ...NOT_CONNECTED,
      bound: true,
      code: "connected-and-healthy",
      configExists: true,
      managed: true,
      router: "healthy",
    };
    const getSessionHistoryStatus = vi
      .fn<RendererApi["getSessionHistoryStatus"]>()
      .mockResolvedValue(HISTORY);
    const connectIntegration = vi.fn<RendererApi["connectIntegration"]>().mockResolvedValue({
      apiVersion: 1,
      changed: true,
      errorCode: null,
      status: connected,
    });
    const disconnectIntegration = vi.fn<RendererApi["disconnectIntegration"]>().mockResolvedValue({
      apiVersion: 1,
      changed: true,
      errorCode: null,
      status: NOT_CONNECTED,
    });
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: modeStatus("native-manual", FIRST_ACCOUNT_ID),
    });
    installRendererApi({
      activateNativeAccount,
      connectIntegration,
      disconnectIntegration,
      getIntegrationMode: vi.fn(() =>
        Promise.resolve(
          activateNativeAccount.mock.calls.length > 0
            ? modeStatus("native-manual", FIRST_ACCOUNT_ID)
            : modeStatus("automatic-router", null),
        ),
      ),
      getIntegrationStatus: vi.fn(() =>
        Promise.resolve(
          connectIntegration.mock.calls.length > 0 && activateNativeAccount.mock.calls.length === 0
            ? connected
            : NOT_CONNECTED,
        ),
      ),
      getRoutingStatus: vi.fn().mockResolvedValue({
        activeAccountId: null,
        apiVersion: 1,
        automaticStrategy: "active-first",
        accountPoolMode: "compatible",
        customAccountIds: [],
        globalPinAccountId: null,
        maxRetryAttempts: 6,
        mode: "automatic",
        requireModelCompatibility: true,
        retryCapacityErrors: true,
        retryTransientErrors: true,
      }),
      getSessionHistoryStatus,
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    await user.click(
      await screen.findByRole("checkbox", {
        name: "I understand that connecting will update my Codex configuration.",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Connect Codex" }));

    await waitFor(() => expect(connectIntegration).toHaveBeenCalledWith(true));
    expect(await screen.findByText("Codex connected.")).toBeInstanceOf(HTMLElement);

    await user.click(screen.getByRole("button", { name: "Turn off automatic switching" }));

    expect(await screen.findByText(/The mode has not changed yet/)).toBeTruthy();
    expect(disconnectIntegration).not.toHaveBeenCalled();
    expect(activateNativeAccount).not.toHaveBeenCalled();
    const firstAccount = screen.getByText("first@example.com").closest("li");
    await user.click(within(firstAccount!).getByRole("button", { name: "Use and restart Codex" }));
    await waitFor(() => expect(activateNativeAccount).toHaveBeenCalledWith(FIRST_ACCOUNT_ID));
    expect(disconnectIntegration).not.toHaveBeenCalled();
    expect(await screen.findByText("Integration mode updated.")).toBeTruthy();
    expect(screen.queryByText(/chat visibility restored/)).toBeNull();
  });

  it.each(["restart", "adopt", "confirmation-adopt"] as const)(
    "shows a failed %s operation in the selected mode",
    async (operation) => {
      const restartCodex = vi.fn<RendererApi["restartCodex"]>().mockResolvedValue({
        apiVersion: 1,
        outcome: "launch-failed",
        historyOutcome: "not-requested",
      });
      const adoptSessionHistory = vi.fn<RendererApi["adoptSessionHistory"]>().mockResolvedValue({
        apiVersion: 1,
        outcome: "stopped-action-failed",
        historyOutcome: "failed",
      });
      installRendererApi({
        restartCodex,
        adoptSessionHistory,
        getIntegrationMode: vi
          .fn()
          .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
        getIntegrationStatus: vi
          .fn()
          .mockResolvedValue({ ...NOT_CONNECTED, desktopState: "not-running" }),
        getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
        getSessionHistoryStatus: vi.fn<RendererApi["getSessionHistoryStatus"]>().mockResolvedValue(
          operation === "restart"
            ? HISTORY
            : {
                ...HISTORY,
                repairRequired: true,
                recovery: {
                  repairRequired: true,
                  journalState: "rollback-required",
                  adoptable: true,
                  backupState: "valid",
                  failureStage: "write-jsonl",
                  failureCause: "filesystem-failed",
                  sourceProvider: "openai",
                  targetProvider: "codex-switcher",
                  sourceRecords: 0,
                  targetRecords: 1,
                  sqliteIntegrity: "ok",
                  currentState: "target-consistent",
                  filesChangedSinceBackup: 1,
                },
              },
        ),
        listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
      });
      const user = userEvent.setup();
      render(<IntegrationScreen />);
      await screen.findByRole("tab", { name: "Native manual" });
      if (operation === "confirmation-adopt") {
        await user.click(screen.getByRole("tab", { name: "Automatic switching" }));
      }
      await user.click(
        await screen.findByRole("button", {
          name: operation === "restart" ? "Open Codex" : "Repair and continue",
        }),
      );
      const expected =
        operation === "restart"
          ? "Codex closed, but it could not be opened again. Start it manually."
          : "The chat-migration backup could not be restored safely.";
      expect((await screen.findByRole("alert")).textContent).toContain(expected);
      expect(screen.getByRole("button", { name: "Refresh status" })).toBeTruthy();
    },
  );

  it.each(["busy", "native-auth-missing"] as const)(
    "refreshes a resolved transient failure without forgetting %s incorrectly",
    async (errorCode) => {
      const activateAutomaticIntegration = vi
        .fn<RendererApi["activateAutomaticIntegration"]>()
        .mockResolvedValue({
          apiVersion: 1,
          outcome: errorCode === "busy" ? "busy" : "restarted",
          errorCode,
          failurePhase: "credential",
          status: modeStatus("native-manual", FIRST_ACCOUNT_ID),
        });
      const getIntegrationStatus = vi.fn<RendererApi["getIntegrationStatus"]>().mockResolvedValue({
        ...NOT_CONNECTED,
        operationInProgress: true,
      });
      installRendererApi({
        activateAutomaticIntegration,
        getIntegrationStatus,
        getIntegrationMode: vi
          .fn()
          .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
        getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
        getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
        listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
      });
      // The initial read is idle; the failed mutation observes another active operation.
      getIntegrationStatus.mockResolvedValueOnce({ ...NOT_CONNECTED, operationInProgress: false });
      const user = userEvent.setup();
      render(<IntegrationScreen />);
      await user.click(await screen.findByRole("tab", { name: "Automatic switching" }));
      await user.click(
        screen.getByRole("button", { name: "Enable automatic switching and restart Codex" }),
      );
      expect(await screen.findByRole("alert")).toBeTruthy();
      const failure = window.sessionStorage.getItem("codex-switcher:last-integration-failure");
      expect(failure).toContain(errorCode);
      await user.click(
        within(screen.getByRole("alert")).getByRole("button", { name: "Refresh status" }),
      );
      expect(screen.getByRole("alert")).toBeTruthy();
      getIntegrationStatus.mockResolvedValue({ ...NOT_CONNECTED, operationInProgress: false });
      await user.click(
        within(screen.getByRole("alert")).getByRole("button", { name: "Refresh status" }),
      );
      if (errorCode === "busy") {
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
        expect(window.sessionStorage.getItem("codex-switcher:last-integration-failure")).toBeNull();
      } else {
        expect(screen.getByRole("alert")).toBeTruthy();
        expect(window.sessionStorage.getItem("codex-switcher:last-integration-failure")).toBe(
          failure,
        );
      }
    },
  );

  it("does not expose chat-history controls when switching within native mode", async () => {
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: modeStatus("native-manual", SECOND_ACCOUNT_ID),
    });
    installRendererApi({
      activateNativeAccount,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(historyWithMatches("forward")),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    const automaticMode = await screen.findByRole<HTMLButtonElement>("tab", {
      name: "Automatic switching",
    });
    await waitFor(() => expect(automaticMode.disabled).toBe(false));
    await user.click(automaticMode);
    expect(screen.queryByText("Chat visibility")).toBeNull();
    expect(document.querySelector(".routing-accounts input[type='checkbox']")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    const switchAccount = screen
      .getAllByRole<HTMLButtonElement>("button", { name: "Use and restart Codex" })
      .find((button) => !button.disabled);
    expect(switchAccount).toBeDefined();
    await user.click(switchAccount!);

    await waitFor(() => expect(activateNativeAccount).toHaveBeenCalledWith(SECOND_ACCOUNT_ID));
  });

  it("allows switching native accounts while the unrelated history analysis is running", async () => {
    let resolveHistory!: (value: SessionHistoryStatusResponse) => void;
    const historyRequest = new Promise<SessionHistoryStatusResponse>((resolve) => {
      resolveHistory = resolve;
    });
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: modeStatus("native-manual", SECOND_ACCOUNT_ID),
    });
    installRendererApi({
      activateNativeAccount,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn(() => historyRequest),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    const switchAccount = (
      await screen.findAllByRole<HTMLButtonElement>("button", {
        name: "Use and restart Codex",
      })
    ).find((button) => !button.disabled);
    expect(switchAccount).toBeDefined();
    await user.click(switchAccount!);

    await waitFor(() => expect(activateNativeAccount).toHaveBeenCalledWith(SECOND_ACCOUNT_ID));
    resolveHistory(HISTORY);
  });

  it("allows a saved account to restore a signed-out native Codex session", async () => {
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: modeStatus("native-manual", SECOND_ACCOUNT_ID),
    });
    installRendererApi({
      activateNativeAccount,
      getIntegrationMode: vi.fn<RendererApi["getIntegrationMode"]>().mockResolvedValue({
        activeAccountId: null,
        apiVersion: 1,
        available: true,
        errorCode: "native-auth-missing",
        mode: "native-manual",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    const secondAccount = (await screen.findByText("second@example.com")).closest("li");
    expect(secondAccount).not.toBeNull();
    const switchButton = within(secondAccount!).getByRole<HTMLButtonElement>("button", {
      name: "Use and restart Codex",
    });
    expect(switchButton.disabled).toBe(false);
    await user.click(switchButton);
    await waitFor(() => expect(activateNativeAccount).toHaveBeenCalledWith(SECOND_ACCOUNT_ID));
  });

  it("shows an email only once when a native account has no distinct display name", async () => {
    installRendererApi({
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({
        accounts: [
          ACCOUNTS[0],
          {
            ...ACCOUNTS[1],
            displayName: "Named Account",
          },
        ],
        apiVersion: 1,
      }),
    });

    render(<IntegrationScreen />);

    expect(await screen.findAllByText("first@example.com")).toHaveLength(1);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Named Account")).toBeInstanceOf(HTMLElement);
    expect(screen.getAllByText("second@example.com")).toHaveLength(1);
    expect(document.querySelectorAll(".native-account-list > li")).toHaveLength(2);
  });

  it("explains the Windows file credential-store requirement when native mode is unavailable", async () => {
    installRendererApi({
      getAppStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        appVersion: "1.0.0",
        closeToTray: true,
        platform: "win32",
        router: {
          errorCode: null,
          host: "127.0.0.1",
          port: null,
          state: "stopped",
        },
      }),
      getIntegrationMode: vi.fn<RendererApi["getIntegrationMode"]>().mockResolvedValue({
        activeAccountId: null,
        apiVersion: 1,
        available: false,
        errorCode: "credential-store-unsupported",
        mode: "native-manual",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    render(<IntegrationScreen />);

    expect(
      await screen.findByText(
        "Codex isn't using a supported sign-in store for switching. Check the profile settings or contact your administrator.",
      ),
    ).toBeInstanceOf(HTMLElement);
  });

  it.each([
    ["automatic-router", "native-auth-drift"],
    ["automatic-router", "native-auth-missing"],
    ["native-manual", "native-auth-drift"],
    ["native-manual", "native-auth-missing"],
  ] as const)(
    "explains unavailable %s mode with %s without authorizing account changes",
    async (mode, errorCode) => {
      const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>();
      const activateAutomaticIntegration = vi.fn<RendererApi["activateAutomaticIntegration"]>();
      const recoverNativeIntegration = vi.fn<RendererApi["recoverNativeIntegration"]>();
      installRendererApi({
        activateNativeAccount,
        activateAutomaticIntegration,
        recoverNativeIntegration,
        getIntegrationMode: vi.fn<RendererApi["getIntegrationMode"]>().mockResolvedValue({
          ...modeStatus(mode, FIRST_ACCOUNT_ID),
          available: false,
          errorCode,
        }),
        getIntegrationStatus: vi.fn().mockResolvedValue({
          ...NOT_CONNECTED,
          configExists: true,
          managed: true,
          code: "configuration-drift",
        }),
        getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
        getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
        listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
      });
      render(<IntegrationScreen />);
      const explanation =
        errorCode === "native-auth-drift"
          ? "The current Codex sign-in does not match the state saved by Switcher. Account changes are blocked until this difference is reviewed. Your current sign-in and backups remain unchanged."
          : "Switcher could not verify a complete native sign-in in the supported Codex credential file. Account changes are blocked. This does not establish that Codex is signed out.";
      expect(await screen.findByText(explanation)).toBeInstanceOf(HTMLElement);
      const nativeTab = await screen.findByRole<HTMLButtonElement>("tab", {
        name: "Native manual",
      });
      const user = userEvent.setup();
      await waitFor(() => expect(nativeTab.disabled).toBe(false));
      await user.click(nativeTab);
      expect(screen.getByText(explanation)).toBeInstanceOf(HTMLElement);
      expect(
        screen
          .getAllByRole<HTMLButtonElement>("button", { name: "Use and restart Codex" })
          .every((button) => button.disabled),
      ).toBe(true);
      expect(activateNativeAccount).not.toHaveBeenCalled();
      expect(activateAutomaticIntegration).not.toHaveBeenCalled();
      expect(recoverNativeIntegration).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "offers only the verified emergency exit for a profile mismatch (available: %s)",
    async (eligible) => {
      const repairIntegration = vi.fn<RendererApi["repairIntegration"]>().mockResolvedValue({
        apiVersion: 1,
        changed: true,
        errorCode: null,
        status: NOT_CONNECTED,
      });
      const restartCodex = vi.fn<RendererApi["restartCodex"]>();
      const getRoutingStatus = vi.fn<RendererApi["getRoutingStatus"]>();
      installRendererApi({
        repairIntegration,
        restartCodex,
        getRoutingStatus,
        getIntegrationMode: vi.fn().mockResolvedValue({
          ...modeStatus("automatic-router", FIRST_ACCOUNT_ID),
          available: false,
          errorCode: "native-profile-changed",
        }),
        getIntegrationStatus: vi.fn().mockResolvedValue({
          ...NOT_CONNECTED,
          code: "repair-required",
          desktopState: "not-running",
          ...(eligible ? { emergencyDetachAvailable: true } : {}),
        }),
        getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
        listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
      });
      render(<IntegrationScreen />);
      await screen.findByText("Account switching is paused");
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.queryByRole("tab")).toBeNull();
      expect(screen.queryByRole("button", { name: "Restart Codex" })).toBeNull();
      expect(screen.getByRole("link", { name: "Open diagnostics" })).toBeInstanceOf(HTMLElement);
      const open = screen.queryByRole("button", { name: "Open Codex without Switcher" });
      if (eligible) {
        expect(open).toBeInstanceOf(HTMLElement);
        await userEvent.setup().click(open!);
        expect(repairIntegration).toHaveBeenCalledExactlyOnceWith("open-without-switcher");
      } else {
        expect(open).toBeNull();
        expect(repairIntegration).not.toHaveBeenCalled();
      }
      expect(restartCodex).not.toHaveBeenCalled();
      expect(getRoutingStatus).not.toHaveBeenCalled();
    },
  );

  it("offers explicit recovery for an interrupted native-auth transition", async () => {
    const recoverNativeIntegration = vi
      .fn<RendererApi["recoverNativeIntegration"]>()
      .mockResolvedValue({
        apiVersion: 1,
        errorCode: null,
        failurePhase: null,
        outcome: "restarted",
        status: modeStatus("automatic-router", null),
      });
    installRendererApi({
      recoverNativeIntegration,
      getIntegrationMode: vi.fn<RendererApi["getIntegrationMode"]>().mockResolvedValue({
        activeAccountId: null,
        apiVersion: 1,
        available: false,
        errorCode: "recovery-required",
        mode: "automatic-router",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    expect(await screen.findByText("Native integration recovery is required")).toBeInstanceOf(
      HTMLElement,
    );
    await user.click(screen.getByRole("button", { name: "Recover and restart Codex" }));

    await waitFor(() => expect(recoverNativeIntegration).toHaveBeenCalledOnce());
    expect(
      await screen.findByText(
        "Native sign-in was recovered and automatic integration was restored.",
      ),
    ).toBeInstanceOf(HTMLElement);
  });

  it("imports an unmanaged account detected in native Codex without starting browser OAuth", async () => {
    const matched = modeStatus("native-manual", SECOND_ACCOUNT_ID, {
      state: "matched",
      accountId: SECOND_ACCOUNT_ID,
      displayName: "Hai Hoa",
      email: "hai.hoa@example.com",
      importAvailable: false,
    });
    const importNativeAccount = vi.fn<RendererApi["importNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: null,
      status: matched,
    });
    installRendererApi({
      importNativeAccount,
      getIntegrationMode: vi.fn<RendererApi["getIntegrationMode"]>().mockResolvedValue(
        modeStatus("native-manual", null, {
          state: "unmanaged",
          accountId: null,
          displayName: "Hai Hoa",
          email: "hai.hoa@example.com",
          importAvailable: true,
        }),
      ),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    expect(await screen.findByText("Codex is signed in as Hai Hoa")).toBeInstanceOf(HTMLElement);
    await user.click(screen.getByRole("button", { name: "Import from Codex" }));

    await waitFor(() => expect(importNativeAccount).toHaveBeenCalledOnce());
    expect(await screen.findByText("The current Codex account was imported.")).toBeInstanceOf(
      HTMLElement,
    );
  });

  it("shows a shared quota summary in the visible native account list", async () => {
    installRendererApi({
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({
        accounts: [
          {
            ...ACCOUNTS[0],
            displayName: "Primary",
            quota: {
              assessment: "fresh",
              availability: "available",
              capturedAt: TIMESTAMP,
              staleAfter: "2026-07-27T00:05:00.000Z",
              windows: [
                {
                  absolute: null,
                  confidence: "exact",
                  durationSeconds: 604_800,
                  kind: "weekly",
                  observedAt: TIMESTAMP,
                  remainingPercent: 73,
                  resetsAt: null,
                  source: "upstream",
                  state: "available",
                  usedPercent: 27,
                },
              ],
            },
          },
          ACCOUNTS[1],
        ],
        apiVersion: 1,
      }),
    });

    render(<IntegrationScreen />);

    expect(await screen.findByText("Primary")).toBeTruthy();
    expect(screen.queryByText("Recommended")).toBeNull();
    expect(screen.getByRole("img", { name: "73 percent remaining" })).toBeTruthy();
    expect(document.querySelector(".account-quota-summary__meter")).toBeTruthy();
  });

  it("lets users compare Free and Plus before one explicit restart without a dropdown or automatic choice", async () => {
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: modeStatus("native-manual", SECOND_ACCOUNT_ID),
    });
    const free: AccountDto = { ...ACCOUNTS[0]!, plan: "free", status: "quota-exhausted" };
    const plus: AccountDto = { ...ACCOUNTS[1]!, plan: "plus" };
    installRendererApi({
      activateNativeAccount,
      getIntegrationMode: vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(
            modeStatus(
              "native-manual",
              activateNativeAccount.mock.calls.length > 0 ? SECOND_ACCOUNT_ID : FIRST_ACCOUNT_ID,
            ),
          ),
        ),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ accounts: [free, plus], apiVersion: 1 }),
    });
    const user = userEvent.setup();
    render(<IntegrationScreen />);
    const list = await screen.findByRole("list", { name: "Choose the native Codex account" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("Free")).toBeTruthy();
    expect(within(list).getByText("Plus")).toBeTruthy();
    expect(within(list).getByText("Quota exhausted")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(activateNativeAccount).not.toHaveBeenCalled();
    const current = within(list).getByText(free.email).closest("li")!;
    expect(current.classList.contains("native-account--active")).toBe(true);
    expect(
      within(current).getByRole<HTMLButtonElement>("button", { name: "In use" }).disabled,
    ).toBe(true);
    await user.click(within(list).getByRole("button", { name: "Use and restart Codex" }));
    await waitFor(() =>
      expect(activateNativeAccount).toHaveBeenCalledExactlyOnceWith(SECOND_ACCOUNT_ID),
    );
    await waitFor(() =>
      expect(
        within(list)
          .getByText(plus.email)
          .closest("li")
          ?.classList.contains("native-account--active"),
      ).toBe(true),
    );
  });

  it.each(["reauth-required", "error", "disabled"] as const)(
    "shows a %s account without presenting it as a usable native sign-in",
    async (status) => {
      const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>();
      installRendererApi({
        activateNativeAccount,
        getIntegrationMode: vi
          .fn()
          .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
        getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
        getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
        getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
        listAccounts: vi.fn().mockResolvedValue({
          accounts: [ACCOUNTS[0], { ...ACCOUNTS[1], status, enabled: status !== "disabled" }],
          apiVersion: 1,
        }),
      });
      render(<IntegrationScreen />);
      const blocked = (await screen.findByText(ACCOUNTS[1]!.email)).closest("li")!;
      expect(
        within(blocked).getByRole<HTMLButtonElement>("button", { name: "Use and restart Codex" })
          .disabled,
      ).toBe(true);
      expect(activateNativeAccount).not.toHaveBeenCalled();
    },
  );

  it("requires explicit confirmation without changing history during a mode switch", async () => {
    const activateAutomaticIntegration = vi
      .fn<RendererApi["activateAutomaticIntegration"]>()
      .mockResolvedValue({
        apiVersion: 1,
        errorCode: null,
        failurePhase: null,
        outcome: "restarted",
        status: modeStatus("automatic-router", null),
      });
    installRendererApi({
      activateAutomaticIntegration,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(historyWithMatches("forward")),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    const automaticMode = await screen.findByRole<HTMLButtonElement>("tab", {
      name: "Automatic switching",
    });
    await waitFor(() => expect(automaticMode.disabled).toBe(false));
    await user.click(automaticMode);
    expect(activateAutomaticIntegration).not.toHaveBeenCalled();
    expect(screen.queryByText("Chat visibility")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: "Enable automatic switching and restart Codex",
      }),
    );

    await waitFor(() => expect(activateAutomaticIntegration).toHaveBeenCalledWith());
  });

  it.each([
    {
      code: "operation-failed" as const,
      message: "The integration mode could not be changed",
    },
    {
      code: "background-work-timeout" as const,
      message: "Token updates did not finish in time",
    },
  ])("shows the $code transition reason and a diagnostics path", async ({ code, message }) => {
    const activateAutomaticIntegration = vi
      .fn<RendererApi["activateAutomaticIntegration"]>()
      .mockResolvedValue({
        apiVersion: 1,
        errorCode: code,
        failurePhase: "credential",
        outcome: "restarted",
        status: modeStatus("native-manual", FIRST_ACCOUNT_ID),
      });
    installRendererApi({
      activateAutomaticIntegration,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(historyWithMatches("forward")),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    await user.click(
      await screen.findByRole("tab", {
        name: "Automatic switching",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Enable automatic switching and restart Codex",
      }),
    );

    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(screen.getByText(`mode-transition:${code}:credential:restarted`)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open diagnostics" }).getAttribute("href")).toBe(
      "#/diagnostics",
    );
  });

  it("does not allow the renderer to opt out of preserving chat visibility", async () => {
    const activateAutomaticIntegration = vi
      .fn<RendererApi["activateAutomaticIntegration"]>()
      .mockResolvedValue({
        apiVersion: 1,
        errorCode: null,
        failurePhase: null,
        outcome: "restarted",
        status: modeStatus("automatic-router", null),
      });
    installRendererApi({
      activateAutomaticIntegration,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(historyWithMatches("forward")),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    const automaticMode = await screen.findByRole<HTMLButtonElement>("tab", {
      name: "Automatic switching",
    });
    await waitFor(() => expect(automaticMode.disabled).toBe(false));
    await user.click(automaticMode);
    expect(screen.queryByRole("checkbox")).toBeNull();
    await user.click(
      screen.getByRole("button", {
        name: "Enable automatic switching and restart Codex",
      }),
    );

    await waitFor(() => expect(activateAutomaticIntegration).toHaveBeenCalledWith());
  });

  it("keeps automatic switching available when chat analysis fails", async () => {
    const getSessionHistoryStatus = vi
      .fn<RendererApi["getSessionHistoryStatus"]>()
      .mockRejectedValueOnce(new Error("scan failed"))
      .mockResolvedValueOnce(HISTORY);
    const activateAutomaticIntegration = vi.fn<RendererApi["activateAutomaticIntegration"]>();
    installRendererApi({
      activateAutomaticIntegration,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("native-manual", FIRST_ACCOUNT_ID)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus,
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    const automaticMode = await screen.findByRole<HTMLButtonElement>("tab", {
      name: "Automatic switching",
    });
    await waitFor(() => expect(automaticMode.disabled).toBe(false));
    await user.click(automaticMode);
    const apply = screen.getByRole<HTMLButtonElement>("button", {
      name: "Enable automatic switching and restart Codex",
    });
    expect(apply.disabled).toBe(false);
    await user.click(apply);
    await waitFor(() => expect(activateAutomaticIntegration).toHaveBeenCalledWith());
  });

  it("keeps leaving automatic mode available after a failed history analysis", async () => {
    const getSessionHistoryStatus = vi
      .fn<RendererApi["getSessionHistoryStatus"]>()
      .mockRejectedValueOnce(new Error("scan failed"))
      .mockResolvedValue(historyWithMatches("reverse"));
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: modeStatus("native-manual", FIRST_ACCOUNT_ID),
    });
    installRendererApi({
      activateNativeAccount,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("automatic-router", null)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus,
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    const nativeMode = await screen.findByRole<HTMLButtonElement>("tab", {
      name: "Native manual",
    });
    await waitFor(() => expect(nativeMode.disabled).toBe(false));
    await user.click(nativeMode);

    const nativeAccountActions = screen.getAllByRole<HTMLButtonElement>("button", {
      name: "Use and restart Codex",
    });
    expect(nativeAccountActions.some((button) => !button.disabled)).toBe(true);
    expect(screen.queryByText(/local chat history could not be analyzed/i)).toBeNull();

    await user.click(nativeAccountActions.find((button) => !button.disabled)!);
    await waitFor(() => expect(activateNativeAccount).toHaveBeenCalled());
  });

  it("opens the requested native panel without claiming that the mode already changed", async () => {
    window.location.hash = "#/integration?mode=native-manual";
    installRendererApi({
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("automatic-router", null)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(HISTORY),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    render(<IntegrationScreen />);

    expect(await screen.findByText("Current mode: Automatic switching")).toBeTruthy();
    expect(
      screen.getByText(
        "The mode has not changed yet. Choose an account below to switch to native manual mode.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Native manual" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("leaves history changes separate when leaving automatic mode", async () => {
    const activateNativeAccount = vi.fn<RendererApi["activateNativeAccount"]>().mockResolvedValue({
      apiVersion: 1,
      errorCode: null,
      failurePhase: null,
      outcome: "restarted",
      status: modeStatus("native-manual", FIRST_ACCOUNT_ID),
    });
    installRendererApi({
      activateNativeAccount,
      getIntegrationMode: vi
        .fn<RendererApi["getIntegrationMode"]>()
        .mockResolvedValue(modeStatus("automatic-router", null)),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue(ROUTING_STATUS),
      getSessionHistoryStatus: vi.fn().mockResolvedValue(historyWithMatches("reverse")),
      listAccounts: vi.fn().mockResolvedValue({ accounts: ACCOUNTS, apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    await user.click(await screen.findByRole("tab", { name: "Native manual" }));
    expect(screen.queryByText("Chat visibility")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Automatic switching" }));

    await user.click(screen.getByRole("tab", { name: "Native manual" }));

    const switchAccount = screen
      .getAllByRole<HTMLButtonElement>("button", { name: "Use and restart Codex" })
      .find((button) => !button.disabled);
    expect(switchAccount).toBeDefined();
    await user.click(switchAccount!);

    await waitFor(() => expect(activateNativeAccount).toHaveBeenCalledWith(FIRST_ACCOUNT_ID));
  });
});
