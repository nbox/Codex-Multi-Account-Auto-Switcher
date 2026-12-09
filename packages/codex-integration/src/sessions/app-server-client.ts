import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

import { createCodexLaunchPlan } from "../cli/session-launcher.js";
import type { CodexCliCandidate } from "../cli/discovery.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_STDERR_BYTES = 16 * 1024;
const CLOSE_GRACE_MS = 2_000;
const CLOSE_FORCE_MS = 1_000;

export interface CodexStoredThread {
  readonly id: string;
  readonly sessionId: string;
  readonly parentThreadId: string | null;
  readonly name: string | null;
  readonly agentNickname: string | null;
  readonly agentRole: string | null;
  readonly cwd: string;
  readonly path: string | null;
  readonly historyMode?: string | null;
  readonly forkedFromId?: string | null;
  readonly attachedToThreadId?: string | null;
  readonly status?: string | null;
  readonly archived?: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly source: unknown;
}

export interface CodexAppServerClientOptions {
  readonly candidate: CodexCliCandidate;
  readonly codexHome: string;
  readonly nodeExecutable?: string;
  readonly requestTimeoutMs?: number;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface RpcResponse {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

export class CodexAppServerError extends Error {
  public constructor(
    public readonly code:
      "launch-failed" | "protocol-error" | "request-failed" | "request-timeout" | "server-exited",
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "CodexAppServerError";
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function finiteInteger(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function parseThread(value: unknown): CodexStoredThread | null {
  const item = record(value);
  if (item === null) return null;
  const id = nullableString(item["id"]);
  const sessionId = nullableString(item["sessionId"]);
  const cwd = nullableString(item["cwd"]);
  if (id === null || sessionId === null || cwd === null) return null;
  return {
    id,
    sessionId,
    parentThreadId: nullableString(item["parentThreadId"]),
    historyMode: nullableString(item["historyMode"]),
    forkedFromId: nullableString(item["forkedFromId"]),
    attachedToThreadId: nullableString(item["attachedToThreadId"]),
    status: nullableString(record(item["status"])?.["type"]),
    name: nullableString(item["name"]),
    agentNickname: nullableString(item["agentNickname"]),
    agentRole: nullableString(item["agentRole"]),
    cwd,
    path: nullableString(item["path"]),
    createdAt: finiteInteger(item["createdAt"]),
    updatedAt: finiteInteger(item["updatedAt"]),
    source: item["source"],
  };
}

function errorMessage(value: unknown): string {
  const parsed = record(value);
  const message = parsed === null ? null : nullableString(parsed["message"]);
  return message ?? "Codex App Server rejected the request";
}

export class CodexAppServerClient {
  readonly #options: CodexAppServerClientOptions;
  readonly #requestTimeoutMs: number;
  readonly #pending = new Map<number, PendingRequest>();
  #child: ChildProcessWithoutNullStreams | null = null;
  #nextRequestId = 1;
  #stderr = "";

  public constructor(options: CodexAppServerClientOptions) {
    this.#options = options;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  public async start(): Promise<void> {
    if (this.#child !== null) return;
    const plan = createCodexLaunchPlan({
      candidate: this.#options.candidate,
      arguments: ["app-server", "--listen", "stdio://"],
      ...(this.#options.nodeExecutable === undefined
        ? {}
        : { nodeExecutable: this.#options.nodeExecutable }),
    });
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(plan.executable, [...plan.arguments], {
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: {
          ...process.env,
          ...plan.environment,
          CODEX_HOME: this.#options.codexHome,
        },
      });
    } catch (error) {
      throw new CodexAppServerError("launch-failed", "Could not launch Codex App Server", {
        cause: error,
      });
    }
    this.#child = child;
    child.once("error", (error) => this.#failAll("launch-failed", error.message, error));
    child.once("close", (code, signal) => {
      this.#failAll(
        "server-exited",
        `Codex App Server exited (${String(code ?? signal ?? "unknown")})`,
      );
      this.#child = null;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.#stderr = `${this.#stderr}${chunk}`.slice(-MAX_STDERR_BYTES);
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => this.#acceptLine(line));

    try {
      const initialized = record(
        await this.#request("initialize", {
          clientInfo: {
            name: "codex-switcher-storage-cleaner",
            title: "Codex Switcher Storage Cleaner",
            version: "1",
          },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: [
              "thread/started",
              "thread/status/changed",
              "turn/started",
              "turn/completed",
              "item/started",
              "item/completed",
            ],
          },
        }),
      );
      const reportedCodexHome =
        initialized === null ? null : nullableString(initialized["codexHome"]);
      const normalized = (value: string) => {
        const resolved = path.resolve(value);
        return process.platform === "win32" ? resolved.toLowerCase() : resolved;
      };
      if (
        reportedCodexHome === null ||
        normalized(reportedCodexHome) !== normalized(this.#options.codexHome)
      ) {
        throw new CodexAppServerError(
          "protocol-error",
          "Codex App Server returned an unexpected Codex home",
        );
      }
      this.#notify("initialized");
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  public async listThreads(
    archived: boolean,
    options: { readonly refreshIndex?: boolean; readonly ancestorThreadId?: string } = {},
  ): Promise<readonly CodexStoredThread[]> {
    const threads: CodexStoredThread[] = [];
    const seenThreads = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const response = record(
        await this.#request("thread/list", {
          archived,
          cursor,
          limit: 1_000,
          // Cleanup must see every provider: native deletion follows the whole subtree.
          modelProviders: [],
          ...(options.ancestorThreadId !== undefined
            ? { ancestorThreadId: options.ancestorThreadId }
            : {
                sourceKinds: [
                  "cli",
                  "vscode",
                  "exec",
                  "appServer",
                  "subAgent",
                  "subAgentReview",
                  "subAgentCompact",
                  "subAgentThreadSpawn",
                  "subAgentOther",
                  "unknown",
                ],
              }),
          // Inventory stays read-only while Codex Desktop may be open. A deliberate
          // refresh is only used after a stopped-client mutation such as restore.
          useStateDbOnly: options.refreshIndex !== true,
        }),
      );
      if (response === null || !Array.isArray(response["data"])) {
        throw new CodexAppServerError(
          "protocol-error",
          "Codex App Server returned an invalid thread list",
        );
      }
      for (const value of response["data"]) {
        const parsed = parseThread(value);
        if (parsed === null || seenThreads.has(parsed.id)) {
          throw new CodexAppServerError(
            "protocol-error",
            "Codex App Server returned ambiguous thread metadata",
          );
        }
        seenThreads.add(parsed.id);
        threads.push({ ...parsed, archived });
      }
      cursor = nullableString(response["nextCursor"]);
      if (cursor !== null) {
        if (seenCursors.has(cursor))
          throw new CodexAppServerError(
            "protocol-error",
            "Codex App Server repeated a thread list cursor",
          );
        seenCursors.add(cursor);
      }
    } while (cursor !== null);
    return threads;
  }

  /** Fail closed on an unknown policy response; do not expose raw config or account data. */
  public async allowsFileChatGptSignIn(): Promise<boolean> {
    const result = record(await this.#request("configRequirements/read", {}));
    if (result === null || !Object.hasOwn(result, "requirements")) {
      throw new CodexAppServerError(
        "protocol-error",
        "Codex did not identify its managed requirements",
      );
    }
    if (result["requirements"] === null) return true;
    const requirements = record(result["requirements"]);
    if (requirements === null) {
      throw new CodexAppServerError(
        "protocol-error",
        "Codex returned invalid managed requirements",
      );
    }
    const store = requirements["cliAuthCredentialsStore"];
    const methods = requirements["allowedLoginMethods"];
    return (
      (store == null || store === "file") &&
      (methods == null || (Array.isArray(methods) && methods.includes("chatgpt")))
    );
  }

  public async hasFileChatGptSignIn(expectedEmail: string | null): Promise<boolean> {
    const result = record(await this.#request("config/read", { includeLayers: false }));
    if (record(result?.["config"])?.["cli_auth_credentials_store"] !== "file") return false;
    const response = record(await this.#request("account/read", { refreshToken: false }));
    const account = record(response?.["account"]);
    if (account?.["type"] !== "chatgpt") return false;
    return (
      expectedEmail === null ||
      nullableString(account["email"])?.toLowerCase() === expectedEmail.toLowerCase()
    );
  }

  public async listDescendants(threadId: string): Promise<readonly CodexStoredThread[]> {
    const lists = await Promise.all(
      [false, true].map((archived) => this.listThreads(archived, { ancestorThreadId: threadId })),
    );
    const entries = lists.flat();
    const parents = new Map(entries.map((entry) => [entry.id, entry.parentThreadId]));
    if (
      parents.size !== entries.length ||
      parents.has(threadId) ||
      entries.some((entry) => {
        let id = entry.parentThreadId;
        const visited = new Set([entry.id]);
        while (id !== null && !visited.has(id)) {
          if (id === threadId) return false;
          visited.add(id);
          id = parents.get(id) ?? null;
        }
        return true;
      })
    ) {
      throw new CodexAppServerError(
        "protocol-error",
        "Codex returned an unrelated or ambiguous descendant list",
      );
    }
    return entries;
  }

  public async hasCompletedTurn(threadId: string): Promise<boolean> {
    const reply = record(
      await this.#request("thread/turns/list", {
        threadId,
        limit: 1,
        sortDirection: "desc",
        itemsView: "notLoaded",
      }),
    );
    return Array.isArray(reply?.["data"]) && record(reply["data"][0])?.["status"] === "completed";
  }

  public async listLoadedThreadIds(): Promise<ReadonlySet<string>> {
    const result = new Set<string>();
    let cursor: string | null = null;
    do {
      const response = record(await this.#request("thread/loaded/list", { cursor, limit: 1_000 }));
      if (response === null || !Array.isArray(response["data"])) {
        throw new CodexAppServerError(
          "protocol-error",
          "Codex App Server returned an invalid loaded-thread list",
        );
      }
      for (const value of response["data"]) {
        if (typeof value === "string" && value.length > 0) result.add(value);
      }
      cursor = nullableString(response["nextCursor"]);
    } while (cursor !== null);
    return result;
  }

  public async deleteThread(threadId: string): Promise<void> {
    await this.#request("thread/delete", { threadId });
  }

  public async refreshThreadIndex(): Promise<void> {
    await Promise.all([
      this.listThreads(false, { refreshIndex: true }),
      this.listThreads(true, { refreshIndex: true }),
    ]);
  }

  public async close(): Promise<void> {
    const child = this.#child;
    this.#child = null;
    if (child === null) return;
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      const graceTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        forceTimer = setTimeout(resolve, CLOSE_FORCE_MS);
      }, CLOSE_GRACE_MS);
      child.once("close", () => {
        clearTimeout(graceTimer);
        if (forceTimer !== undefined) clearTimeout(forceTimer);
        resolve();
      });
    });
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    this.#failAll("server-exited", "Codex App Server was closed");
    await exited;
  }

  #request(method: string, params: unknown): Promise<unknown> {
    const child = this.#child;
    if (child === null || child.stdin.destroyed) {
      return Promise.reject(
        new CodexAppServerError("server-exited", "Codex App Server is not running"),
      );
    }
    const id = this.#nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new CodexAppServerError(
            "request-timeout",
            `Codex App Server request timed out: ${method}`,
          ),
        );
      }, this.#requestTimeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (error === null || error === undefined) return;
        const pending = this.#pending.get(id);
        if (pending === undefined) return;
        clearTimeout(pending.timer);
        this.#pending.delete(id);
        pending.reject(
          new CodexAppServerError("request-failed", `Could not write request: ${method}`, {
            cause: error,
          }),
        );
      });
    });
  }

  #notify(method: string): void {
    const child = this.#child;
    if (child === null || child.stdin.destroyed) return;
    child.stdin.write(`${JSON.stringify({ method })}\n`);
  }

  #acceptLine(line: string): void {
    let response: RpcResponse;
    try {
      response = JSON.parse(line) as RpcResponse;
    } catch {
      return;
    }
    if (typeof response.id !== "number") return;
    const pending = this.#pending.get(response.id);
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    this.#pending.delete(response.id);
    if (Object.hasOwn(response, "error")) {
      pending.reject(
        new CodexAppServerError("request-failed", errorMessage(response.error), {
          cause: response.error,
        }),
      );
      return;
    }
    pending.resolve(response.result);
  }

  #failAll(code: CodexAppServerError["code"], message: string, cause?: unknown): void {
    const detail = this.#stderr.trim();
    const safeDetail = detail.length === 0 ? "" : ` (${detail.slice(-512)})`;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        new CodexAppServerError(code, `${message}${safeDetail}`, {
          ...(cause === undefined ? {} : { cause }),
        }),
      );
    }
    this.#pending.clear();
  }
}
