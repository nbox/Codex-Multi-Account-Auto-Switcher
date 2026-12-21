import { describe, expect, it, vi } from "vitest";

import { GitHubLatestReleaseClient, ManualUpgradeActions } from "./manual-upgrade-actions.js";

describe("manual upgrade actions", () => {
  it("detects a newer release and opens the platform installer", async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const preferences = {
      read: vi.fn().mockReturnValue({ skippedVersion: null, updatesDisabled: false }),
      write: vi.fn().mockResolvedValue(undefined),
    };
    const actions = new ManualUpgradeActions({
      currentVersion: "1.0.0",
      source: {
        enabled: true,
        owner: "product-owner",
        repository: "codex-switcher",
        artifacts: {
          macosArm64Dmg: "codex-switcher-\${version}-macos-arm64.dmg",
          macosX64Dmg: "codex-switcher-\${version}-macos-x64.dmg",
          windowsX64Installer: "codex-switcher-\${version}-windows-x64-setup.exe",
        },
        homebrew: {
          tapOwner: "product-owner",
          tapRepository: "homebrew-tap",
          caskSlug: "codex-switcher",
        },
      },
      latestReleaseClient: {
        getLatest: vi.fn().mockResolvedValue({
          version: "1.1.0",
          url: "https://github.com/product-owner/codex-switcher/releases/tag/v1.1.0",
        }),
      },
      openExternal,
      now: () => new Date("2026-07-23T10:00:00.000Z"),
      platform: "darwin",
      architecture: "arm64",
      preferences,
      homebrewAvailable: () => Promise.resolve(true),
    });

    await expect(actions.check()).resolves.toMatchObject({
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateAvailable: true,
      downloadUrl:
        "https://github.com/product-owner/codex-switcher/releases/download/v1.1.0/codex-switcher-1.1.0-macos-arm64.dmg",
      homebrewUpgradeCommand: "brew upgrade --cask product-owner/homebrew-tap/codex-switcher",
    });
    await actions.openDownload();
    expect(openExternal).toHaveBeenCalledWith(
      "https://github.com/product-owner/codex-switcher/releases/download/v1.1.0/codex-switcher-1.1.0-macos-arm64.dmg",
    );
    await actions.setPreferences({ version: "1.1.0", skipVersion: true, disableUpdates: false });
    expect(preferences.write).toHaveBeenCalledWith({
      skippedVersion: "1.1.0",
      updatesDisabled: false,
    });
    await expect(actions.openReleasePage()).resolves.toEqual({ apiVersion: 1, opened: true });
    expect(openExternal).toHaveBeenCalledWith(
      "https://github.com/product-owner/codex-switcher/releases/latest",
    );
  });

  it.each([
    ["darwin", "x64", "codex-switcher-1.1.0-macos-x64.dmg"],
    ["win32", "x64", "codex-switcher-1.1.0-windows-x64-setup.exe"],
  ] as const)("selects the %s/%s installer", async (platform, architecture, artifact) => {
    const actions = new ManualUpgradeActions({
      currentVersion: "1.0.0",
      source: {
        enabled: true,
        owner: "product-owner",
        repository: "codex-switcher",
        artifacts: {
          macosArm64Dmg: "codex-switcher-\${version}-macos-arm64.dmg",
          macosX64Dmg: "codex-switcher-\${version}-macos-x64.dmg",
          windowsX64Installer: "codex-switcher-\${version}-windows-x64-setup.exe",
        },
      },
      latestReleaseClient: {
        getLatest: vi.fn().mockResolvedValue({
          version: "1.1.0",
          url: "https://github.com/product-owner/codex-switcher/releases/tag/v1.1.0",
        }),
      },
      openExternal: vi.fn().mockResolvedValue(undefined),
      platform,
      architecture,
    });

    await expect(actions.check()).resolves.toMatchObject({
      downloadUrl: `https://github.com/product-owner/codex-switcher/releases/download/v1.1.0/${artifact}`,
    });
  });

  it("remains disabled for fixture metadata", async () => {
    const getLatest = vi.fn();
    const actions = new ManualUpgradeActions({
      currentVersion: "1.0.0",
      source: { enabled: false, owner: "fixture-owner", repository: "fixture-repository" },
      latestReleaseClient: { getLatest },
      openExternal: vi.fn(),
    });

    await expect(actions.check()).resolves.toMatchObject({ supported: false });
    await expect(actions.openReleasePage()).rejects.toThrow("not configured");
    expect(getLatest).not.toHaveBeenCalled();
  });

  it("validates the GitHub response identity and size", async () => {
    const response = new Response(
      JSON.stringify({
        tag_name: "v1.1.0",
        html_url: "https://github.com/product-owner/codex-switcher/releases/tag/v1.1.0",
        draft: false,
        prerelease: false,
      }),
      { status: 200 },
    );
    const request = vi.fn().mockResolvedValue(response);
    const client = new GitHubLatestReleaseClient(request);
    await expect(client.getLatest("product-owner", "codex-switcher")).resolves.toMatchObject({
      version: "1.1.0",
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([403, 429])(
    "uses the canonical public redirect when the API returns %d",
    async (status) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("throttled", { status }))
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: "/product-owner/codex-switcher/releases/tag/v1.1.0" },
          }),
        );
      await expect(
        new GitHubLatestReleaseClient(request).getLatest("product-owner", "codex-switcher"),
      ).resolves.toEqual({
        version: "1.1.0",
        url: "https://github.com/product-owner/codex-switcher/releases/tag/v1.1.0",
      });
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenNthCalledWith(
        2,
        "https://github.com/product-owner/codex-switcher/releases/latest",
        expect.objectContaining({ redirect: "manual", signal: request.mock.calls[0]?.[1]?.signal }),
      );
    },
  );

  it.each([
    "https://example.test/product-owner/codex-switcher/releases/tag/v1.1.0",
    "/another-owner/codex-switcher/releases/tag/v1.1.0",
    "/product-owner/codex-switcher/releases/tag/v1.1.0-rc.1",
    "/product-owner/codex-switcher/releases/tag/v1.1.0?redirect=1",
  ])("rejects an unsafe or non-stable latest redirect: %s", async (location) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
    await expect(
      new GitHubLatestReleaseClient(request).getLatest("product-owner", "codex-switcher"),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  });
});
