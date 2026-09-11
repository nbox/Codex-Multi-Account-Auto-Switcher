import { readFile, unlink } from "node:fs/promises";
import { createServer } from "node:net";

import { atomicWriteFile } from "@codex-switcher/platform-node";

const STATE_VERSION = 1;

interface PersistedState {
  readonly version: typeof STATE_VERSION;
  readonly port: number;
}

function validPort(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 1_024 && Number(value) <= 65_535;
}

async function reserveLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : null;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  if (!validPort(port)) throw new Error("Unable to reserve a loopback CDP port");
  return port;
}

/**
 * Owns the ephemeral loopback DevTools endpoint used by the optional Codex UI
 * projection. The persisted value only lets a restarted Switcher reconnect to
 * the Codex process it launched; it contains no credential or bearer token.
 */
export class CodexCdpLaunchSession {
  #port: number | null = null;

  public constructor(
    private readonly statePath: string,
    private readonly reservePort: () => Promise<number> = reserveLoopbackPort,
  ) {}

  public async load(): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.statePath, "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        (parsed as Partial<PersistedState>).version === STATE_VERSION &&
        validPort((parsed as Partial<PersistedState>).port)
      ) {
        this.#port = (parsed as PersistedState).port;
        return;
      }
    } catch {
      // Missing, stale or partial state simply means no attachable Codex instance.
    }
    this.#port = null;
  }

  public currentPort(): number | null {
    return this.#port;
  }

  public async argumentsForLaunch(enabled: boolean): Promise<readonly string[]> {
    if (!enabled) {
      this.#port = null;
      await unlink(this.statePath).catch(() => undefined);
      return [];
    }
    const port = await this.reservePort();
    if (!validPort(port)) throw new Error("Unable to reserve a loopback CDP port");
    await atomicWriteFile(
      this.statePath,
      `${JSON.stringify({ version: STATE_VERSION, port } satisfies PersistedState)}\n`,
      { platform: process.platform, fileMode: 0o600, directoryMode: 0o700 },
    );
    this.#port = port;
    return ["--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${String(port)}`];
  }
}
