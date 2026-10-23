import { mkdtemp, mkdir, rename, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isCodexProfileIdentity,
  readCodexProfileIdentity,
  sameCodexProfile,
} from "./profile-identity.js";

describe("physical Codex profile identity", () => {
  it("distinguishes a replacement directory at the same path and symlink retargeting", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "profile-identity-"));
    const home = path.join(root, "home"),
      archived = path.join(root, "archived");
    await mkdir(home);
    const initial = await readCodexProfileIdentity(home);
    expect(sameCodexProfile(initial, await readCodexProfileIdentity(home))).toBe(true);
    await rename(home, archived);
    await mkdir(home);
    expect(sameCodexProfile(initial, await readCodexProfileIdentity(home))).toBe(false);
    const link = path.join(root, "link");
    await symlink(home, link);
    const linked = await readCodexProfileIdentity(link);
    expect(sameCodexProfile(linked, await readCodexProfileIdentity(home))).toBe(true);
    await unlink(link);
    await symlink(archived, link);
    expect(sameCodexProfile(linked, await readCodexProfileIdentity(link))).toBe(false);
  });
  it("preserves full filesystem IDs as strings and rejects ambiguous persisted identities", () => {
    const identity = {
      realPath: path.resolve("synthetic-profile"),
      device: "1",
      inode: "9007199254740993",
    };
    expect(isCodexProfileIdentity(identity)).toBe(true);
    expect(sameCodexProfile(identity, { ...identity, inode: "9007199254740992" })).toBe(false);
    for (const malformed of [
      null,
      {},
      { ...identity, inode: "0" },
      { ...identity, inode: 9007199254740992 },
      { ...identity, device: "-1" },
      { ...identity, realPath: "relative" },
    ])
      expect(isCodexProfileIdentity(malformed)).toBe(false);
  });
});
