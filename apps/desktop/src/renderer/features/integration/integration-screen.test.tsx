import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import type {
  IntegrationStatusResponse,
  SessionHistoryStatusResponse,
} from "@codex-switcher/shared-ipc";

import { IntegrationPanel, isInitialConnectDisabled } from "./integration-screen.js";

const HEALTHY: IntegrationStatusResponse = {
  apiVersion: 1,
  code: "connected-and-healthy",
  managed: true,
  configExists: true,
  bound: true,
  router: "healthy",
  cli: "found",
  restartRequired: false,
};
const HISTORY: SessionHistoryStatusResponse = {
  apiVersion: 1,
  forward: {
    sourceProvider: "openai",
    targetProvider: "codex-switcher",
    jsonlFilesScanned: 0,
    jsonlFilesMatched: 0,
    jsonlRecordsMatched: 0,
    sqliteDatabasesScanned: 0,
    sqliteDatabasesMatched: 0,
    sqliteRowsMatched: 0,
    methods: [],
  },
  reverse: {
    sourceProvider: "codex-switcher",
    targetProvider: "openai",
    jsonlFilesScanned: 0,
    jsonlFilesMatched: 0,
    jsonlRecordsMatched: 0,
    sqliteDatabasesScanned: 0,
    sqliteDatabasesMatched: 0,
    sqliteRowsMatched: 0,
    methods: [],
  },
  repairRequired: false,
  backupAvailable: false,
  recovery: null,
};

