import { describe, expect, it, vi } from "vitest";

import { GitHubLatestReleaseClient, ManualUpgradeActions } from "./manual-upgrade-actions.js";

describe("manual upgrade actions", () => {
  it("detects a newer release but never downloads an installer", async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const actions = new ManualUpgradeActions({
      currentVersion: "1.0.0",
      source: { enabled: true, owner: "product-owner", repository: "codex-switcher" },
      latestReleaseClient: {
        getLatest: vi.fn().mockResolvedValue({
          version: "1.1.0",
          url: "https://github.com/product-owner/codex-switcher/releases/tag/v1.1.0",
        }),
      },
      openExternal,
      now: () => new Date("2026-07-23T10:00:00.000Z"),
    });

    await expect(actions.check()).resolves.toMatchObject({
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateAvailable: true,
    });
    await expect(actions.openReleasePage()).resolves.toEqual({ apiVersion: 1, opened: true });
    expect(openExternal).toHaveBeenCalledWith(
      "https://github.com/product-owner/codex-switcher/releases/latest",
    );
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
});
