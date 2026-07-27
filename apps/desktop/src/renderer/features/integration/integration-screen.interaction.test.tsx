// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
};

function modeStatus(
  mode: IntegrationModeStatusResponse["mode"],
  activeAccountId: string | null,
): IntegrationModeStatusResponse {
  return {
    activeAccountId,
    apiVersion: 1,
    available: true,
    errorCode: null,
    mode,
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
    vi.restoreAllMocks();
  });

  it("blocks connection during history analysis and then requires explicit consent", async () => {
    const onConnect = vi.fn();
    const { rerender } = render(
      <IntegrationPanel {...props({ history: null, historyLoading: true, onConnect })} />,
    );
    const connect = screen.getByRole<HTMLButtonElement>("button", { name: "Connect Codex" });
    const consent = screen.getByRole<HTMLInputElement>("checkbox");

    expect(connect.disabled).toBe(true);
    expect(consent.disabled).toBe(true);
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");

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
      .click(screen.getByRole("button", { name: "Disconnect / restore native" }));

    expect(onDisconnect).toHaveBeenCalledOnce();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("loads the integration state and completes connect and disconnect IPC transitions", async () => {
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
    installRendererApi({
      connectIntegration,
      disconnectIntegration,
      getIntegrationMode: vi.fn().mockResolvedValue({
        activeAccountId: null,
        apiVersion: 1,
        available: true,
        errorCode: null,
        mode: "automatic-router",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue(NOT_CONNECTED),
      getRoutingStatus: vi.fn().mockResolvedValue({
        activeAccountId: null,
        apiVersion: 1,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      getSessionHistoryStatus,
      listAccounts: vi.fn().mockResolvedValue({ accounts: [], apiVersion: 1 }),
    });

    const user = userEvent.setup();
    render(<IntegrationScreen />);

    await user.click(await screen.findByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Connect Codex" }));

    await waitFor(() => expect(connectIntegration).toHaveBeenCalledWith(true));
    expect(await screen.findByText("Codex connected.")).toBeInstanceOf(HTMLElement);

    await user.click(screen.getByRole("button", { name: "Disconnect / restore native" }));

    await waitFor(() => expect(disconnectIntegration).toHaveBeenCalledOnce());
    expect(
      await screen.findByText(
        "Native Codex configuration and chat visibility restored. Codex now uses its separate native sign-in; sign in there again if needed.",
      ),
    ).toBeInstanceOf(HTMLElement);
    expect(getSessionHistoryStatus.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("clears the automatic chat choice when its mode change is cancelled", async () => {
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
    const migrationOption = await screen.findByRole("checkbox", {
      name: "Keep existing chats available after switching (recommended).",
    });
    expect((migrationOption as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector(".routing-accounts input[type='checkbox']")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("checkbox", {
        name: "Keep existing chats available after switching (recommended).",
      }),
    ).toBeNull();

    const switchAccount = screen
      .getAllByRole<HTMLButtonElement>("button", { name: "Use and restart Codex" })
      .find((button) => !button.disabled);
    expect(switchAccount).toBeDefined();
    await user.click(switchAccount!);

    await waitFor(() =>
      expect(activateNativeAccount).toHaveBeenCalledWith(SECOND_ACCOUNT_ID, false),
    );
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
    expect(screen.getByText("Named Account")).toBeInstanceOf(HTMLElement);
    expect(screen.getAllByText("second@example.com")).toHaveLength(1);
  });

  it("requires an explicit confirmation and keeps existing chats available by default", async () => {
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
    const migrationOption = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Keep existing chats available after switching (recommended).",
    });
    expect(migrationOption.checked).toBe(true);

    await user.click(
      screen.getByRole("button", {
        name: "Enable automatic switching and restart Codex",
      }),
    );

    await waitFor(() => expect(activateAutomaticIntegration).toHaveBeenCalledWith(true));
  });

  it("allows automatic switching without changing chat visibility after a clear warning", async () => {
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
    await user.click(
      screen.getByRole("checkbox", {
        name: "Keep existing chats available after switching (recommended).",
      }),
    );
    expect(
      screen.getByText(
        "Your chats will not be deleted, but some existing chats may be hidden until you return to native mode.",
      ),
    ).toBeInstanceOf(HTMLElement);
    await user.click(
      screen.getByRole("button", {
        name: "Enable automatic switching and restart Codex",
      }),
    );

    await waitFor(() => expect(activateAutomaticIntegration).toHaveBeenCalledWith(false));
  });

  it("blocks automatic switching when chat analysis fails and offers a retry", async () => {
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
    expect(apply.disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Check chats again" }));
    await waitFor(() => expect(getSessionHistoryStatus).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apply.disabled).toBe(false));
    expect(activateAutomaticIntegration).not.toHaveBeenCalled();
  });

  it("restores migrated chat visibility only when leaving automatic mode with consent", async () => {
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
    const restoreOption = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "When choosing a native account, return migrated chats to native Codex.",
    });
    await user.click(restoreOption);
    expect(restoreOption.checked).toBe(true);

    await user.click(screen.getByRole("tab", { name: "Automatic switching" }));
    expect(
      screen.queryByRole("checkbox", {
        name: "When choosing a native account, return migrated chats to native Codex.",
      }),
    ).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Native manual" }));
    const renewedRestoreOption = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "When choosing a native account, return migrated chats to native Codex.",
    });
    expect(renewedRestoreOption.checked).toBe(false);
    await user.click(renewedRestoreOption);

    const switchAccount = screen
      .getAllByRole<HTMLButtonElement>("button", { name: "Use and restart Codex" })
      .find((button) => !button.disabled);
    expect(switchAccount).toBeDefined();
    await user.click(switchAccount!);

    await waitFor(() => expect(activateNativeAccount).toHaveBeenCalledWith(FIRST_ACCOUNT_ID, true));
  });
});
