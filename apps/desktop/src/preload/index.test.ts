import { describe, expect, it, vi } from "vitest";
import type { RendererApi } from "@codex-switcher/shared-ipc";
import { ipcChannels } from "@codex-switcher/shared-ipc";

const mock = vi.hoisted(() => ({
  expose: vi.fn(),
  on: vi.fn(),
  remove: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: mock.expose },
  ipcRenderer: { on: mock.on, removeListener: mock.remove, invoke: mock.invoke },
}));

describe("payload-free quota subscriptions", () => {
  it("validates and cleans up the quota event without invoking reads", async () => {
    vi.resetModules();
    await import("./index.js");
    const api = mock.expose.mock.calls.at(-1)?.[1] as RendererApi;
    const listener = vi.fn(() => {
      throw new Error("synthetic observer failure");
    });
    const unsubscribe = api.onQuotaRefreshChanged(listener);
    const handler = mock.on.mock.calls.at(-1)?.[1] as (event: unknown, value: unknown) => void;
    expect(mock.on).toHaveBeenLastCalledWith(ipcChannels.quotaRefreshChanged, handler);
    handler({}, { apiVersion: 2 });
    handler({}, { apiVersion: 1, accountId: "private" });
    expect(listener).not.toHaveBeenCalled();
    expect(() => handler({}, { apiVersion: 1 })).not.toThrow();
    expect(listener).toHaveBeenCalledOnce();
    expect(mock.invoke).not.toHaveBeenCalled();
    unsubscribe();
    expect(mock.remove).toHaveBeenLastCalledWith(ipcChannels.quotaRefreshChanged, handler);
  });
});
