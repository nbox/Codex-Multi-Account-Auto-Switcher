import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { OneRunAccountPinRegistry } from "./account-pin-launcher.js";
import type { CodexCliCandidate } from "./discovery.js";
import {
  CodexSessionLauncher,
  createCodexLaunchPlan,
  type CodexSessionLauncherRuntime,
  type SpawnedCodexProcess,
} from "./session-launcher.js";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const LAUNCH_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_TOKEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function candidate(
  path: string,
  launchMode: CodexCliCandidate["launchMode"] = "direct",
): CodexCliCandidate {
  return { path, launchMode, source: "override" };
}

class FakeChild extends EventEmitter implements SpawnedCodexProcess {
  public constructor(public readonly pid = 42) {
    super();
  }
}

function fakeRuntime(
  options: {
    readonly child?: FakeChild;
    readonly spawnError?: Error;
    readonly terminate?: (child: FakeChild, force: boolean) => Promise<void>;
  } = {},
): {
  readonly runtime: CodexSessionLauncherRuntime;
  readonly child: FakeChild;
  readonly spawnCalls: Array<{
    executable: string;
    argumentsList: readonly string[];
    options: Parameters<CodexSessionLauncherRuntime["spawn"]>[2];
  }>;
} {
  const child = options.child ?? new FakeChild();
  const spawnCalls: Array<{
    executable: string;
    argumentsList: readonly string[];
    options: Parameters<CodexSessionLauncherRuntime["spawn"]>[2];
  }> = [];
  return {
    child,
    spawnCalls,
    runtime: {
      platform: "darwin",
      baseEnvironment: { PATH: "/usr/bin", REMOVE_ME: "old" },
      nodeExecutable: "/usr/bin/node",
      spawn: (executable, argumentsList, spawnOptions) => {
        spawnCalls.push({ executable, argumentsList, options: spawnOptions });
        if (options.spawnError !== undefined) throw options.spawnError;
        return child;
      },
      terminateTree: (process, force) =>
        options.terminate?.(process as FakeChild, force) ?? Promise.resolve(),
      schedule: (delayMs, callback) => setTimeout(callback, delayMs),
      cancel: (timer) => clearTimeout(timer),
    },
  };
}

function claimedLease() {
  const ids = [LAUNCH_ID, RUN_TOKEN];
  const registry = new OneRunAccountPinRegistry({ randomId: () => ids.shift() ?? RUN_TOKEN });
  const lease = registry.claim(registry.issue(ACCOUNT_ID).deepLink);
  return { registry, lease };
}

describe("createCodexLaunchPlan", () => {
  it("preserves direct and Node argument boundaries and injects the one-run override first", () => {
    expect(
      createCodexLaunchPlan({
        candidate: candidate("/Applications/Codex.app/Contents/Resources/codex"),
        arguments: ["exec", "a value", "$HOME", ""],
        oneRunToken: RUN_TOKEN,
      }),
    ).toEqual({
      executable: "/Applications/Codex.app/Contents/Resources/codex",
      arguments: [
        "-c",
        `model_providers.codex-switcher.http_headers.x-codex-switcher-one-run="${RUN_TOKEN}"`,
        "exec",
        "a value",
        "$HOME",
        "",
      ],
      environment: {},
      shell: false,
    });

    expect(
      createCodexLaunchPlan({
        candidate: candidate("C:\\Tools\\codex.js", "node"),
        nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
        arguments: ["--version"],
      }),
    ).toEqual({
      executable: "C:\\Program Files\\nodejs\\node.exe",
      arguments: ["C:\\Tools\\codex.js", "--version"],
      environment: { ELECTRON_RUN_AS_NODE: "1" },
      shell: false,
    });
  });

  it("rejects shell wrappers, relative executables, NUL bytes and excessive arguments", () => {
    expect(() =>
      createCodexLaunchPlan({ candidate: candidate("C:\\Tools\\codex.cmd", "command-shell") }),
    ).toThrow(/argument boundaries/u);
    expect(() => createCodexLaunchPlan({ candidate: candidate("bin/codex") })).toThrow(/absolute/u);
    expect(() =>
      createCodexLaunchPlan({ candidate: candidate("/usr/bin/codex"), arguments: ["bad\0arg"] }),
    ).toThrow(/safe/u);
    expect(() =>
      createCodexLaunchPlan({
        candidate: candidate("/usr/bin/codex"),
        arguments: Array.from({ length: 4_097 }, () => "x"),
      }),
    ).toThrow(/at most 4096/u);
  });
});

