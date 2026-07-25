import { describe, expect, it } from "vitest";

import { ApplicationDataPathError, resolveApplicationDataDirectory } from "./application-data.js";

describe("resolveApplicationDataDirectory", () => {
  it("uses the standard per-user macOS Application Support directory", () => {
    expect(
      resolveApplicationDataDirectory({
        platform: "darwin",
        homeDirectory: "/Users/alice",
      }),
    ).toBe("/Users/alice/Library/Application Support/Codex Multi-Account Auto-Switcher");
  });

  it("uses the explicit Windows roaming application-data directory", () => {
    expect(
      resolveApplicationDataDirectory({
        platform: "win32",
        homeDirectory: String.raw`C:\Users\alice`,
        roamingAppDataDirectory: String.raw`D:\Profiles\alice\Roaming`,
      }),
    ).toBe(String.raw`D:\Profiles\alice\Roaming\Codex Multi-Account Auto-Switcher`);
  });

  it("falls back to the conventional Windows roaming directory", () => {
    expect(
      resolveApplicationDataDirectory({
        platform: "win32",
        homeDirectory: String.raw`C:\Users\alice`,
      }),
    ).toBe(String.raw`C:\Users\alice\AppData\Roaming\Codex Multi-Account Auto-Switcher`);
  });

  it.each([
    { platform: "darwin", homeDirectory: "Users/alice" },
    { platform: "darwin", homeDirectory: "/Users/alice\0unsafe" },
    {
      platform: "win32",
      homeDirectory: String.raw`C:\Users\alice`,
      roamingAppDataDirectory: "Profiles\\alice",
    },
  ])("rejects an unsafe or ambiguous base path %#", (input) => {
    expect(() => resolveApplicationDataDirectory(input)).toThrow(ApplicationDataPathError);
  });

  it("rejects platforms outside the version 1 support policy", () => {
    expect(() =>
      resolveApplicationDataDirectory({
        platform: "linux",
        homeDirectory: "/home/alice",
      }),
    ).toThrow("Unsupported desktop platform: linux");
  });
});
