import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { openLocalRouterIdentity } from "./local-router-identity.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("openLocalRouterIdentity", () => {
  it("creates a private identity once and reuses it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-switcher-router-identity-"));
    directories.push(directory);
    const filePath = join(directory, "router", "identity.json");
    const first = await openLocalRouterIdentity({
      filePath,
      platform: "darwin",
      randomToken: () => "local-router-token",
    });
    const second = await openLocalRouterIdentity({
      filePath,
      platform: "darwin",
      randomToken: () => "different-token",
    });
    expect(second).toEqual(first);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({
      version: 1,
      token: "local-router-token",
    });
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
  });

  it("replaces a corrupt identity without exposing the old value", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-switcher-router-identity-"));
    directories.push(directory);
    const filePath = join(directory, "router", "identity.json");
    await openLocalRouterIdentity({
      filePath,
      platform: "darwin",
      randomToken: () => "first-token",
    });
    await import("node:fs/promises").then(({ writeFile }) =>
      writeFile(filePath, "{corrupt", "utf8"),
    );
    await expect(
      openLocalRouterIdentity({
        filePath,
        platform: "darwin",
        randomToken: () => "replacement-token",
      }),
    ).resolves.toEqual({ token: "replacement-token" });
  });
});
