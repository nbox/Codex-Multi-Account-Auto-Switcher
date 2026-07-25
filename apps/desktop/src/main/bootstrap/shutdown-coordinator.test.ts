import { describe, expect, it, vi } from "vitest";

import { ShutdownCoordinator } from "./shutdown-coordinator.js";

describe("ShutdownCoordinator", () => {
  it("prevents the initial quit until services stop", async () => {
    const preventDefault = vi.fn();
    const exit = vi.fn();
    const stopServices = vi.fn(async () => Promise.resolve());
    const coordinator = new ShutdownCoordinator({
      exit,
      reportFailure: vi.fn(),
      stopServices,
    });

    coordinator.handleBeforeQuit({ preventDefault });
    await coordinator.waitForShutdown();

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopServices).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(0);
    expect(coordinator.state).toBe("stopped");
  });

  it("coalesces repeated quit requests while shutdown is active", async () => {
    let releaseStop: (() => void) | undefined;
    const stopServices = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseStop = resolve;
        }),
    );
    const preventFirst = vi.fn();
    const preventSecond = vi.fn();
    const exit = vi.fn();
    const coordinator = new ShutdownCoordinator({
      exit,
      reportFailure: vi.fn(),
      stopServices,
    });

    coordinator.handleBeforeQuit({ preventDefault: preventFirst });
    coordinator.handleBeforeQuit({ preventDefault: preventSecond });
    expect(stopServices).toHaveBeenCalledOnce();
    expect(preventFirst).toHaveBeenCalledOnce();
    expect(preventSecond).toHaveBeenCalledOnce();

    if (!releaseStop) throw new Error("Stop promise was not created");
    releaseStop();
    await coordinator.waitForShutdown();
    expect(exit).toHaveBeenCalledOnce();
  });

  it("reports cleanup failure and exits non-zero", async () => {
    const failure = new Error("cleanup failed");
    const reportFailure = vi.fn();
    const exit = vi.fn();
    const coordinator = new ShutdownCoordinator({
      exit,
      reportFailure,
      stopServices: () => Promise.reject(failure),
    });

    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await coordinator.waitForShutdown();

    expect(reportFailure).toHaveBeenCalledWith(failure);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
