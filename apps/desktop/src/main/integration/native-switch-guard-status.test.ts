import { describe, expect, it, vi } from "vitest";

import { nativeSwitchGuardStatus } from "./native-switch-guard-status.js";

describe("nativeSwitchGuardStatus", () => {
  const nativeAuthMode = () => ({
    status: vi.fn().mockResolvedValue({
      mode: "automatic-router",
      activeAccountId: "account-a",
      observedAccount: { state: "matched" },
      available: true,
      errorCode: null,
    }),
    interfaceAccountId: vi.fn().mockReturnValue("account-a"),
  });

  it("reports drain and switch before attempting native status reads", async () => {
    const mode = nativeAuthMode();
    await expect(
      nativeSwitchGuardStatus({ barrierState: () => "draining", nativeAuthMode: mode }),
    ).resolves.toEqual({ apiVersion: 1, state: "refresh-draining" });
    await expect(
      nativeSwitchGuardStatus({ barrierState: () => "frozen", nativeAuthMode: mode }),
    ).resolves.toEqual({ apiVersion: 1, state: "switching" });
    expect(mode.status).not.toHaveBeenCalled();
  });

  it("reports verified ownership only for a known healthy native account", async () => {
    const mode = nativeAuthMode();
    await expect(
      nativeSwitchGuardStatus({ barrierState: () => "idle", nativeAuthMode: mode }),
    ).resolves.toEqual({ apiVersion: 1, state: "ready" });
    expect(mode.status).toHaveBeenCalledWith({ readOnly: true });
  });

  it("explains untracked and unavailable native ownership", async () => {
    const mode = nativeAuthMode();
    mode.interfaceAccountId.mockReturnValueOnce(null);
    await expect(
      nativeSwitchGuardStatus({ barrierState: () => "idle", nativeAuthMode: mode }),
    ).resolves.toEqual({ apiVersion: 1, state: "interface-account-unset" });
    mode.status.mockRejectedValueOnce(new Error("native auth unreadable"));
    await expect(
      nativeSwitchGuardStatus({ barrierState: () => "idle", nativeAuthMode: mode }),
    ).resolves.toEqual({ apiVersion: 1, state: "ownership-unverified" });
  });

  it("uses the neutral warning for unsupported credential storage", async () => {
    const mode = nativeAuthMode();
    mode.status.mockResolvedValueOnce({
      mode: "native-manual",
      activeAccountId: null,
      observedAccount: null,
      available: false,
      errorCode: "credential-store-unsupported",
    });

    await expect(
      nativeSwitchGuardStatus({ barrierState: () => "idle", nativeAuthMode: mode }),
    ).resolves.toEqual({ apiVersion: 1, state: "ownership-unverified" });
  });

  it("routes profile changes to the dedicated integration recovery state", async () => {
    const mode = nativeAuthMode();
    mode.status.mockResolvedValueOnce({ available: false, errorCode: "native-profile-changed" });
    await expect(
      nativeSwitchGuardStatus({ barrierState: () => "idle", nativeAuthMode: mode }),
    ).resolves.toEqual({ apiVersion: 1, state: "profile-unverified" });
  });
});
