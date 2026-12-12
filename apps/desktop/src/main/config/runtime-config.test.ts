import { describe, expect, it } from "vitest";

import {
  isDevelopmentRuntimeMarker,
  loadRuntimeConfig,
  resolveRuntimeMode,
} from "./runtime-config.js";

describe("loadRuntimeConfig", () => {
  it("accepts only the versioned development runtime marker", () => {
    expect(isDevelopmentRuntimeMarker({ schemaVersion: 1, runtimeMode: "development" })).toBe(true);
    expect(isDevelopmentRuntimeMarker({ schemaVersion: 2, runtimeMode: "development" })).toBe(
      false,
    );
    expect(isDevelopmentRuntimeMarker({ schemaVersion: 1, runtimeMode: "production" })).toBe(false);
    expect(isDevelopmentRuntimeMarker(null)).toBe(false);
  });

  it("uses a packaged marker only for the branded macOS development launcher", () => {
    expect(
      resolveRuntimeMode({
        developmentMarkerPresent: true,
        isPackaged: true,
        platform: "darwin",
      }),
    ).toBe("development");
    expect(
      resolveRuntimeMode({
        developmentMarkerPresent: false,
        isPackaged: true,
        platform: "darwin",
      }),
    ).toBe("production");
    expect(
      resolveRuntimeMode({
        developmentMarkerPresent: true,
        isPackaged: false,
        platform: "darwin",
      }),
    ).toBe("development");
    expect(
      resolveRuntimeMode({
        developmentMarkerPresent: true,
        isPackaged: true,
        platform: "win32",
      }),
    ).toBe("production");
  });

  it("uses immutable secure production defaults and ignores development environment values", () => {
    const config = loadRuntimeConfig({
      mode: "production",
      environment: {
        CODEX_SWITCHER_DATA_DIRECTORY: "/tmp/must-be-ignored",
        CODEX_SWITCHER_DEV_TRACE: "1",
        CODEX_SWITCHER_EXPERIMENTAL_NATIVE_PROVIDER: "1",
        CODEX_SWITCHER_ROUTER_PORT: "7777",
        DESKTOP_RENDERER_URL: "http://127.0.0.1:5173",
      },
    });

    expect(config).toEqual({
      closeToTray: true,
      developmentTraceEnabled: false,
      devToolsEnabled: false,
      mode: "production",
      nativeProviderDiagnostic: true,
      renderer: { kind: "file" },
      router: { host: "127.0.0.1", port: 1456 },
    });
  });

  it("accepts explicit loopback-only development settings", () => {
    const config = loadRuntimeConfig({
      mode: "development",
      environment: {
        CODEX_SWITCHER_DATA_DIRECTORY: "/tmp/codex-switcher-test",
        CODEX_SWITCHER_ROUTER_PORT: "4242",
        DESKTOP_RENDERER_URL: "http://localhost:5173",
      },
    });

    expect(config.mode).toBe("development");
    expect(config.nativeProviderDiagnostic).toBe(true);
    expect(config.dataDirectoryOverride).toBe("/tmp/codex-switcher-test");
    expect(config.developmentTraceEnabled).toBe(true);
    expect(config.renderer).toEqual({ kind: "url", url: "http://localhost:5173/" });
    expect(config.router).toEqual({ host: "127.0.0.1", port: 4242 });
  });

  it("keeps the normal dev and production provider equal", () => {
    for (const mode of ["development", "production"] as const) {
      expect(loadRuntimeConfig({ mode, environment: {} }).nativeProviderDiagnostic).toBe(true);
      expect(
        loadRuntimeConfig({
          mode,
          environment: { CODEX_SWITCHER_EXPERIMENTAL_NATIVE_PROVIDER: "1" },
        }).nativeProviderDiagnostic,
      ).toBe(true);
    }
  });

  it("allows the development trace to be disabled explicitly", () => {
    for (const value of ["0", "false"]) {
      expect(
        loadRuntimeConfig({
          mode: "development",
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
          mode: "development",
          environment: { DESKTOP_RENDERER_URL: rendererUrl },
        }),
      ).toThrow("loopback HTTP URL");
    }
    expect(() =>
      loadRuntimeConfig({
        mode: "development",
        environment: { CODEX_SWITCHER_ROUTER_PORT: "65536" },
      }),
    ).toThrow("between 0 and 65535");
    expect(() =>
      loadRuntimeConfig({
        mode: "development",
        environment: { CODEX_SWITCHER_DATA_DIRECTORY: "relative/path" },
      }),
    ).toThrow("absolute path");
  });
});
