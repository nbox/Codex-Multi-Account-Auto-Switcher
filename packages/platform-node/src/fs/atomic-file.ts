import * as fs from "node:fs/promises";
import path from "node:path";

import { withFileOperationRetry, type RetryOptions } from "./retry.js";
import { tempPathFor, type TempPathRuntime } from "./temp-path.js";

export interface AtomicFileHandle {
  writeFile(data: string | Uint8Array, encoding?: BufferEncoding): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface AtomicPathStat {
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

export interface AtomicFileSystem {
  mkdir(directory: string, options: { recursive: true; mode: number }): Promise<unknown>;
  chmod(target: string, mode: number): Promise<void>;
  lstat(target: string): Promise<AtomicPathStat>;
  open(target: string, flags: string, mode?: number): Promise<AtomicFileHandle>;
  rename(source: string, destination: string): Promise<void>;
  unlink(target: string): Promise<void>;
}

export interface AtomicWriteOptions {
  readonly fileMode?: number;
  readonly directoryMode?: number;
  readonly platform?: string;
  readonly signal?: AbortSignal;
  readonly retry?: Pick<RetryOptions, "sleep" | "random" | "onRetry">;
  readonly tempPathRuntime?: TempPathRuntime;
  readonly fileSystem?: Partial<AtomicFileSystem>;
}

export class UnsafeFilePathError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "UnsafeFilePathError";
  }
}

const nodeFileSystem: AtomicFileSystem = {
  mkdir: fs.mkdir,
  chmod: fs.chmod,
  lstat: fs.lstat,
  open: fs.open,
  rename: fs.rename,
  unlink: fs.unlink,
};

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function asError(value: unknown, message: string): Error {
  return value instanceof Error ? value : new Error(message, { cause: value });
}

function retryOptions(
  options: AtomicWriteOptions,
): Pick<RetryOptions, "signal" | "sleep" | "random" | "onRetry"> {
  return {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.retry?.sleep === undefined ? {} : { sleep: options.retry.sleep }),
    ...(options.retry?.random === undefined ? {} : { random: options.retry.random }),
    ...(options.retry?.onRetry === undefined ? {} : { onRetry: options.retry.onRetry }),
  };
}

function resolvePlatformPath(platform: string): typeof path.posix {
  if (platform === "darwin" || platform === "linux") return path.posix;
  if (platform === "win32") return path.win32;
  throw new UnsafeFilePathError(`Unsupported file platform: ${platform}`);
}

function validateAbsolutePath(target: string, pathApi: typeof path.posix): void {
  const normalized = pathApi.normalize(target);
  if (
    target.includes("\0") ||
    target.trim().length === 0 ||
    !pathApi.isAbsolute(target) ||
    normalized === pathApi.parse(normalized).root
  ) {
    throw new UnsafeFilePathError("Atomic file target must be a non-empty absolute file path");
  }
}

async function assertNotSymlink(
  target: string,
  kind: "directory" | "file",
  fileSystem: AtomicFileSystem,
  retry: ReturnType<typeof retryOptions>,
  allowMissing: boolean,
): Promise<void> {
  try {
    const stat = await withFileOperationRetry(() => fileSystem.lstat(target), retry);
    if (
      stat.isSymbolicLink() ||
      (kind === "directory" && !stat.isDirectory()) ||
      (kind === "file" && stat.isDirectory())
    ) {
      throw new UnsafeFilePathError(`Refusing unsafe ${kind} path`);
    }
  } catch (error) {
    if (allowMissing && errnoCode(error) === "ENOENT") return;
    throw error;
  }
}

export async function ensurePrivateDirectory(
  directory: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const pathApi = resolvePlatformPath(platform);
  validateAbsolutePath(directory, pathApi);
  const fileSystem: AtomicFileSystem = { ...nodeFileSystem, ...options.fileSystem };
  const retry = retryOptions(options);
  const mode = options.directoryMode ?? 0o700;

  await withFileOperationRetry(() => fileSystem.mkdir(directory, { recursive: true, mode }), retry);
  await assertNotSymlink(directory, "directory", fileSystem, retry, false);
  if (platform !== "win32") {
    await withFileOperationRetry(() => fileSystem.chmod(directory, mode), retry);
  }
}

async function syncDirectoryBestEffort(
  directory: string,
  fileSystem: AtomicFileSystem,
): Promise<void> {
  let handle: AtomicFileHandle | undefined;
  try {
    handle = await fileSystem.open(directory, "r");
    await handle.sync();
  } catch {
    // Directory fsync support differs by platform; file fsync remains mandatory.
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function atomicWriteFile(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const pathApi = resolvePlatformPath(platform);
  validateAbsolutePath(target, pathApi);
  const directory = pathApi.dirname(target);
  const fileSystem: AtomicFileSystem = { ...nodeFileSystem, ...options.fileSystem };
  const retry = retryOptions(options);
  const cleanupRetry = retryOptions({
    ...(options.retry === undefined ? {} : { retry: options.retry }),
  });
  await ensurePrivateDirectory(directory, { ...options, fileSystem });
  await assertNotSymlink(target, "file", fileSystem, retry, true);

  const temporary = tempPathFor(target, options.tempPathRuntime);
  const fileMode = options.fileMode ?? 0o600;
  let handle: AtomicFileHandle | undefined;
  let temporaryCreated = false;
  let moved = false;
  let failure: unknown;

  try {
    handle = await withFileOperationRetry(() => fileSystem.open(temporary, "wx", fileMode), retry);
    temporaryCreated = true;
    await handle.writeFile(data, typeof data === "string" ? "utf8" : undefined);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await withFileOperationRetry(() => fileSystem.rename(temporary, target), retry);
    moved = true;
    await syncDirectoryBestEffort(directory, fileSystem);
  } catch (error) {
    failure = error;
  }

  if (handle !== undefined) {
    try {
      await handle.close();
    } catch (error) {
      failure ??= error;
    }
  }

  let cleanupFailure: unknown;
  if (!moved && temporaryCreated) {
    try {
      await withFileOperationRetry(() => fileSystem.unlink(temporary), cleanupRetry);
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") cleanupFailure = error;
    }
  }

  if (failure !== undefined && cleanupFailure !== undefined) {
    throw new AggregateError(
      [
        asError(failure, "Atomic write failed"),
        asError(cleanupFailure, "Temporary-file cleanup failed"),
      ],
      "Atomic write failed and its temporary file could not be removed",
    );
  }
  if (failure !== undefined) throw asError(failure, "Atomic write failed");
  if (cleanupFailure !== undefined) {
    throw asError(cleanupFailure, "Temporary-file cleanup failed");
  }
}
