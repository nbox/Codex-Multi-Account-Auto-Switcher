import { describe, expect, it } from "vitest";

import { discoverCodexCli, splitCodexPathEntries } from "./discovery.js";

function fixture(existing: readonly string[], realpaths: Readonly<Record<string, string>> = {}) {
  const files = new Set(existing);
  return {
    isFile: (candidate: string) => files.has(candidate),
    realpath: (candidate: string) => realpaths[candidate] ?? candidate,
  };
}

describe("discoverCodexCli", () => {
  it("splits PATH with target-platform semantics", () => {
    expect(splitCodexPathEntries("/one:/two:: /three ", "darwin")).toEqual([
      "/one",
      "/two",
      "/three",
    ]);
    expect(splitCodexPathEntries("C:\\One;D:\\Two;; E:\\Three ", "win32")).toEqual([
      "C:\\One",
      "D:\\Two",
      "E:\\Three",
    ]);
  });

  it("gives a valid explicit override absolute priority", () => {
    const probe = fixture(["/opt/codex/bin/codex", "/Applications/ChatGPT.app/x"]);
    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { CODEX_SWITCHER_CODEX_BIN: "/opt/codex/bin/codex" },
        packagedCandidates: ["/Applications/ChatGPT.app/x"],
        ...probe,
      }),
    ).toEqual({
      status: "found",
      candidate: { path: "/opt/codex/bin/codex", source: "override", launchMode: "direct" },
    });
  });

  it("fails closed for a missing or relative override", () => {
    const probe = fixture([]);
    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { CODEX_SWITCHER_CODEX_BIN: "/missing/codex" },
        ...probe,
      }),
    ).toEqual({ status: "invalid-override", path: "/missing/codex" });
    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { CODEX_SWITCHER_CODEX_BIN: "relative/codex" },
        ...probe,
      }),
    ).toEqual({ status: "invalid-override", path: "relative/codex" });
  });

  it("detects the packaged macOS CLI before PATH", () => {
    const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex";
    const probe = fixture([bundled, "/usr/local/bin/codex"]);
    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { PATH: "/usr/local/bin" },
        homeDirectory: "/Users/alice",
        ...probe,
      }),
    ).toEqual({
      status: "found",
      candidate: { path: bundled, source: "desktop-bundle", launchMode: "direct" },
    });
  });

  it("prefers the merged desktop CLI wrapper over a legacy file in the same bundle", () => {
    const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
    const nested =
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    const legacy = "/Applications/ChatGPT.app/Contents/Resources/codex";
    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { PATH: "/usr/local/bin" },
        homeDirectory: "/Users/alice",
        ...fixture([bundled, nested, legacy, "/usr/local/bin/codex"]),
      }),
    ).toEqual({
      status: "found",
      candidate: { path: bundled, source: "desktop-bundle", launchMode: "direct" },
    });
  });

  it("detects a packaged Windows CLI with win32 path semantics", () => {
    const bundled = "C:\\Users\\alice\\AppData\\Local\\Programs\\ChatGPT\\resources\\codex.exe";
    const probe = fixture([bundled]);
    expect(
      discoverCodexCli({
        platform: "win32",
        environment: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        homeDirectory: "C:\\Users\\alice",
        ...probe,
      }),
    ).toEqual({
      status: "found",
      candidate: { path: bundled, source: "desktop-bundle", launchMode: "direct" },
    });
  });

  it("detects Codex installations across Windows program roots without duplicate probes", () => {
    const bundled = "C:\\Program Files (x86)\\Codex\\resources\\codex.exe";
    const result = discoverCodexCli({
      platform: "win32",
      environment: {
        ProgramFiles: "C:\\Program Files",
        ProgramW6432: "C:\\Program Files",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
      },
      ...fixture([bundled]),
    });

    expect(result).toEqual({
      status: "found",
      candidate: { path: bundled, source: "desktop-bundle", launchMode: "direct" },
    });
  });

  it("detects versioned Windows desktop and Store layouts", () => {
    const versioned =
      "C:\\Users\\alice\\AppData\\Local\\Programs\\ChatGPT\\app-1.2.3\\resources\\codex.exe";
    const store =
      "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3.0_x64__abc\\app\\resources\\codex.exe";
    const directories: Record<string, readonly string[]> = {
      "C:\\Users\\alice\\AppData\\Local\\Programs\\ChatGPT": ["app-1.2.2", "app-1.2.3"],
      "C:\\Program Files\\WindowsApps": ["OpenAI.Codex_1.2.3.0_x64__abc"],
    };
    const result = discoverCodexCli({
      platform: "win32",
      environment: {
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
        ProgramFiles: "C:\\Program Files",
      },
      listDirectories: (directory) => directories[directory] ?? [],
      ...fixture([versioned, store]),
    });

    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") {
      expect(result.candidates.map((candidate) => candidate.path)).toEqual([versioned, store]);
    }
  });

  it("classifies npm JavaScript launch mode", () => {
    const npmEntry = "/opt/npm/lib/node_modules/@openai/codex/bin/codex.js";
    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { npm_config_prefix: "/opt/npm" },
        packagedCandidates: [],
        ...fixture([npmEntry]),
      }),
    ).toEqual({
      status: "found",
      candidate: { path: npmEntry, source: "npm-prefix", launchMode: "node" },
    });
  });

  it("fails closed for Windows command-shell shims", () => {
    const command = "C:\\Tools\\codex.cmd";
    expect(
      discoverCodexCli({
        platform: "win32",
        environment: { CODEX_SWITCHER_CODEX_BIN: command },
        packagedCandidates: [],
        ...fixture([command]),
      }),
    ).toEqual({ status: "invalid-override", path: command });

    expect(
      discoverCodexCli({
        platform: "win32",
        environment: { PATH: "C:\\Tools" },
        packagedCandidates: [],
        ...fixture([command]),
      }).status,
    ).toBe("not-found");
  });

  it("resolves the JavaScript entry behind a Windows npm command shim", () => {
    const npmEntry =
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js";

    expect(
      discoverCodexCli({
        platform: "win32",
        environment: { PATH: "C:\\Users\\alice\\AppData\\Roaming\\npm" },
        packagedCandidates: [],
        ...fixture([npmEntry]),
      }),
    ).toEqual({
      status: "found",
      candidate: { path: npmEntry, source: "path", launchMode: "node" },
    });
  });

  it("reports ambiguity within the first matching tier", () => {
    const probe = fixture(["/opt/one/codex", "/opt/two/codex"]);
    const result = discoverCodexCli({
      platform: "darwin",
      environment: { PATH: "/opt/one:/opt/two" },
      packagedCandidates: [],
      ...probe,
    });
    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") {
      expect(result.candidates.map((candidate) => candidate.path)).toEqual([
        "/opt/one/codex",
        "/opt/two/codex",
      ]);
    }
  });

  it("deduplicates symlinks and excludes recursion paths and directories", () => {
    const probe = fixture(["/usr/local/bin/codex", "/opt/bin/codex", "/app/tools/codex"], {
      "/usr/local/bin/codex": "/opt/official/codex",
      "/opt/bin/codex": "/opt/official/codex",
    });
    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { PATH: "/usr/local/bin:/opt/bin:/app/tools" },
        packagedCandidates: [],
        excludedDirectories: ["/app/tools"],
        ...probe,
      }),
    ).toEqual({
      status: "found",
      candidate: { path: "/opt/official/codex", source: "path", launchMode: "direct" },
    });

    expect(
      discoverCodexCli({
        platform: "darwin",
        environment: { PATH: "/usr/local/bin" },
        packagedCandidates: [],
        excludedPaths: ["/opt/official/codex"],
        ...probe,
      }).status,
    ).toBe("not-found");
  });

  it("ignores relative PATH entries and reports bounded search evidence", () => {
    const result = discoverCodexCli({
      platform: "darwin",
      environment: { PATH: "relative:/missing" },
      packagedCandidates: [],
      ...fixture(["relative/codex"]),
    });
    expect(result).toEqual({ status: "not-found", searchedPaths: ["/missing/codex"] });
  });

  it("rejects platforms outside the release policy", () => {
    expect(() => discoverCodexCli({ platform: "linux", environment: {} })).toThrow(
      "Unsupported Codex platform: linux",
    );
  });
});
