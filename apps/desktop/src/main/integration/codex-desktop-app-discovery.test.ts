import { describe, expect, it } from "vitest";

import { discoverMacCodexDesktopApp } from "./codex-desktop-app-discovery.js";

const APP = "/Applications/ChatGPT.app";
const PLIST = `${APP}/Contents/Info.plist`;
const EXECUTABLE = `${APP}/Contents/MacOS/ChatGPT`;
const WRAPPER = `${APP}/Contents/Resources/codex-cli/bin/codex`;
const NESTED_CLI = `${APP}/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`;
const LEGACY_CLI = `${APP}/Contents/Resources/codex`;

function discover(
  existing: readonly string[],
  values: Readonly<Record<string, string>> = {
    CFBundleIdentifier: "com.openai.codex",
    CFBundleExecutable: "ChatGPT",
  },
) {
  const files = new Set(existing);
  return discoverMacCodexDesktopApp({
    applicationPaths: [APP],
    isFile: (candidate) => files.has(candidate),
    realpath: (candidate) => candidate,
    readPlistValue: (_plist, key) => values[key] ?? null,
  });
}

describe("macOS desktop application discovery", () => {
  it("recognizes the merged ChatGPT bundle independently of its CLI wrapper", () => {
    expect(discover([PLIST, EXECUTABLE, WRAPPER, NESTED_CLI])).toEqual({
      status: "found",
      target: {
        applicationPath: APP,
        executablePath: EXECUTABLE,
        auxiliaryExecutablePath: NESTED_CLI,
      },
    });
  });

  it("retains the legacy layout and can find the app even without a CLI", () => {
    expect(discover([PLIST, EXECUTABLE, LEGACY_CLI])).toMatchObject({
      status: "found",
      target: { auxiliaryExecutablePath: LEGACY_CLI },
    });
    expect(discover([PLIST, EXECUTABLE])).toMatchObject({
      status: "found",
      target: { auxiliaryExecutablePath: null },
    });
  });

  it("rejects a lookalike bundle with a different identifier or executable", () => {
    expect(
      discover([PLIST, EXECUTABLE], {
        CFBundleIdentifier: "com.example.fake",
        CFBundleExecutable: "ChatGPT",
      }),
    ).toEqual({ status: "not-found" });
    expect(
      discover([PLIST, EXECUTABLE], {
        CFBundleIdentifier: "com.openai.codex",
        CFBundleExecutable: "OtherApp",
      }),
    ).toEqual({ status: "not-found" });
  });

  it("does not follow a bundle executable outside the validated application", () => {
    expect(
      discoverMacCodexDesktopApp({
        applicationPaths: [APP],
        isFile: (candidate) => candidate === PLIST || candidate === EXECUTABLE,
        realpath: (candidate) => (candidate === EXECUTABLE ? "/tmp/ChatGPT" : candidate),
        readPlistValue: (_plist, key) =>
          key === "CFBundleIdentifier"
            ? "com.openai.codex"
            : key === "CFBundleExecutable"
              ? "ChatGPT"
              : null,
      }),
    ).toEqual({ status: "not-found" });
  });

  it("does not choose randomly between two supported installations", () => {
    const second = "/Users/alice/Applications/Codex.app";
    const files = new Set([
      PLIST,
      EXECUTABLE,
      `${second}/Contents/Info.plist`,
      `${second}/Contents/MacOS/Codex`,
    ]);
    expect(
      discoverMacCodexDesktopApp({
        applicationPaths: [APP, second],
        isFile: (candidate) => files.has(candidate),
        realpath: (candidate) => candidate,
        readPlistValue: (plist, key) =>
          key === "CFBundleIdentifier"
            ? "com.openai.codex"
            : key === "CFBundleExecutable"
              ? plist === PLIST
                ? "ChatGPT"
                : "Codex"
              : null,
      }),
    ).toEqual({ status: "ambiguous" });
  });

  it("deduplicates aliases to the same installation", () => {
    expect(
      discoverMacCodexDesktopApp({
        applicationPaths: [APP, "/Users/alice/Applications/ChatGPT.app"],
        isFile: (candidate) => candidate === PLIST || candidate === EXECUTABLE,
        realpath: (candidate) =>
          candidate === "/Users/alice/Applications/ChatGPT.app" ? APP : candidate,
        readPlistValue: (_plist, key) =>
          key === "CFBundleIdentifier"
            ? "com.openai.codex"
            : key === "CFBundleExecutable"
              ? "ChatGPT"
              : null,
      }),
    ).toMatchObject({ status: "found" });
  });
});
