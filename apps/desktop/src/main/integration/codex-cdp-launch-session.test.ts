import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CodexCdpLaunchSession } from "./codex-cdp-launch-session.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("Codex CDP launch session", () => {
  it("persists only a bounded loopback port and reloads it", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-cdp-session-"));
    directories.push(directory);
    const statePath = path.join(directory, "state", "cdp.json");
    const session = new CodexCdpLaunchSession(statePath, () => Promise.resolve(49_321));

    const arguments_ = await session.argumentsForLaunch(true);
    const port = session.currentPort();

    expect(port).toEqual(expect.any(Number));
    expect(arguments_).toEqual([
      "--remote-debugging-address=127.0.0.1",
      `--remote-debugging-port=${String(port)}`,
    ]);
    expect(JSON.parse(await readFile(statePath, "utf8"))).toEqual({ version: 1, port });

    const restored = new CodexCdpLaunchSession(statePath);
    await restored.load();
    expect(restored.currentPort()).toBe(port);
  });

  it("removes attach state when a native-account launch disables the overlay", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-cdp-session-"));
    directories.push(directory);
    const statePath = path.join(directory, "cdp.json");
    const session = new CodexCdpLaunchSession(statePath, () => Promise.resolve(49_322));
    await session.argumentsForLaunch(true);

    await expect(session.argumentsForLaunch(false)).resolves.toEqual([]);
    expect(session.currentPort()).toBeNull();

    const restored = new CodexCdpLaunchSession(statePath);
    await restored.load();
    expect(restored.currentPort()).toBeNull();
  });
});
