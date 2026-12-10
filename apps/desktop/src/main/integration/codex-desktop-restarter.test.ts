import { describe, expect, it, vi } from "vitest";

import {
  CodexDesktopRestarter,
  isProcessDescendantOf,
  NodeCodexDesktopProcessRuntime,
  resolveWindowsCodexDesktopTarget,
  type CodexDesktopProcessRuntime,
} from "./codex-desktop-restarter.js";

const MAC_CLI = "/Applications/ChatGPT.app/Contents/Resources/codex";
const MAC_EXECUTABLE = "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT";
const NESTED_MAC_CLI =
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
const MAC_TARGET = {
  applicationPath: "/Applications/ChatGPT.app",
  executablePath: MAC_EXECUTABLE,
  auxiliaryExecutablePath: MAC_CLI,
};
const discoverMacDesktop = () => ({ status: "found" as const, target: MAC_TARGET });
const WINDOWS_CLI = "C:\\Program Files\\Codex\\resources\\codex.exe";
const WINDOWS_EXECUTABLE = "C:\\Program Files\\Codex\\Codex.exe";
const DISCOVERY = {
  status: "found" as const,
  candidate: {
    path: MAC_CLI,
    source: "desktop-bundle" as const,
    launchMode: "direct" as const,
  },
};

function setup(processStates: readonly (readonly number[])[]) {
  let index = 0;
  const listProcessIds = vi.fn().mockImplementation(() => {
    const state = processStates[Math.min(index, processStates.length - 1)] ?? [];
    index += 1;
    return Promise.resolve(state);
  });
  const requestGracefulQuit = vi.fn().mockResolvedValue(true);
  const isCurrentProcessDescendantOf = vi.fn().mockResolvedValue(false);
  const launch = vi.fn().mockResolvedValue(undefined);
  const runtime: CodexDesktopProcessRuntime = {
    listProcessIds,
    isCurrentProcessDescendantOf,
    requestGracefulQuit,
    launch,
  };
  const delay = vi.fn().mockResolvedValue(undefined);
  const onDiagnosticError = vi.fn();
  const restarter = new CodexDesktopRestarter({
    discover: () => DISCOVERY,
    discoverDesktop: discoverMacDesktop,
    platform: "darwin",
    runtime,
    isFile: (candidate) => candidate === MAC_EXECUTABLE,
    delay,
    pollIntervalMs: 10,
    quitTimeoutMs: 20,
    launchTimeoutMs: 20,
    settleDelayMs: 5,
    onDiagnosticError,
  });
  return {
    restarter,
    listProcessIds,
    isCurrentProcessDescendantOf,
    requestGracefulQuit,
    launch,
    delay,
    onDiagnosticError,
  };
}

