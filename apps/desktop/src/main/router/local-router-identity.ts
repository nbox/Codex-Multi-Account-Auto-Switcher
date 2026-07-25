import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

import { atomicWriteFile } from "@codex-switcher/platform-node";

const IDENTITY_VERSION = 1;
const MAX_TOKEN_BYTES = 4 * 1024;

export interface LocalRouterIdentity {
  readonly token: string;
}

export interface LocalRouterIdentityOptions {
  readonly filePath: string;
  readonly platform: NodeJS.Platform;
  readonly randomToken?: () => string;
}

function parseIdentity(value: unknown): LocalRouterIdentity | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record["version"] !== IDENTITY_VERSION || typeof record["token"] !== "string") return null;
  const token = record["token"];
  if (token.length === 0 || Buffer.byteLength(token, "utf8") > MAX_TOKEN_BYTES) return null;
  return { token };
}

function generatedToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Reads or creates the per-install local capability used by the Codex bind. */
export async function openLocalRouterIdentity(
  options: LocalRouterIdentityOptions,
): Promise<LocalRouterIdentity> {
  try {
    const parsed: unknown = JSON.parse(await readFile(options.filePath, "utf8"));
    const identity = parseIdentity(parsed);
    if (identity !== null) return identity;
  } catch {
    // A missing or corrupt identity is replaced atomically below.
  }

  const identity = { token: (options.randomToken ?? generatedToken)() };
  if (identity.token.length === 0 || Buffer.byteLength(identity.token, "utf8") > MAX_TOKEN_BYTES) {
    throw new TypeError("Generated local router token is invalid");
  }
  await atomicWriteFile(
    options.filePath,
    `${JSON.stringify({ version: IDENTITY_VERSION, ...identity })}\n`,
    { platform: options.platform, directoryMode: 0o700, fileMode: 0o600 },
  );
  return identity;
}
