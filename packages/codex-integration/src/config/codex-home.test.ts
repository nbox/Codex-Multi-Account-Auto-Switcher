import { describe, expect, it } from "vitest";

import { resolveCodexHome } from "./codex-home.js";

describe("resolveCodexHome", () => {
  it("uses the macOS home default and returns canonical paths", () => {
    expect(
      resolveCodexHome({
        platform: "darwin",
        environment: {},
        homeDirectory: "/Users/alice",
      }),
    ).toEqual({
      source: "default",
      codexHome: "/Users/alice/.codex",
      configPath: "/Users/alice/.codex/config.toml",
      authPath: "/Users/alice/.codex/auth.json",
      sessionsDirectory: "/Users/alice/.codex/sessions",
      stateDirectory: "/Users/alice/.codex",
    });
  });

  it("uses Windows path semantics for the default", () => {
    expect(
      resolveCodexHome({
        platform: "win32",
        environment: {},
        homeDirectory: "C:\\Users\\alice",
      }),
    ).toEqual({
      source: "default",
      codexHome: "C:\\Users\\alice\\.codex",
      configPath: "C:\\Users\\alice\\.codex\\config.toml",
      authPath: "C:\\Users\\alice\\.codex\\auth.json",
      sessionsDirectory: "C:\\Users\\alice\\.codex\\sessions",
      stateDirectory: "C:\\Users\\alice\\.codex",
    });
  });

  it("gives an explicit CODEX_HOME precedence and normalizes it", () => {
    expect(
      resolveCodexHome({
        platform: "darwin",
        environment: { CODEX_HOME: "  /Volumes/Work/codex/../codex-home  " },
        homeDirectory: "/Users/ignored",
      }),
    ).toMatchObject({ source: "environment", codexHome: "/Volumes/Work/codex-home" });

    expect(
      resolveCodexHome({
        platform: "win32",
        environment: { CODEX_HOME: " D:\\Codex\\profile\\..\\home " },
        homeDirectory: "C:\\Users\\ignored",
      }),
    ).toMatchObject({ source: "environment", codexHome: "D:\\Codex\\home" });
  });

  it("treats a blank override as absent", () => {
    expect(
      resolveCodexHome({
        platform: "darwin",
        environment: { CODEX_HOME: "   " },
        homeDirectory: "/Users/alice",
      }),
    ).toMatchObject({ source: "default", codexHome: "/Users/alice/.codex" });
  });

  it.each([
    { platform: "darwin" as const, value: "relative/codex" },
    { platform: "win32" as const, value: "relative\\codex" },
    { platform: "darwin" as const, value: "/" },
    { platform: "win32" as const, value: "C:\\" },
    { platform: "darwin" as const, value: "/Users/alice\0unsafe" },
  ])("rejects unsafe CODEX_HOME $value", ({ platform, value }) => {
    expect(() =>
      resolveCodexHome({
        platform,
        environment: { CODEX_HOME: value },
        homeDirectory: platform === "win32" ? "C:\\Users\\alice" : "/Users/alice",
      }),
    ).toThrow();
  });

  it("rejects unsupported desktop platforms", () => {
    expect(() =>
      resolveCodexHome({
        platform: "linux",
        environment: {},
        homeDirectory: "/home/alice",
      }),
    ).toThrow("Unsupported Codex platform: linux");
  });
});