describe("CodexSessionLauncher", () => {
  it("scopes temporary values and a claimed pin to exactly one child run", async () => {
    const state = fakeRuntime();
    const pin = claimedLease();
    const launcher = new CodexSessionLauncher({ runtime: state.runtime });
    const handle = launcher.launch({
      candidate: candidate("/usr/bin/codex"),
      arguments: ["exec", "two words", "$(not-expanded)"],
      cwd: "/tmp/project with spaces",
      temporaryEnvironment: { RUN_ONLY: "present", REMOVE_ME: undefined },
      oneRunPinLease: pin.lease,
      stdio: "pipe",
    });

    expect(state.spawnCalls).toHaveLength(1);
    expect(state.spawnCalls[0]).toMatchObject({
      executable: "/usr/bin/codex",
      argumentsList: [
        "-c",
        `model_providers.codex-switcher.http_headers.x-codex-switcher-one-run="${RUN_TOKEN}"`,
        "exec",
        "two words",
        "$(not-expanded)",
      ],
      options: {
        cwd: "/tmp/project with spaces",
        shell: false,
        detached: true,
        stdio: "pipe",
      },
    });
    expect(state.spawnCalls[0]?.options.env).toMatchObject({
      PATH: "/usr/bin",
      RUN_ONLY: "present",
    });
    expect(state.spawnCalls[0]?.options.env).not.toHaveProperty("REMOVE_ME");
    expect(state.runtime.baseEnvironment).toEqual({ PATH: "/usr/bin", REMOVE_ME: "old" });
    expect(pin.registry.resolve(RUN_TOKEN)).toBe(ACCOUNT_ID);

    state.child.emit("close", 7, null);
    await expect(handle.completed).resolves.toEqual({ code: 7, signal: null });
    expect(pin.registry.resolve(RUN_TOKEN)).toBeNull();
  });

  it("forces the packaged Electron runtime into Node mode for JavaScript CLI entries", () => {
    const state = fakeRuntime();
    const launcher = new CodexSessionLauncher({ runtime: state.runtime });
    launcher.launch({ candidate: candidate("/opt/codex/bin/codex.js", "node") });

    expect(state.spawnCalls[0]?.options.env).toMatchObject({
      PATH: "/usr/bin",
      ELECTRON_RUN_AS_NODE: "1",
    });
    state.child.emit("close", 0, null);
  });

  it("terminates the owned tree on cancellation and releases the run pin", async () => {
    const termination = vi.fn((child: FakeChild, force: boolean) => {
      if (!force) queueMicrotask(() => child.emit("close", null, "SIGTERM"));
      return Promise.resolve();
    });
    const state = fakeRuntime({ terminate: termination });
    const pin = claimedLease();
    const controller = new AbortController();
    const handle = new CodexSessionLauncher({ runtime: state.runtime }).launch({
      candidate: candidate("/usr/bin/codex"),
      signal: controller.signal,
      oneRunPinLease: pin.lease,
    });

    controller.abort();
    await expect(handle.completed).resolves.toEqual({ code: null, signal: "SIGTERM" });
    expect(termination).toHaveBeenCalledWith(state.child, false);
    expect(pin.registry.resolve(RUN_TOKEN)).toBeNull();
  });

  it("escalates to force-stop after the bounded grace period", async () => {
    vi.useFakeTimers();
    try {
      const termination = vi.fn((child: FakeChild, force: boolean) => {
        if (force) queueMicrotask(() => child.emit("close", null, "SIGKILL"));
        return Promise.resolve();
      });
      const state = fakeRuntime({ terminate: termination });
      const handle = new CodexSessionLauncher({
        runtime: state.runtime,
        terminationGraceMs: 100,
      }).launch({ candidate: candidate("/usr/bin/codex") });

      const stopping = handle.terminate();
      await vi.advanceTimersByTimeAsync(100);
      await stopping;
      await expect(handle.completed).resolves.toEqual({ code: null, signal: "SIGKILL" });
      expect(termination.mock.calls.map((call) => call[1])).toEqual([false, true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a claimed pin when launch validation or spawning fails", () => {
    const invalidPin = claimedLease();
    const state = fakeRuntime();
    const launcher = new CodexSessionLauncher({ runtime: state.runtime });
    expect(() =>
      launcher.launch({
        candidate: candidate("relative/codex"),
        oneRunPinLease: invalidPin.lease,
      }),
    ).toThrow(/absolute/u);
    expect(invalidPin.registry.resolve(RUN_TOKEN)).toBeNull();

    const spawnPin = claimedLease();
    const failingState = fakeRuntime({ spawnError: new Error("spawn unavailable") });
    expect(() =>
      new CodexSessionLauncher({ runtime: failingState.runtime }).launch({
        candidate: candidate("/usr/bin/codex"),
        oneRunPinLease: spawnPin.lease,
      }),
    ).toThrow(/Unable to start/u);
    expect(spawnPin.registry.resolve(RUN_TOKEN)).toBeNull();
  });

  it("does not spawn an already-cancelled run", () => {
    const state = fakeRuntime();
    const pin = claimedLease();
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      new CodexSessionLauncher({ runtime: state.runtime }).launch({
        candidate: candidate("/usr/bin/codex"),
        signal: controller.signal,
        oneRunPinLease: pin.lease,
      }),
    ).toThrow(/already cancelled/u);
    expect(state.spawnCalls).toHaveLength(0);
    expect(pin.registry.resolve(RUN_TOKEN)).toBeNull();
  });

  it("preserves the real child exit code without invoking a shell", async () => {
    const launcher = new CodexSessionLauncher();
    const handle = launcher.launch({
      candidate: candidate(process.execPath),
      arguments: ["-e", "process.exit(Number(process.argv[1]))", "7"],
      stdio: "ignore",
    });
    await expect(handle.completed).resolves.toEqual({ code: 7, signal: null });
  });
});