describe("IntegrationPanel", () => {
  it("renders a healthy binding as connected without the initial consent form", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={HISTORY}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={HEALTHY}
      />,
    );
    expect(markup).toContain("Connected and healthy");
    expect(markup).toContain("Detected");
    expect(markup).toContain("one-run account pin");
    expect(markup).toContain("official Codex executable");
    expect(markup).toContain("Codex is connected");
    expect(markup).toContain("Native Codex sign-in stays separate");
    expect(markup).toContain("voice transcription");
    expect(markup).not.toContain("Restart Codex");
    expect(markup).toContain("Disconnect / restore native");
    expect(markup).not.toContain('type="checkbox"');
    expect(markup).not.toContain(">Connect Codex</button>");
  });

  it("shows restart guidance only when the connection mutation requires it", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={HISTORY}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={{ ...HEALTHY, restartRequired: true }}
      />,
    );
    expect(markup).toContain("Restart Codex");
    expect(markup).toContain("configuration just changed");
    expect(markup).toContain(">Restart Codex</button>");
    expect(markup).toContain("Any active Codex task will be interrupted");
  });

  it("requires consent before an initial connection", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={HISTORY}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={{
          ...HEALTHY,
          code: "not-connected",
          managed: false,
          bound: false,
          router: "not-checked",
        }}
      />,
    );
    expect(markup).toContain('type="checkbox"');
    expect(markup).toContain(">Connect Codex</button>");
    expect(markup).not.toContain("Disconnect / restore native");
  });

  it("exposes repair guidance for drift without exposing paths or credentials", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error="The saved binding metadata is invalid."
        history={HISTORY}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={{
          ...HEALTHY,
          code: "repair-required",
          managed: false,
          bound: true,
          router: "unreachable",
        }}
      />,
    );
    expect(markup).toContain("Repair required");
    expect(markup).toContain("Repair binding");
    expect(markup).toContain('type="checkbox"');
    expect(markup).toContain("No remote endpoint");
    expect(markup).not.toContain("experimental_bearer_token");
    expect(markup).not.toContain("Application Support");
  });

  it("offers explicit chat migration and combined native restore when history tags differ", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={{
          ...HISTORY,
          forward: {
            ...HISTORY.forward,
            jsonlFilesScanned: 2,
            jsonlFilesMatched: 2,
            jsonlRecordsMatched: 2,
          },
          reverse: {
            ...HISTORY.reverse,
            sqliteDatabasesScanned: 1,
            sqliteDatabasesMatched: 1,
            sqliteRowsMatched: 3,
          },
          backupAvailable: true,
        }}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={HEALTHY}
      />,
    );
    expect(markup).toContain("Chat visibility");
    expect(markup).toContain("Session files: 2; SQLite rows: 0");
    expect(markup).toContain("Migrate chats and restart");
    expect(markup).toContain("Restore native configuration and chats");
    expect(markup).not.toContain("thread-");
  });

  it("offers backup recovery when an interrupted history transaction is detected", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={{
          ...HISTORY,
          repairRequired: true,
          backupAvailable: true,
          recovery: {
            repairRequired: true,
            journalState: "rollback-required",
            failureStage: "write-jsonl",
            failureCause: "concurrent-change",
            backupState: "valid",
            sourceProvider: "openai",
            targetProvider: "codex-switcher",
            sourceRecords: 2,
            targetRecords: 0,
            sqliteIntegrity: "ok",
            currentState: "source-consistent",
            filesChangedSinceBackup: 1,
            adoptable: true,
          },
        }}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={HEALTHY}
      />,
    );
    expect(markup).toContain("interrupted chat migration");
    expect(markup).toContain("Keep current history and repair");
    expect(markup).toContain("Exact backup restore can replace chats");
    expect(markup).toContain("Restore backup and restart Codex");
    expect(markup).not.toContain("Migrate chats and restart");
  });

  it("offers chat-only recovery when the native binding is already restored", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error="Native configuration was restored; chat restoration is still pending."
        history={{
          ...HISTORY,
          forward: {
            ...HISTORY.forward,
            jsonlFilesScanned: 16,
            jsonlFilesMatched: 16,
            jsonlRecordsMatched: 272,
            sqliteDatabasesScanned: 1,
            sqliteDatabasesMatched: 1,
            sqliteRowsMatched: 16,
          },
          reverse: {
            ...HISTORY.reverse,
            jsonlFilesScanned: 17,
            jsonlFilesMatched: 1,
            jsonlRecordsMatched: 2,
            sqliteDatabasesScanned: 1,
            sqliteDatabasesMatched: 1,
            sqliteRowsMatched: 1,
          },
        }}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={{
          ...HEALTHY,
          code: "not-connected",
          managed: false,
          bound: false,
          router: "not-checked",
        }}
      />,
    );

    expect(markup).toContain("Migrated history metadata is active");
    expect(markup).toContain("Session files: 1; SQLite rows: 1");
    expect(markup).toContain(">Restore native chats</button>");
    expect(markup).not.toContain("Migrate chats and restart");
  });

  it("shows an accessible loader and blocks initial connection while history is analyzed", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={null}
        historyError={null}
        historyLoading
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={{
          ...HEALTHY,
          code: "not-connected",
          managed: false,
          bound: false,
          router: "not-checked",
        }}
      />,
    );

    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain("integration-history__spinner");
    expect(markup).toContain("Analyzing local chat history…");
    expect(markup).toMatch(/<input[^>]*disabled=""[^>]*type="checkbox"/u);
    expect(markup).toMatch(
      /<button[^>]*class="button button--primary"[^>]*disabled=""[^>]*>Connect Codex<\/button>/u,
    );
    expect(isInitialConnectDisabled(true, false, true)).toBe(true);
    expect(isInitialConnectDisabled(true, false, false)).toBe(false);
  });

  it("blocks connected history and recovery actions while the shared scan is running", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={null}
        historyError={null}
        historyLoading
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={{ ...HEALTHY, restartRequired: true }}
      />,
    );

    expect(markup).toMatch(
      /<button[^>]*class="button button--primary integration-restart__button"[^>]*disabled=""[^>]*>Restart Codex<\/button>/u,
    );
    expect(markup).toMatch(
      /<button[^>]*class="button"[^>]*disabled=""[^>]*>Disconnect \/ restore native<\/button>/u,
    );
  });

  it("keeps integration controls available when chat-history analysis fails", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={null}
        historyError="Local chat history could not be analyzed."
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        status={{
          ...HEALTHY,
          code: "not-connected",
          managed: false,
          bound: false,
          router: "not-checked",
        }}
      />,
    );

    expect(markup).toContain("Not connected");
    expect(markup).toContain("Local chat history could not be analyzed.");
    expect(markup).toContain('type="checkbox"');
    expect(markup).toContain(">Connect Codex</button>");
    expect(markup).not.toContain("integration-history__spinner");
  });

  it("keeps a bounded recovery code, diagnostics link and manual instructions visible", () => {
    const markup = renderToStaticMarkup(
      <IntegrationPanel
        error={null}
        history={HISTORY}
        historyError={null}
        historyLoading={false}
        message={null}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
        onRepair={() => undefined}
        onRestoreHistory={() => undefined}
        onRestartCodex={() => undefined}
        pending={null}
        recoveryFailure={{
          message: "Chat history could not be restored safely.",
          supportCode: "history-operation-failed:stopped-action-failed:backup:insufficient-storage",
        }}
        status={HEALTHY}
      />,
    );

    expect(markup).toContain("The last recovery attempt failed");
    expect(markup).toContain(
      "history-operation-failed:stopped-action-failed:backup:insufficient-storage",
    );
    expect(markup).toContain('href="#/diagnostics"');
    expect(markup).toContain("codex-routerctl history-reverse --yes");
    expect(markup).toContain("codex-routerctl disconnect");
    expect(markup).toContain("Reinstalling Codex is not required");
  });
});
