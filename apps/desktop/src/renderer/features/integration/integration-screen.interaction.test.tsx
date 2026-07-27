// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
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
});
