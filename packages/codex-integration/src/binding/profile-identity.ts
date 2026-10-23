import * as fs from "node:fs/promises";
import path from "node:path";

/** Physical profile directory, not the replaceable auth.json inode or account ID. */
export interface CodexProfileIdentity {
  readonly realPath: string;
  readonly device: string;
  readonly inode: string;
}

export function isCodexProfileIdentity(value: unknown): value is CodexProfileIdentity {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item["realPath"] === "string" &&
    path.isAbsolute(item["realPath"]) &&
    !item["realPath"].includes("\0") &&
    typeof item["device"] === "string" &&
    /^(0|[1-9][0-9]*)$/u.test(item["device"]) &&
    typeof item["inode"] === "string" &&
    /^[1-9][0-9]*$/u.test(item["inode"])
  );
}

export function sameCodexProfile(left: CodexProfileIdentity, right: CodexProfileIdentity): boolean {
  return (
    left.realPath === right.realPath && left.device === right.device && left.inode === right.inode
  );
}

export async function readCodexProfileIdentity(home: string): Promise<CodexProfileIdentity> {
  // Bigints preserve filesystem IDs beyond JavaScript's safe integer range.
  const realPath = await fs.realpath(home);
  const before = await fs.stat(home, { bigint: true });
  const after = await fs.stat(realPath, { bigint: true });
  if (
    !before.isDirectory() ||
    !after.isDirectory() ||
    before.ino <= 0n ||
    before.ino !== after.ino ||
    before.dev !== after.dev ||
    (await fs.realpath(home)) !== realPath
  )
    throw new Error("Codex profile identity could not be verified");
  return { realPath, device: before.dev.toString(), inode: before.ino.toString() };
}
