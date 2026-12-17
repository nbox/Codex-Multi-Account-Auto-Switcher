import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import type { InvokeHandler, IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import { IpcRoutingService } from "./ipc-routing-service.js";

const ACCOUNT_ID = "00000000-0000-4000-8000-000000000081";
const AUTOMATIC_POLICY_STATUS = {
  accountPoolMode: "compatible" as const,
  customAccountIds: [] as string[],
  requireModelCompatibility: true,
  retryTransientErrors: true,
  retryCapacityErrors: true,
  maxRetryAttempts: 20,
  maxRetryAttemptsPerAccount: 3,
  poolRetryIntervalMs: 60_000,
};

class TestEndpoint implements IpcEndpoint {
  readonly handlers = new Map<string, InvokeHandler>();
  public register(channel: string, handler: InvokeHandler): void {
    this.handlers.set(channel, handler);
  }
  public unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcRoutingService", () => {
  it("validates, delegates and unregisters every routing channel", async () => {
    const status = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      mode: "automatic",
      globalPinAccountId: null,
      automaticStrategy: "active-first",
      activeAccountId: null,
      ...AUTOMATIC_POLICY_STATUS,
    });
    const setGlobalPin = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      mode: "manual",
      globalPinAccountId: ACCOUNT_ID,
      automaticStrategy: "active-first",
      activeAccountId: ACCOUNT_ID,
      ...AUTOMATIC_POLICY_STATUS,
    });
    const clearGlobalPin = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      mode: "automatic",
      globalPinAccountId: null,
      automaticStrategy: "active-first",
      activeAccountId: ACCOUNT_ID,
      ...AUTOMATIC_POLICY_STATUS,
    });
    const setAutomaticStrategy = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      mode: "automatic",
      globalPinAccountId: null,
      automaticStrategy: "quota-aware",
      activeAccountId: ACCOUNT_ID,
      ...AUTOMATIC_POLICY_STATUS,
    });
    const setAutomaticPreferences = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      mode: "automatic",
      globalPinAccountId: null,
      automaticStrategy: "active-first",
      activeAccountId: null,
      ...AUTOMATIC_POLICY_STATUS,
    });
    const endpoint = new TestEndpoint();
    const service = new IpcRoutingService(endpoint, {
      status,
      setGlobalPin,
      clearGlobalPin,
      setAutomaticStrategy,
      setAutomaticPreferences,
    });
    service.start();

    await expect(
      endpoint.handlers.get(ipcChannels.getRoutingStatus)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ mode: "automatic" });
    await expect(
      endpoint.handlers.get(ipcChannels.setGlobalPin)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
      }),
    ).resolves.toMatchObject({ mode: "manual" });
    await expect(
      endpoint.handlers.get(ipcChannels.clearGlobalPin)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ mode: "automatic" });
    await expect(
      endpoint.handlers.get(ipcChannels.setAutomaticRoutingStrategy)?.({
        apiVersion: 1,
        strategy: "quota-aware",
      }),
    ).resolves.toMatchObject({ automaticStrategy: "quota-aware" });
    await expect(
      endpoint.handlers.get(ipcChannels.setAutomaticRoutingPreferences)?.({
        apiVersion: 1,
        accountPoolMode: "paid",
        customAccountIds: [],
        requireModelCompatibility: true,
        retryTransientErrors: true,
        retryCapacityErrors: true,
        maxRetryAttempts: 20,
        maxRetryAttemptsPerAccount: 3,
        recoveryTimeoutMs: 600_000,
        retryIntervalMs: 5_000,
        poolRetryIntervalMs: 120_000,
      }),
    ).resolves.toMatchObject({ mode: "automatic" });
    await expect(
      endpoint.handlers.get(ipcChannels.setGlobalPin)?.({
        apiVersion: 1,
        accountId: "invalid",
      }),
    ).rejects.toThrow();
    expect(setGlobalPin).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(setAutomaticPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetryAttempts: 20,
        maxRetryAttemptsPerAccount: 3,
        recoveryTimeoutMs: 600_000,
        retryIntervalMs: 5_000,
        poolRetryIntervalMs: 120_000,
      }),
    );

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
