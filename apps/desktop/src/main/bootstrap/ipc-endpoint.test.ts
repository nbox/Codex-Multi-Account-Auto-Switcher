import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";

import { describe, expect, it, vi } from "vitest";

import { createElectronIpcEndpoint, isTrustedIpcSender, observeIpcResult } from "./ipc-endpoint.js";
import type { IpcInvocationObserver } from "./ipc-endpoint.js";

function webContentsIdentity(): WebContents {
  const mainFrame = {};
  return {
    isDestroyed: () => false,
    mainFrame,
  } as unknown as WebContents;
}

describe("Electron IPC endpoint", () => {
  it("does not report process launch as success when post-launch authentication failed", () => {
    expect(
      observeIpcResult({
        apiVersion: 1,
        outcome: "restarted",
        historyOutcome: "not-requested",
        errorCode: "native-auth-missing",
        failurePhase: "credential",
      }),
    ).toEqual({
      outcome: "error",
      resultCode: "restarted:not-requested:native-auth-missing:credential",
    });
  });

  it("classifies bounded business outcomes without exposing response payloads", () => {
    expect(
      observeIpcResult({
        apiVersion: 1,
        changed: true,
        status: {},
        errorCode: "history-processes-running",
        desktopOutcome: "codex-cli-running",
        bearerToken: "must-not-be-observed",
      }),
    ).toEqual({
      outcome: "error",
      resultCode: "history-processes-running:codex-cli-running",
    });
    expect(
      observeIpcResult({
        apiVersion: 1,
        changed: false,
        status: {},
        errorCode: "unknown",
        failureStage: "restore",
        failureCause: "filesystem-failed",
      }),
    ).toEqual({
      outcome: "error",
      resultCode: "unknown:restore:filesystem-failed",
    });
    expect(
      observeIpcResult({
        apiVersion: 1,
        outcome: "restarted",
        historyOutcome: "migrated",
      }),
    ).toEqual({ outcome: "success", resultCode: "restarted:migrated" });
    expect(
      observeIpcResult({
        apiVersion: 1,
        outcome: "codex-cli-running",
        historyOutcome: "not-requested",
      }),
    ).toEqual({ outcome: "error", resultCode: "codex-cli-running:not-requested" });
    expect(
      observeIpcResult({
        apiVersion: 1,
        status: { mode: "native-manual" },
        outcome: "restarted",
        errorCode: null,
        failurePhase: null,
      }),
    ).toEqual({ outcome: "success", resultCode: "ok:restarted" });
    expect(
      observeIpcResult({
        apiVersion: 1,
        status: { mode: "automatic-router" },
        outcome: null,
        errorCode: "history-repair-required",
        failurePhase: "history",
      }),
    ).toEqual({
      outcome: "error",
      resultCode: "history-repair-required:history",
    });
    expect(
      observeIpcResult({
        apiVersion: 1,
        outcome: "restarted",
        result: { deletedCount: 2, failedThreadIds: [] },
      }),
    ).toEqual({ outcome: "success", resultCode: "restarted:complete" });
    expect(
      observeIpcResult({
        apiVersion: 1,
        outcome: "stopped-action-failed",
        result: null,
      }),
    ).toEqual({ outcome: "error", resultCode: "stopped-action-failed:no-result" });
    expect(observeIpcResult({ errorCode: "secret with spaces" })).toEqual({
      outcome: "success",
    });
  });

  it("accepts only the owned top-level renderer frame", () => {
    const trusted = webContentsIdentity();
    const trustedEvent = {
      sender: trusted,
      senderFrame: trusted.mainFrame,
    } as IpcMainInvokeEvent;

    expect(isTrustedIpcSender(trustedEvent, trusted)).toBe(true);
    expect(
      isTrustedIpcSender({ sender: trusted, senderFrame: {} } as IpcMainInvokeEvent, trusted),
    ).toBe(false);
    expect(
      isTrustedIpcSender(
        { sender: webContentsIdentity(), senderFrame: trusted.mainFrame },
        trusted,
      ),
    ).toBe(false);
    expect(isTrustedIpcSender(trustedEvent, undefined)).toBe(false);
  });

  it("rejects unauthorized invocations and observes only completed trusted calls", async () => {
    let invoke: ((event: IpcMainInvokeEvent, request: unknown) => unknown) | undefined;
    const ipcMain = {
      handle: vi.fn(
        (_channel: string, listener: (event: IpcMainInvokeEvent, request: unknown) => unknown) => {
          invoke = listener;
        },
      ),
      removeHandler: vi.fn(),
    } as unknown as IpcMain;
    const trusted = webContentsIdentity();
    const completed = vi.fn<IpcInvocationObserver["completed"]>();
    const observer = { completed };
    const endpoint = createElectronIpcEndpoint(ipcMain, () => trusted, observer);
    const handler = vi.fn((request: unknown) => request);
    endpoint.register("test:channel", handler);

    const call = invoke;
    if (call === undefined) throw new Error("IPC handler was not registered");

    const untrusted = webContentsIdentity();
    await expect(
      call({ sender: untrusted, senderFrame: untrusted.mainFrame } as IpcMainInvokeEvent, {
        value: "blocked",
      }),
    ).rejects.toThrow("IPC sender is not authorized");
    expect(handler).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();

    await expect(
      call({ sender: trusted, senderFrame: trusted.mainFrame } as IpcMainInvokeEvent, {
        value: "accepted",
      }),
    ).resolves.toEqual({ value: "accepted" });
    expect(handler).toHaveBeenCalledOnce();
    expect(completed).toHaveBeenCalledOnce();
    expect(completed.mock.calls[0]?.[0]).toMatchObject({
      channel: "test:channel",
      outcome: "success",
    });
    expect(completed.mock.calls[0]?.[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it("passes the original failure to diagnostics without changing the renderer rejection", async () => {
    let invoke: ((event: IpcMainInvokeEvent, request: unknown) => unknown) | undefined;
    const ipcMain = {
      handle: vi.fn(
        (_channel: string, listener: (event: IpcMainInvokeEvent, request: unknown) => unknown) => {
          invoke = listener;
        },
      ),
      removeHandler: vi.fn(),
    } as unknown as IpcMain;
    const trusted = webContentsIdentity();
    const completed = vi.fn<IpcInvocationObserver["completed"]>();
    const endpoint = createElectronIpcEndpoint(ipcMain, () => trusted, { completed });
    const failure = Object.assign(new Error("native mutation blocked"), {
      code: "ACCOUNT_ACTIVE_IN_NATIVE_MODE",
    });
    endpoint.register("test:failure", () => Promise.reject(failure));

    const call = invoke;
    if (call === undefined) throw new Error("IPC handler was not registered");
    await expect(
      call({ sender: trusted, senderFrame: trusted.mainFrame } as IpcMainInvokeEvent, {}),
    ).rejects.toBe(failure);
    expect(completed).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "test:failure",
        outcome: "error",
        error: failure,
      }),
    );
  });
});
