import { describe, expect, it, vi } from "vitest";

import {
  OneRunAccountPinRegistry,
  type CodexSessionExit,
  type CodexSessionHandle,
  type LaunchCodexSessionInput,
} from "@codex-switcher/codex-integration";
import { accountId } from "@codex-switcher/core";

import {
  DesktopOneRunCodexLauncher,
  type CodexSessionLaunchPort,
} from "./one-run-codex-launcher.js";

const ACCOUNT_ID = accountId("11111111-1111-4111-8111-111111111111");
const LAUNCH_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_TOKEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function registry(): OneRunAccountPinRegistry {
  const ids = [LAUNCH_ID, RUN_TOKEN];
  return new OneRunAccountPinRegistry({ randomId: () => ids.shift() ?? RUN_TOKEN });
}

function handle(): CodexSessionHandle {
  return {
    pid: 42,
    completed: Promise.resolve<CodexSessionExit>({ code: 0, signal: null }),
    terminate: () => Promise.resolve(),
  };
}

describe("DesktopOneRunCodexLauncher", () => {
  it("issues a stable-account link and launches the deterministic CLI with its claimed lease", () => {
    const pins = registry();
    let captured: LaunchCodexSessionInput | undefined;
    const launch = vi.fn((input: LaunchCodexSessionInput) => {
      captured = input;
      return handle();
    });
    const service = new DesktopOneRunCodexLauncher({
      registry: pins,
      discoverCli: () => ({
        status: "found",
        candidate: { path: "/usr/bin/codex", source: "path", launchMode: "direct" },
      }),
      sessionLauncher: { launch },
    });

    const grant = service.issue(ACCOUNT_ID);
    const session = service.launch({
      deepLink: grant.deepLink,
      arguments: ["exec", "two words"],
      cwd: "/tmp/project",
    });
    expect(session.pid).toBe(42);
    expect(captured?.candidate).toEqual({
      path: "/usr/bin/codex",
      source: "path",
      launchMode: "direct",
    });
    expect(captured?.arguments).toEqual(["exec", "two words"]);
    expect(captured?.cwd).toBe("/tmp/project");
    expect(captured?.oneRunPinLease?.accountId).toBe(ACCOUNT_ID);
    expect(captured?.oneRunPinLease?.runToken).toBe(RUN_TOKEN);
    expect(service.resolve(RUN_TOKEN)).toBe(ACCOUNT_ID);

    captured?.oneRunPinLease?.release();
    expect(service.resolve(RUN_TOKEN)).toBeNull();
  });

  it("fails closed on ambiguous discovery without consuming the link", () => {
    const pins = registry();
    const launch = vi.fn<CodexSessionLaunchPort["launch"]>();
    const service = new DesktopOneRunCodexLauncher({
      registry: pins,
      discoverCli: () => ({
        status: "ambiguous",
        candidates: [
          { path: "/a/codex", source: "path", launchMode: "direct" },
          { path: "/b/codex", source: "path", launchMode: "direct" },
        ],
      }),
      sessionLauncher: { launch },
    });
    const grant = service.issue(ACCOUNT_ID);

    expect(() => service.launch({ deepLink: grant.deepLink })).toThrow(/More than one/u);
    expect(launch).not.toHaveBeenCalled();
    expect(pins.claim(grant.deepLink).accountId).toBe(ACCOUNT_ID);
  });

  it("releases the claimed pin when the child launcher rejects the run", () => {
    const pins = registry();
    const service = new DesktopOneRunCodexLauncher({
      registry: pins,
      discoverCli: () => ({
        status: "found",
        candidate: { path: "/usr/bin/codex", source: "path", launchMode: "direct" },
      }),
      sessionLauncher: {
        launch: () => {
          throw new Error("launch failed");
        },
      },
    });
    const grant = service.issue(ACCOUNT_ID);

    expect(() => service.launch({ deepLink: grant.deepLink })).toThrow("launch failed");
    expect(service.resolve(RUN_TOKEN)).toBeNull();
  });
});
