import { describe, expect, it, vi } from "vitest";

import { ipcChannels } from "@codex-switcher/shared-ipc";

import { IpcFindInPageService } from "./ipc-find-in-page-service.js";

function endpointFixture() {
  const handlers = new Map<string, (request: unknown) => unknown>();
  return {
    handlers,
    register: vi.fn((channel: string, handler: (request: unknown) => unknown) => {
      handlers.set(channel, handler);
    }),
    unregister: vi.fn((channel: string) => {
      handlers.delete(channel);
    }),
  };
}

describe("IpcFindInPageService", () => {
  it("validates search requests and forwards the search options", () => {
    const endpoint = endpointFixture();
    const find = vi.fn().mockReturnValue({ apiVersion: 1, requestId: 7 });
    const stop = vi.fn();
    const service = new IpcFindInPageService(endpoint, { find, stop });
    service.start();

    expect(
      endpoint.handlers.get(ipcChannels.findInPage)?.({
        apiVersion: 1,
        text: "account@example.com",
        forward: false,
        findNext: true,
      }),
    ).toEqual({ apiVersion: 1, requestId: 7 });
    expect(find).toHaveBeenCalledWith({
      text: "account@example.com",
      forward: false,
      findNext: true,
    });

    expect(() =>
      endpoint.handlers.get(ipcChannels.findInPage)?.({
        apiVersion: 1,
        text: "",
        forward: true,
        findNext: true,
      }),
    ).toThrow();
  });

  it("stops the active search and unregisters both handlers", () => {
    const endpoint = endpointFixture();
    const stop = vi.fn();
    const service = new IpcFindInPageService(endpoint, {
      find: vi.fn().mockReturnValue({ apiVersion: 1, requestId: 1 }),
      stop,
    });
    service.start();

    endpoint.handlers.get(ipcChannels.stopFindInPage)?.({ apiVersion: 1 });
    expect(stop).toHaveBeenCalledOnce();

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
