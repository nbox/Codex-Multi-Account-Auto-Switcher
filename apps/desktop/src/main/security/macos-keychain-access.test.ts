import { describe, expect, it, vi } from "vitest";

import { MACOS_KEYCHAIN_ACCESS_PATHS, openMacosKeychainAccess } from "./macos-keychain-access.js";

describe("openMacosKeychainAccess", () => {
  it("opens the first installed system application path", async () => {
    const openPath = vi.fn(() => Promise.resolve(""));

    await openMacosKeychainAccess(
      openPath,
      (candidate) => candidate === MACOS_KEYCHAIN_ACCESS_PATHS[1],
    );

    expect(openPath).toHaveBeenCalledOnce();
    expect(openPath).toHaveBeenCalledWith(MACOS_KEYCHAIN_ACCESS_PATHS[1]);
  });

  it("fails safely when Keychain Access cannot be found or opened", async () => {
    await expect(
      openMacosKeychainAccess(
        () => Promise.resolve(""),
        () => false,
      ),
    ).rejects.toThrow("not installed");
    await expect(
      openMacosKeychainAccess(
        () => Promise.resolve("launch failed"),
        () => true,
      ),
    ).rejects.toThrow("could not be opened");
  });
});
