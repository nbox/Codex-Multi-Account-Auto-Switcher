import { describe, expect, it } from "vitest";

import { isPackagedDevelopmentRuntime, loadRuntimeConfig } from "./runtime-config.js";

describe("loadRuntimeConfig", () => {
  it("recognizes only the generated branded macOS development bundle", () => {
    expect(
      isPackagedDevelopmentRuntime({
        executablePath:
          "/workspace/temp/development-package/mac-arm64/Codex Switcher.app/Contents/MacOS/Codex Switcher",
        isPackaged: true,
        platform: "darwin",
      }),
    ).toBe(true);
    for (const input of [
      {
        executablePath: "/Applications/Codex Switcher.app/Contents/MacOS/Codex Switcher",
        isPackaged: true,
        platform: "darwin" as const,
      },
      {
        executablePath:
          "/workspace/temp/development-package/mac-arm64/Codex Switcher.app/Contents/MacOS/Codex Switcher",
        isPackaged: false,
        platform: "darwin" as const,
      },
      {
        executablePath:
          "/workspace/temp/development-package/mac-arm64/Codex Switcher.app/Contents/MacOS/Codex Switcher",
        isPackaged: true,
        platform: "linux" as const,
      },
    ]) {
      expect(isPackagedDevelopmentRuntime(input)).toBe(false);
    }
  });

  it("uses immutable secure production defaults and ignores development environment values", () => {
    const config = loadRuntimeConfig({
      isPackaged: true,
      environment: {
        CODEX_SWITCHER_DATA_DIRECTORY: "/tmp/must-be-ignored",
        CODEX_SWITCHER_DEV_TRACE: "1",
        CODEX_SWITCHER_ROUTER_PORT: "7777",
        DESKTOP_RENDERER_URL: "http://127.0.0.1:5173",
      },
    });

    expect(config).toEqual({
      closeToTray: true,
      developmentTraceEnabled: false,
      devToolsEnabled: false,
      mode: "production",
      renderer: { kind: "file" },
      router: { host: "127.0.0.1", port: 1456 },
    });
  });

  it("accepts explicit loopback-only development settings", () => {
    const config = loadRuntimeConfig({
      isPackaged: false,
      environment: {
        CODEX_SWITCHER_DATA_DIRECTORY: "/tmp/codex-switcher-test",
        CODEX_SWITCHER_ROUTER_PORT: "4242",
        DESKTOP_RENDERER_URL: "http://localhost:5173",
      },
    });

    expect(config.mode).toBe("development");
    expect(config.dataDirectoryOverride).toBe("/tmp/codex-switcher-test");
    expect(config.developmentTraceEnabled).toBe(true);
    expect(config.renderer).toEqual({ kind: "url", url: "http://localhost:5173/" });
    expect(config.router).toEqual({ host: "127.0.0.1", port: 4242 });
  });

  it("allows the development trace to be disabled explicitly", () => {
    for (const value of ["0", "false"]) {
      expect(
        loadRuntimeConfig({
          isPackaged: false,
          environment: { CODEX_SWITCHER_DEV_TRACE: value },
        }).developmentTraceEnabled,
      ).toBe(false);
    }
  });

  it("rejects remote, credentialed, HTTPS, and invalid development inputs", () => {
    for (const rendererUrl of [
      "https://localhost:5173",
      "http://example.com:5173",
      "http://user:pass@127.0.0.1:5173",
    ]) {
      expect(() =>
        loadRuntimeConfig({
          isPackaged: false,
          environment: { DESKTOP_RENDERER_URL: rendererUrl },
        }),
      ).toThrow("loopback HTTP URL");
    }
    expect(() =>
      loadRuntimeConfig({
        isPackaged: false,
        environment: { CODEX_SWITCHER_ROUTER_PORT: "65536" },
      }),
    ).toThrow("between 0 and 65535");
    expect(() =>
      loadRuntimeConfig({
        isPackaged: false,
        environment: { CODEX_SWITCHER_DATA_DIRECTORY: "relative/path" },
      }),
    ).toThrow("absolute path");
  });
});