describe("Codex desktop restart", () => {
  it.each([
    [[41], "running"],
    [[], "not-running"],
  ] as const)(
    "observes process state without launching or quitting (%s)",
    async (processes, expected) => {
      const state = setup([processes]);
      await expect(state.restarter.inspect()).resolves.toBe(expected);
      expect(state.launch).not.toHaveBeenCalled();
      expect(state.requestGracefulQuit).not.toHaveBeenCalled();
    },
  );

  it("matches the merged macOS main process and nested CLI by executable path", async () => {
    const runtime = new NodeCodexDesktopProcessRuntime("darwin", () =>
      Promise.resolve(`41 ${MAC_EXECUTABLE}\n81 ${NESTED_MAC_CLI}\n82 /usr/local/bin/codex\n`),
    );

    await expect(runtime.listProcessIds(MAC_EXECUTABLE)).resolves.toEqual([41]);
    await expect(runtime.listAuxiliaryProcessIds(NESTED_MAC_CLI)).resolves.toEqual([81]);
  });

  it("targets the Windows main process while tracking Electron helpers separately", async () => {
    const commands: Array<{
      readonly args: readonly string[];
      readonly environment?: NodeJS.ProcessEnv;
    }> = [];
    const runtime = new NodeCodexDesktopProcessRuntime(
      "win32",
      (_executable, args, environment) => {
        commands.push(environment === undefined ? { args } : { args, environment });
        return Promise.resolve("41\r\n42\r\n");
      },
    );

    await expect(runtime.listProcessIds(WINDOWS_EXECUTABLE)).resolves.toEqual([41, 42]);
    await expect(runtime.listAuxiliaryProcessIds(WINDOWS_EXECUTABLE)).resolves.toEqual([41, 42]);
    expect(commands[0]?.args[3]).toContain("--type=");
    expect(commands[1]?.args[3]).not.toContain("--type=");
    await expect(runtime.requestGracefulQuit([41])).resolves.toBe(true);
    expect(commands[2]?.environment?.["CODEX_SWITCHER_TARGET_PIDS"]).toBe("41");
  });

  it("derives only a validated Windows desktop application target", () => {
    const versionedCli =
      "C:\\Users\\User\\AppData\\Local\\Programs\\ChatGPT\\app-1.2.3\\resources\\codex.exe";
    const versionedExecutable =
      "C:\\Users\\User\\AppData\\Local\\Programs\\ChatGPT\\app-1.2.3\\ChatGPT.exe";
    expect(
      resolveWindowsCodexDesktopTarget(
        {
          status: "found",
          candidate: { path: versionedCli, source: "desktop-bundle", launchMode: "direct" },
        },
        "win32",
        { isFile: (candidate) => candidate === versionedExecutable },
      ),
    ).toEqual({
      target: {
        applicationPath: "C:\\Users\\User\\AppData\\Local\\Programs\\ChatGPT\\app-1.2.3",
        executablePath: versionedExecutable,
      },
    });
    const storeCli =
      "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3.0_x64__abc\\app\\resources\\codex.exe";
    const storeExecutable =
      "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3.0_x64__abc\\Codex.exe";
    expect(
      resolveWindowsCodexDesktopTarget(
        {
          status: "found",
          candidate: { path: storeCli, source: "desktop-bundle", launchMode: "direct" },
        },
        "win32",
        { isFile: (candidate) => candidate === storeExecutable },
      ),
    ).toEqual({
      target: {
        applicationPath: "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3.0_x64__abc",
        executablePath: storeExecutable,
      },
    });
    expect(
      resolveWindowsCodexDesktopTarget(
        {
          status: "found",
          candidate: { path: "C:\\Tools\\codex.exe", source: "path", launchMode: "direct" },
        },
        "win32",
        { isFile: () => true },
      ),
    ).toEqual({ error: "not-found" });
    expect(
      resolveWindowsCodexDesktopTarget(
        {
          status: "found",
          candidate: {
            path: "C:\\Users\\User\\AppData\\Local\\Programs\\ChatGPT\\resources\\codex.exe",
            source: "desktop-bundle",
            launchMode: "direct",
          },
        },
        "win32",
        {
          isFile: (candidate) =>
            candidate === "C:\\Users\\User\\AppData\\Local\\Programs\\ChatGPT\\ChatGPT.exe",
        },
      ),
    ).toEqual({
      target: {
        applicationPath: "C:\\Users\\User\\AppData\\Local\\Programs\\ChatGPT",
        executablePath: "C:\\Users\\User\\AppData\\Local\\Programs\\ChatGPT\\ChatGPT.exe",
      },
    });
  });

  it("waits for a graceful exit, settles, launches and confirms the new process", async () => {
    const { restarter, requestGracefulQuit, launch, delay } = setup([[41], [41], [], [], [72]]);
    await expect(restarter.restart()).resolves.toBe("restarted");
    expect(requestGracefulQuit).toHaveBeenCalledWith([41]);
    expect(delay).toHaveBeenNthCalledWith(1, 10);
    expect(delay).toHaveBeenNthCalledWith(2, 5);
    expect(delay).toHaveBeenNthCalledWith(3, 10);
    expect(launch).toHaveBeenCalledWith("/Applications/ChatGPT.app");
  });

  it("starts the application directly when it is not running", async () => {
    const { restarter, requestGracefulQuit, launch } = setup([[], [72]]);
    await expect(restarter.restart()).resolves.toBe("started");
    expect(requestGracefulQuit).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledOnce();
  });

  it("restarts the new desktop bundle even when CLI discovery uses PATH", async () => {
    const state = setup([[], [72]]);
    const restarter = new CodexDesktopRestarter({
      discover: () => ({
        status: "found",
        candidate: { path: "/opt/tools/codex", source: "path", launchMode: "direct" },
      }),
      discoverDesktop: () => ({
        status: "found",
        target: { ...MAC_TARGET, auxiliaryExecutablePath: NESTED_MAC_CLI },
      }),
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
    });

    await expect(restarter.restart()).resolves.toBe("started");
    expect(state.launch).toHaveBeenCalledWith("/Applications/ChatGPT.app");
  });

  it("uses the nested binary, not the CLI shell wrapper, for stopped-state checks", async () => {
    const state = setup([[41]]);
    const listAuxiliaryProcessIds = vi.fn().mockResolvedValue([81]);
    const action = vi.fn().mockResolvedValue(undefined);
    const restarter = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: () => ({
        status: "found",
        target: { ...MAC_TARGET, auxiliaryExecutablePath: NESTED_MAC_CLI },
      }),
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        listAuxiliaryProcessIds,
        listProcessParents: vi.fn().mockResolvedValue([{ processId: 81, parentProcessId: 1 }]),
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
    });

    await expect(restarter.restartWithCodexStopped(action)).resolves.toBe("codex-cli-running");
    expect(listAuxiliaryProcessIds).toHaveBeenCalledWith(NESTED_MAC_CLI);
    expect(state.requestGracefulQuit).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });

  it("rejects stopped-state mutations when CLI discovery is overridden outside the selected app", async () => {
    const state = setup([[41]]);
    const action = vi.fn();
    const restarter = new CodexDesktopRestarter({
      discover: () => ({
        status: "found",
        candidate: { path: "/opt/tools/codex", source: "override", launchMode: "direct" },
      }),
      discoverDesktop: () => ({
        status: "found",
        target: { ...MAC_TARGET, auxiliaryExecutablePath: NESTED_MAC_CLI },
      }),
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        listAuxiliaryProcessIds: vi.fn(),
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
    });

    await expect(restarter.restartWithCodexStopped(action)).resolves.toBe("process-check-failed");
    expect(action).not.toHaveBeenCalled();
    expect(state.requestGracefulQuit).not.toHaveBeenCalled();
  });

  it("allows a plain restart but blocks stopped-state mutations when the embedded CLI is absent", async () => {
    const state = setup([[], [72]]);
    const action = vi.fn();
    const restarter = new CodexDesktopRestarter({
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      discoverDesktop: () => ({
        status: "found",
        target: { ...MAC_TARGET, auxiliaryExecutablePath: null },
      }),
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        listAuxiliaryProcessIds: vi.fn(),
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
    });

    await expect(restarter.preflightStoppedAction()).resolves.toBe("process-check-failed");
    await expect(restarter.restartWithCodexStopped(action)).resolves.toBe("process-check-failed");
    expect(action).not.toHaveBeenCalled();
    state.listProcessIds.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([72]);
    await expect(restarter.restart()).resolves.toBe("started");
  });

  it("passes bounded UI integration arguments only through the launch boundary", async () => {
    const { launch } = setup([[], [72]]);
    const launchArguments = [
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=49321",
    ];
    const configured = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: discoverMacDesktop,
      platform: "darwin",
      runtime: {
        listProcessIds: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([72]),
        isCurrentProcessDescendantOf: vi.fn().mockResolvedValue(false),
        requestGracefulQuit: vi.fn().mockResolvedValue(true),
        launch,
      },
      isFile: (candidate) => candidate === MAC_EXECUTABLE,
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
      launchArguments: () => launchArguments,
    });

    await expect(configured.restart()).resolves.toBe("started");
    expect(launch).toHaveBeenCalledWith("/Applications/ChatGPT.app", launchArguments);
  });

  it("restarts a Windows installation by launching its executable, not its directory", async () => {
    const listProcessIds = vi
      .fn()
      .mockResolvedValueOnce([41])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([72]);
    const requestGracefulQuit = vi.fn().mockResolvedValue(true);
    const launch = vi.fn().mockResolvedValue(undefined);
    const runtime: CodexDesktopProcessRuntime = {
      listProcessIds,
      isCurrentProcessDescendantOf: vi.fn().mockResolvedValue(false),
      requestGracefulQuit,
      launch,
    };
    const restarter = new CodexDesktopRestarter({
      discover: () => ({
        status: "found",
        candidate: {
          path: WINDOWS_CLI,
          source: "desktop-bundle",
          launchMode: "direct",
        },
      }),
      platform: "win32",
      runtime,
      isFile: (candidate) => candidate === WINDOWS_EXECUTABLE,
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
      quitTimeoutMs: 20,
      launchTimeoutMs: 20,
      settleDelayMs: 0,
    });

    await expect(restarter.restart()).resolves.toBe("restarted");
    expect(requestGracefulQuit).toHaveBeenCalledWith([41]);
    expect(launch).toHaveBeenCalledWith(WINDOWS_EXECUTABLE);
    expect(listProcessIds).toHaveBeenNthCalledWith(1, WINDOWS_EXECUTABLE);
    expect(listProcessIds).toHaveBeenNthCalledWith(2, WINDOWS_EXECUTABLE);
    expect(listProcessIds).toHaveBeenNthCalledWith(3, WINDOWS_EXECUTABLE);
  });

  it("runs a transaction only after Codex exits and before it relaunches", async () => {
    const { restarter, requestGracefulQuit, launch } = setup([[41], [], [], [72]]);
    const order: string[] = [];
    requestGracefulQuit.mockImplementation(() => {
      order.push("quit");
      return Promise.resolve(true);
    });
    launch.mockImplementation(() => {
      order.push("launch");
      return Promise.resolve();
    });

    await expect(
      restarter.restartWithCodexStopped(() => {
        order.push("transaction");
        return Promise.resolve();
      }),
    ).resolves.toBe("restarted");
    expect(order).toEqual(["quit", "transaction", "launch"]);
  });

  it("does not relaunch Codex after a stopped-state transaction failure", async () => {
    const { restarter, launch, onDiagnosticError } = setup([[41], []]);
    const failure = Object.assign(new Error("unsafe state"), {
      code: "ATOMIC_WRITE_FAILED",
    });

    await expect(restarter.restartWithCodexStopped(() => Promise.reject(failure))).resolves.toBe(
      "stopped-action-failed",
    );
    expect(launch).not.toHaveBeenCalled();
    expect(onDiagnosticError).toHaveBeenCalledWith(failure, "stopped-action");
  });

  it("rolls back a rejected launch only when fresh process observation confirms Codex is stopped", async () => {
    const closed = setup([[], []]);
    closed.launch.mockRejectedValueOnce(new Error("spawn refused"));
    const rollback = vi.fn().mockResolvedValue(undefined);
    await expect(
      closed.restarter.restartWithCodexStopped(() => Promise.resolve(), rollback),
    ).resolves.toBe("launch-failed");
    expect(rollback).toHaveBeenCalledOnce();

    const opened = setup([[], [], [1234]]);
    opened.launch.mockRejectedValueOnce(new Error("launch uncertain"));
    const unsafeRollback = vi.fn().mockResolvedValue(undefined);
    await expect(
      opened.restarter.restartWithCodexStopped(() => Promise.resolve(), unsafeRollback),
    ).resolves.toBe("launch-failed");
    expect(unsafeRollback).not.toHaveBeenCalled();
  });

  it("refuses session mutations before closing Codex while an independent CLI process is active", async () => {
    const state = setup([[]]);
    state.listProcessIds.mockResolvedValue([]);
    const runtimeWithCli: CodexDesktopProcessRuntime = {
      listProcessIds: state.listProcessIds,
      listAuxiliaryProcessIds: vi.fn().mockResolvedValue([81]),
      listProcessParents: vi.fn().mockResolvedValue([{ processId: 81, parentProcessId: 1 }]),
      isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
      requestGracefulQuit: state.requestGracefulQuit,
      launch: state.launch,
    };
    const restarter = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: discoverMacDesktop,
      platform: "darwin",
      runtime: runtimeWithCli,
      isFile: (candidate) => candidate === MAC_EXECUTABLE,
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
    });
    const action = vi.fn().mockResolvedValue(undefined);

    await expect(restarter.restartWithCodexStopped(action)).resolves.toBe("codex-cli-running");
    expect(action).not.toHaveBeenCalled();
    expect(state.launch).not.toHaveBeenCalled();
  });

  it("does not close or relaunch the desktop app when preflight finds an independent CLI", async () => {
    const state = setup([[41]]);
    const action = vi.fn().mockResolvedValue(undefined);
    const restarter = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: discoverMacDesktop,
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        listAuxiliaryProcessIds: vi.fn().mockResolvedValue([81]),
        listProcessParents: vi.fn().mockResolvedValue([{ processId: 81, parentProcessId: 1 }]),
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
      isFile: (candidate) => candidate === MAC_EXECUTABLE,
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
      settleDelayMs: 0,
    });

    await expect(restarter.preflightStoppedAction()).resolves.toBe("codex-cli-running");
    await expect(restarter.restartWithCodexStopped(action)).resolves.toBe("codex-cli-running");
    expect(action).not.toHaveBeenCalled();
    expect(state.requestGracefulQuit).not.toHaveBeenCalled();
    expect(state.launch).not.toHaveBeenCalled();
  });

  it("waits for desktop-owned Codex CLI children but ignores them as external blockers", async () => {
    const state = setup([[41], [], [], [72]]);
    const listAuxiliaryProcessIds = vi
      .fn()
      .mockResolvedValueOnce([81])
      .mockResolvedValueOnce([81])
      .mockResolvedValue([]);
    const action = vi.fn().mockResolvedValue(undefined);
    const restarter = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: discoverMacDesktop,
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        listAuxiliaryProcessIds,
        listProcessParents: vi.fn().mockResolvedValue([
          { processId: 41, parentProcessId: 1 },
          { processId: 81, parentProcessId: 41 },
        ]),
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
      isFile: (candidate) => candidate === MAC_EXECUTABLE,
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
      quitTimeoutMs: 20,
      launchTimeoutMs: 20,
      settleDelayMs: 0,
    });

    await expect(restarter.restartWithCodexStopped(action)).resolves.toBe("restarted");
    expect(action).toHaveBeenCalledOnce();
    expect(state.requestGracefulQuit).toHaveBeenCalledWith([41]);
    expect(state.launch).toHaveBeenCalledWith("/Applications/ChatGPT.app");
  });

  it("does not require Codex CLI shutdown for a restart without session mutation", async () => {
    const state = setup([[], [72]]);
    const listAuxiliaryProcessIds = vi.fn().mockResolvedValue([81]);
    const restarter = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: discoverMacDesktop,
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        listAuxiliaryProcessIds,
        listProcessParents: vi.fn().mockResolvedValue([]),
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
      isFile: (candidate) => candidate === MAC_EXECUTABLE,
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
    });

    await expect(restarter.restart()).resolves.toBe("started");
    expect(listAuxiliaryProcessIds).not.toHaveBeenCalled();
  });

  it("does not launch while the original process remains alive", async () => {
    const { restarter, launch } = setup([[41], [41], [41], [41]]);
    await expect(restarter.restart()).resolves.toBe("quit-timeout");
    expect(launch).not.toHaveBeenCalled();
  });

  it("refuses to close Codex when the Switcher process depends on it", async () => {
    const { restarter, isCurrentProcessDescendantOf, requestGracefulQuit, launch } = setup([[41]]);
    isCurrentProcessDescendantOf.mockResolvedValue(true);
    await expect(restarter.restart()).resolves.toBe("switcher-dependent");
    expect(isCurrentProcessDescendantOf).toHaveBeenCalledWith([41]);
    expect(requestGracefulQuit).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it("reports launch timeout and coalesces concurrent restart requests", async () => {
    let releaseLaunch!: () => void;
    const launchGate = new Promise<void>((resolve) => {
      releaseLaunch = resolve;
    });
    const launch = vi.fn().mockReturnValue(launchGate);
    const runtime: CodexDesktopProcessRuntime = {
      listProcessIds: vi.fn().mockResolvedValue([]),
      isCurrentProcessDescendantOf: vi.fn().mockResolvedValue(false),
      requestGracefulQuit: vi.fn(),
      launch,
    };
    const restarter = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: discoverMacDesktop,
      platform: "darwin",
      runtime,
      isFile: (candidate) => candidate === MAC_EXECUTABLE,
      delay: () => Promise.resolve(),
      pollIntervalMs: 10,
      launchTimeoutMs: 20,
    });
    const first = restarter.restart();
    const second = restarter.restart();
    expect(first).toBe(second);
    releaseLaunch();
    await expect(first).resolves.toBe("launch-timeout");
    expect(launch).toHaveBeenCalledOnce();
  });

  it("refuses to coalesce two distinct stopped-state transactions", async () => {
    const state = setup([[], [], [72]]);
    let releaseAction!: () => void;
    let markStarted!: () => void;
    const actionGate = new Promise<void>((resolve) => {
      releaseAction = resolve;
    });
    const actionStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const firstAction = vi.fn().mockImplementation(async () => {
      markStarted();
      await actionGate;
    });
    const secondAction = vi.fn().mockResolvedValue(undefined);

    const first = state.restarter.restartWithCodexStopped(firstAction);
    await actionStarted;
    await expect(state.restarter.restartWithCodexStopped(secondAction)).resolves.toBe("busy");
    expect(secondAction).not.toHaveBeenCalled();
    releaseAction();
    await expect(first).resolves.toBe("started");
  });

  it("rechecks an independent CLI that appears during graceful quit before any write", async () => {
    const state = setup([[41], [], []]);
    const action = vi.fn().mockResolvedValue(undefined);
    const restarter = new CodexDesktopRestarter({
      discover: () => DISCOVERY,
      discoverDesktop: discoverMacDesktop,
      platform: "darwin",
      runtime: {
        listProcessIds: state.listProcessIds,
        listAuxiliaryProcessIds: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([81]),
        listProcessParents: vi.fn().mockResolvedValue([{ processId: 81, parentProcessId: 1 }]),
        isCurrentProcessDescendantOf: state.isCurrentProcessDescendantOf,
        requestGracefulQuit: state.requestGracefulQuit,
        launch: state.launch,
      },
      delay: vi.fn().mockResolvedValue(undefined),
      settleDelayMs: 0,
    });

    await expect(restarter.restartWithCodexStopped(action)).resolves.toBe("codex-cli-running");
    expect(state.requestGracefulQuit).toHaveBeenCalledOnce();
    expect(action).not.toHaveBeenCalled();
    expect(state.launch).not.toHaveBeenCalled();
  });

  it("recognizes direct, transitive and unrelated process ancestry", () => {
    const processParents = [
      { processId: 50, parentProcessId: 40 },
      { processId: 40, parentProcessId: 30 },
      { processId: 30, parentProcessId: 1 },
      { processId: 70, parentProcessId: 1 },
    ];
    expect(isProcessDescendantOf(50, [40], processParents)).toBe(true);
    expect(isProcessDescendantOf(50, [30], processParents)).toBe(true);
    expect(isProcessDescendantOf(50, [70], processParents)).toBe(false);
  });
});
