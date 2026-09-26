import { describe, expect, it, vi } from "vitest";

import {
  CodexVersionActions,
  createInstalledCodexVersionReader,
  OpenAiCodexVersionSource,
  parseMacosCodexAppcast,
  parseWindowsCodexUpdate,
} from "./codex-version-actions.js";

const APPCAST = `<?xml version="1.0" encoding="utf-8"?>
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <item>
      <title>26.825.41651</title>
      <pubDate>Sat, 29 Aug 2026 03:36:39 +0000</pubDate>
      <sparkle:shortVersionString>26.825.41651</sparkle:shortVersionString>
      <enclosure url="https://persistent.oaistatic.com/codex-app-prod/latest.zip" length="595252422" />
      <sparkle:deltas>
        <enclosure url="https://persistent.oaistatic.com/codex-app-prod/delta" sparkle:deltaFrom="7303" length="100" />
      </sparkle:deltas>
    </item>
    <item>
      <title>26.825.32147</title>
      <pubDate>Fri, 28 Aug 2026 06:56:03 +0000</pubDate>
      <sparkle:shortVersionString>26.825.32147</sparkle:shortVersionString>
      <enclosure url="https://persistent.oaistatic.com/codex-app-prod/previous.zip" length="594222100" />
    </item>
  </channel>
</rss>`;

describe("Codex version actions", () => {
  it("parses full macOS artifacts and marks the newest release", () => {
    expect(parseMacosCodexAppcast(APPCAST)).toEqual({
      releases: [
        {
          version: "26.825.41651",
          publishedAt: "2026-08-29T03:36:39.000Z",
          sizeBytes: 595_252_422,
          latest: true,
          downloadAvailable: true,
          downloadUrl: "https://persistent.oaistatic.com/codex-app-prod/latest.zip",
        },
        {
          version: "26.825.32147",
          publishedAt: "2026-08-28T06:56:03.000Z",
          sizeBytes: 594_222_100,
          latest: false,
          downloadAvailable: true,
          downloadUrl: "https://persistent.oaistatic.com/codex-app-prod/previous.zip",
        },
      ],
    });
  });

  it("parses the current Windows Store version", () => {
    expect(
      parseWindowsCodexUpdate({
        schemaVersion: 1,
        buildVersion: "26.825.5331.0",
        storeProductId: "9PLM9XGG6VKS",
      }),
    ).toMatchObject({ releases: [{ version: "26.825.5331.0", latest: true }] });
  });

  it("reads the official feed, caches it, and opens only a listed version", async () => {
    const source = new OpenAiCodexVersionSource(
      vi.fn().mockResolvedValue(new Response(APPCAST, { status: 200 })),
    );
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const actions = new CodexVersionActions({
      platform: "darwin",
      architecture: "arm64",
      source,
      readInstalledVersion: vi.fn().mockResolvedValue("26.825.32147"),
      openExternal,
      now: () => new Date("2026-08-29T04:00:00.000Z"),
    });

    await expect(actions.list(true)).resolves.toMatchObject({
      installedVersion: "26.825.32147",
      latestVersion: "26.825.41651",
      historyAvailable: true,
      releases: [{ version: "26.825.41651" }, { version: "26.825.32147" }],
    });
    await expect(actions.openDownload("26.825.32147")).resolves.toEqual({
      apiVersion: 1,
      opened: true,
    });
    expect(openExternal).toHaveBeenCalledWith(
      "https://persistent.oaistatic.com/codex-app-prod/previous.zip",
    );
    await expect(actions.openDownload("26.700.00000")).rejects.toThrow("not available");
  });

  it("returns the last in-memory snapshot when a forced refresh fails", async () => {
    const source = { read: vi.fn().mockResolvedValue(parseMacosCodexAppcast(APPCAST)) };
    const actions = new CodexVersionActions({
      platform: "darwin",
      architecture: "arm64",
      source,
      readInstalledVersion: vi.fn().mockResolvedValue(null),
      openExternal: vi.fn(),
    });
    await actions.list(true);
    source.read.mockRejectedValueOnce(new Error("offline"));
    await expect(actions.list(true)).resolves.toMatchObject({ fromCache: true });
  });

  it("reads a macOS bundle version without interpreting the plist in JavaScript", async () => {
    const run = vi.fn().mockResolvedValue("26.825.41651");
    const readVersion = createInstalledCodexVersionReader({
      platform: "darwin",
      discoverDesktop: () => ({
        status: "found",
        target: {
          applicationPath: "/Applications/ChatGPT.app",
          executablePath: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT",
          auxiliaryExecutablePath: "/Applications/ChatGPT.app/Contents/Resources/codex",
        },
      }),
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      run,
    });

    await expect(readVersion()).resolves.toBe("26.825.41651");
    expect(run).toHaveBeenCalledWith(
      "/usr/bin/plutil",
      expect.arrayContaining(["/Applications/ChatGPT.app/Contents/Info.plist"]),
    );
  });

  it("derives the Windows executable name from the discovered desktop bundle", async () => {
    const run = vi.fn().mockResolvedValue("26.825.5331.0");
    const readVersion = createInstalledCodexVersionReader({
      platform: "win32",
      discover: () => ({
        status: "found",
        candidate: {
          path: "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0\\Codex\\resources\\codex.exe",
          source: "desktop-bundle",
          launchMode: "direct",
        },
      }),
      run,
    });

    await expect(readVersion()).resolves.toBe("26.825.5331.0");
    expect(run).toHaveBeenCalledWith(
      "powershell.exe",
      expect.arrayContaining([
        "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0\\Codex\\Codex.exe",
      ]),
    );
  });
});
