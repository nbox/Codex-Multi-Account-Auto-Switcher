import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import {
  atomicWriteFile,
  ensurePrivateDirectory,
  withFileOperationRetry,
} from "@codex-switcher/platform-node";

const BACKUP_FILE_PREFIX = "codex-config-";
const BACKUP_FILE_SUFFIX = ".json";
const DEFAULT_MAX_ENTRIES = 5;

interface BackupDirectoryEntry {
  readonly name: string;
  readonly isFile: () => boolean;
  readonly isSymbolicLink: () => boolean;
}

export interface CodexBackupRotationFileSystem {
  readdir(directory: string): Promise<readonly BackupDirectoryEntry[]>;
  unlink(target: string): Promise<void>;
  writeFile(target: string, content: string): Promise<void>;
}

export interface RotatingCodexBindingBackup {
  readonly version: 1;
  readonly configPath: string;
  readonly existed: boolean;
  readonly content: string;
  readonly contentHash: string;
  readonly createdAt: number;
}

export interface CodexBackupRotationOptions {
  readonly directory: string;
  readonly maxEntries?: number;
  readonly now?: () => number;
  readonly randomId?: () => string;
  readonly fileSystem?: Partial<CodexBackupRotationFileSystem>;
}

export interface CodexBackupRotationStore {
  create(backup: RotatingCodexBindingBackup): Promise<string>;
  prune(): Promise<void>;
}

export class CodexBackupRotationError extends Error {
  public constructor(message: string, options: ErrorOptions = {}) {
    super(message, options);
    this.name = "CodexBackupRotationError";
  }
}

const nodeFileSystem: CodexBackupRotationFileSystem = {
  readdir: (directory) => fs.readdir(directory, { withFileTypes: true }),
  unlink: fs.unlink,
  writeFile: async (target, content) => atomicWriteFile(target, content),
};

function assertAbsoluteDirectory(directory: string): void {
  if (
    directory.includes("\0") ||
    !path.isAbsolute(directory) ||
    path.normalize(directory) === path.parse(path.normalize(directory)).root
  ) {
    throw new CodexBackupRotationError("Backup rotation directory must be a safe absolute path");
  }
}

function assertMaxEntries(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw new CodexBackupRotationError("Backup rotation maxEntries must be between 1 and 100");
  }
}

function backupFileName(createdAt: number, id: string): string {
  return `${BACKUP_FILE_PREFIX}${String(createdAt)}-${id}${BACKUP_FILE_SUFFIX}`;
}

function backupFileTimestamp(name: string): number | null {
  const match = /^codex-config-(\d+)-[^/\\]+\.json$/u.exec(name);
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export class CodexBackupRotation implements CodexBackupRotationStore {
  private readonly directory: string;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly fileSystem: CodexBackupRotationFileSystem;

  public constructor(options: CodexBackupRotationOptions) {
    assertAbsoluteDirectory(options.directory);
    this.directory = path.normalize(options.directory);
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
    this.randomId = options.randomId ?? randomUUID;
    this.fileSystem = { ...nodeFileSystem, ...options.fileSystem };
    assertMaxEntries(this.maxEntries);
  }

  public async create(backup: RotatingCodexBindingBackup): Promise<string> {
    await ensurePrivateDirectory(this.directory);
    const createdAt = Number.isSafeInteger(backup.createdAt) ? backup.createdAt : this.now();
    const id = this.randomId();
    if (
      id.length === 0 ||
      id.includes("/") ||
      id.includes("\\") ||
      id.includes("\0") ||
      id.includes("..")
    ) {
      throw new CodexBackupRotationError("Backup rotation identifier is unsafe");
    }
    const target = path.join(this.directory, backupFileName(createdAt, id));
    await this.fileSystem.writeFile(target, `${JSON.stringify(backup, null, 2)}\n`);
    return target;
  }

  public async prune(): Promise<void> {
    await ensurePrivateDirectory(this.directory);
    let entries: readonly BackupDirectoryEntry[];
    try {
      entries = await this.fileSystem.readdir(this.directory);
    } catch (error) {
      throw new CodexBackupRotationError("Unable to enumerate backup history", { cause: error });
    }
    const candidates = entries
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink())
      .map((entry) => ({ entry, timestamp: backupFileTimestamp(entry.name) }))
      .filter(
        (candidate): candidate is { entry: BackupDirectoryEntry; timestamp: number } =>
          candidate.timestamp !== null,
      )
      .sort(
        (left, right) =>
          right.timestamp - left.timestamp || right.entry.name.localeCompare(left.entry.name),
      );
    for (const candidate of candidates.slice(this.maxEntries)) {
      try {
        await withFileOperationRetry(() =>
          this.fileSystem.unlink(path.join(this.directory, candidate.entry.name)),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw new CodexBackupRotationError("Unable to prune backup history", { cause: error });
      }
    }
  }
}
