import { accountId } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import { NativeAuthorizedCredentialCoordinator } from "./native-authorized-credential-coordinator.js";

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000081");

describe("NativeAuthorizedCredentialCoordinator", () => {
  it("does not restart Codex for an inactive or automatically routed account", async () => {
    const restartWithCodexStopped = vi.fn();
    const coordinator = new NativeAuthorizedCredentialCoordinator({
      nativeAuthMode: {
        nativeCredentialOwnerAccountId: vi.fn().mockReturnValue(null),
        replaceAuthorizedActiveCredentialWhileStopped: vi.fn(),
      },
      desktopRestarter: { restartWithCodexStopped },
    });

    await expect(coordinator.reconcile(ACCOUNT)).resolves.toBe("not-active");
    expect(restartWithCodexStopped).not.toHaveBeenCalled();
  });

  it("replaces an active native credential only while Codex is stopped", async () => {
    const order: string[] = [];
    const replaceAuthorizedActiveCredentialWhileStopped = vi.fn(() => {
      order.push("replace");
      return Promise.resolve(true);
    });
    const restartWithCodexStopped = vi.fn(async (action?: () => Promise<void>) => {
      order.push("stop");
      await action?.();
      order.push("start");
      return "restarted" as const;
    });
    const coordinator = new NativeAuthorizedCredentialCoordinator({
      nativeAuthMode: {
        nativeCredentialOwnerAccountId: vi.fn().mockReturnValue(ACCOUNT),
        replaceAuthorizedActiveCredentialWhileStopped,
      },
      desktopRestarter: { restartWithCodexStopped },
    });

    await expect(coordinator.reconcile(ACCOUNT)).resolves.toBe("restarted");
    expect(order).toEqual(["stop", "replace", "start"]);
  });

  it("replaces an automatic interface credential through the same stopped-Codex transaction", async () => {
    const replace = vi.fn().mockResolvedValue(true);
    const restart = vi.fn(async (action?: () => Promise<void>) => {
      await action?.();
      return "restarted" as const;
    });
    const coordinator = new NativeAuthorizedCredentialCoordinator({
      nativeAuthMode: {
        nativeCredentialOwnerAccountId: () => ACCOUNT,
        replaceAuthorizedActiveCredentialWhileStopped: replace,
      },
      desktopRestarter: { restartWithCodexStopped: restart },
    });
    await expect(coordinator.reconcile(ACCOUNT)).resolves.toBe("restarted");
    expect(replace).toHaveBeenCalledWith(ACCOUNT);
    expect(restart).toHaveBeenCalledOnce();
  });

  it("preserves the stopped action failure as the reconciliation cause", async () => {
    const failure = new Error("atomic credential replacement failed");
    const coordinator = new NativeAuthorizedCredentialCoordinator({
      nativeAuthMode: {
        nativeCredentialOwnerAccountId: vi.fn().mockReturnValue(ACCOUNT),
        replaceAuthorizedActiveCredentialWhileStopped: vi.fn().mockRejectedValue(failure),
      },
      desktopRestarter: {
        restartWithCodexStopped: vi.fn(async (action?: () => Promise<void>) => {
          await action?.().catch(() => undefined);
          return "stopped-action-failed" as const;
        }),
      },
    });

    await expect(coordinator.reconcile(ACCOUNT)).rejects.toMatchObject({
      code: "operation-failed",
      cause: failure,
    });
  });
});
