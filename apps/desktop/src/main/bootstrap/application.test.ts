import { describe, expect, it, vi } from "vitest";

import { createDesktopApplication, type DesktopApplicationDependencies } from "./application.js";
import type { LifecycleService } from "./service-lifecycle.js";

function unusedActions<T extends object>(): T {
  return new Proxy({} as T, {
    get(_target, property) {
      throw new Error(`Composition must not invoke account actions: ${String(property)}`);
    },
  });
}

function idleService(name: string): LifecycleService {
  return { name, start() {}, stop() {} };
}

function composition(
  router: DesktopApplicationDependencies["router"],
  accountRuntime: LifecycleService,
  quotaPoolOverlay = idleService("overlay"),
) {
  return createDesktopApplication({
    appVersion: "0.1.0",
    platform: "darwin",
    ipcEndpoint: { register() {}, unregister() {} },
    router,
    accountRuntime,
    quotaPoolOverlay,
    createTrayService: () => idleService("tray"),
    resetNotifications: idleService("reset-notifications"),
    accountSwitchNotifications: idleService("switch-notifications"),
    developmentTrace: idleService("trace"),
    accountActions: unusedActions(),
    routingActions: unusedActions(),
    usageActions: unusedActions(),
    notificationActions: unusedActions(),
    systemPreferencesActions: unusedActions(),
    manualUpgradeActions: unusedActions(),
    codexVersionActions: unusedActions(),
    storageActions: unusedActions(),
    findInPageActions: unusedActions(),
    logActions: unusedActions(),
    diagnosticPreviewActions: unusedActions(),
    integrationActions: unusedActions(),
  });
}

const routerStatus = { state: "stopped", address: null, errorCode: null } as const;

describe("desktop application resource lifecycle", () => {
  it("does not start the router while account startup is pending or after it fails", async () => {
    let failAccountStartup!: (error: Error) => void;
    const ready = new Promise<void>((_resolve, reject) => {
      failAccountStartup = reject;
    });
    const startRouter = vi.fn();
    const application = composition(
      { ...idleService("router"), status: routerStatus, start: startRouter },
      { ...idleService("accounts"), start: () => ready },
    );
    const starting = application.lifecycle.start();
    const rejected = expect(starting).rejects.toThrow("account startup failed");
    try {
      await Promise.resolve();
      expect(startRouter).not.toHaveBeenCalled();
    } finally {
      failAccountStartup(new Error("account startup failed"));
      await rejected;
    }
    expect(startRouter).not.toHaveBeenCalled();
    expect(application.lifecycle.state).toBe("stopped");
  });

  it("finishes account startup before accepting work and stops the router before closing accounts", async () => {
    const events: string[] = [];
    const application = composition(
      {
        name: "router",
        status: routerStatus,
        start: () => void events.push("router:start"),
        stop: () => void events.push("router:stop"),
      },
      {
        name: "accounts",
        start: () => void events.push("accounts:start"),
        stop: () => void events.push("accounts:close"),
      },
    );

    await application.lifecycle.start();
    await application.lifecycle.stop();

    expect(events).toEqual(["accounts:start", "router:start", "router:stop", "accounts:close"]);
  });

  it("keeps account resources open until the router stop promise finishes", async () => {
    let finishRouterStop!: () => void;
    const routerStopped = new Promise<void>((resolve) => {
      finishRouterStop = resolve;
    });
    const closeAccounts = vi.fn();
    const stopRouter = vi.fn(() => routerStopped);
    const application = composition(
      { ...idleService("router"), status: routerStatus, stop: stopRouter },
      { ...idleService("accounts"), stop: closeAccounts },
    );
    await application.lifecycle.start();
    const stopping = application.lifecycle.stop();
    try {
      await vi.waitFor(() => expect(stopRouter).toHaveBeenCalledOnce());
      expect(closeAccounts).not.toHaveBeenCalled();
    } finally {
      finishRouterStop();
      await stopping;
    }
    expect(closeAccounts).toHaveBeenCalledOnce();
  });

  it("preserves the same dependency order during startup rollback", async () => {
    const events: string[] = [];
    const application = composition(
      {
        ...idleService("router"),
        status: routerStatus,
        stop: () => void events.push("router:stop"),
      },
      { ...idleService("accounts"), stop: () => void events.push("accounts:close") },
      {
        ...idleService("overlay"),
        start() {
          throw new Error("overlay startup failed");
        },
      },
    );

    await expect(application.lifecycle.start()).rejects.toThrow("overlay startup failed");
    expect(events).toEqual(["router:stop", "accounts:close"]);
    expect(application.lifecycle.state).toBe("stopped");
  });
});
