import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, createReadStream, type Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

import {
  atomicWriteFile,
  ensurePrivateDirectory,
  withFileOperationRetry,
} from "@codex-switcher/platform-node";

import { parseCodexBindingBackup } from "../binding/binding-transaction.js";
import type { ConfigurationMutationLeaseManager } from "../binding/mutation-lease.js";
import type { CodexCliCandidate, CodexCliDiscoveryResult } from "../cli/discovery.js";
import { CodexAppServerClient, type CodexStoredThread } from "./app-server-client.js";

const CLEANUP_MANIFEST_VERSION = 1;
const CLEANUP_MANIFEST_KIND = "codex-switcher-storage-cleanup";
const BACKUP_INDEX_VERSION = 1;
const MAX_ROLLOUT_FILES = 50_000;
const MAX_FIRST_RECORD_BYTES = 512 * 1024;
const COPY_BUFFER_BYTES = 1024 * 1024;
const BACKUP_ID_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONFIG_BACKUP_FILE_PATTERN =
  /^codex-config-(\d{1,16})-([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/iu;
const CONFIG_BACKUP_ID_PREFIX = "integration-config:";
const PROVIDER_RETAG_MANIFEST_KIND = "codex-switcher-session-retag-backup";

export type CodexStorageThreadKind = "root" | "subagent" | "unknown";
export type CodexStorageSubagentType =
  "spawned" | "guardian" | "review" | "compact" | "memory" | "other";
export type CodexStorageCleanupPreset = "subagents" | "archived" | "subagents-and-archived";
export type CodexStorageBackupMode = "recovery-snapshot" | "none";

export interface CodexStorageThread {
  readonly id: string;
  readonly parentThreadId: string | null;
  readonly name: string | null;
  readonly agentNickname: string | null;
  readonly agentRole: string | null;
  readonly agentPath: string | null;
  readonly subagentType: CodexStorageSubagentType | null;
  readonly workspaceName: string;
  readonly archived: boolean;
  readonly kind: CodexStorageThreadKind;
  readonly sizeBytes: number;
  readonly descendantCount: number;
  readonly descendantBytes: number;
  readonly updatedAt: string;
  readonly protected: boolean;
  readonly snapshotAvailable: boolean;
}

export interface CodexStorageCategorySummary {
  readonly count: number;
  readonly bytes: number;
}

export interface CodexStorageBackup {
  readonly id: string;
  readonly kind: "cleanup-recovery" | "provider-retag" | "integration-config";
  readonly createdAt: string;
  readonly bytes: number;
  readonly itemCount: number;
  readonly locationPath: string;
  readonly available: boolean;
  readonly restorable: boolean;
  readonly deletable: boolean;
  readonly deleteBlockedReason?: "active-operation";
}

export interface CodexStorageInventory {
  readonly scannedAt: string;
  readonly defaultBackupLocationPath: string;
  readonly threads: readonly CodexStorageThread[];
  readonly activeRoots: CodexStorageCategorySummary;
  readonly subagents: CodexStorageCategorySummary;
  readonly archived: CodexStorageCategorySummary;
  readonly unknown: CodexStorageCategorySummary;
  readonly historyBytes: number;
  readonly backupBytes: number;
  readonly reclaimableBytes: number;
  readonly backups: readonly CodexStorageBackup[];
}

export interface CodexStorageCleanupPreview {
  readonly selectedThreadIds: readonly string[];
  readonly deleteRootIds: readonly string[];
  readonly itemCount: number;
  readonly bytes: number;
  readonly backupBytes: number;
  readonly immediateReclaimBytes: number;
  readonly unknownExcludedCount: number;
}

export interface CodexStorageCleanupOptions {
  readonly preset?: CodexStorageCleanupPreset;
  readonly threadIds?: readonly string[];
  readonly backupMode: CodexStorageBackupMode;
  readonly backupDirectory?: string;
  readonly confirmed: true;
  readonly confirmedWithoutBackup?: true;
  readonly signal?: AbortSignal;
}

export interface CodexStorageCleanupResult {
  readonly backupId: string | null;
  readonly deletedCount: number;
  readonly deletedBytes: number;
  readonly failedThreadIds: readonly string[];
}

export interface CodexStorageRestoreResult {
  readonly backupId: string;
  readonly restoredCount: number;
  readonly alreadyPresentCount: number;
}

export interface CodexStorageCleanerServiceOptions {
  readonly codexHome: string;
  readonly applicationDataDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly discover: () => CodexCliDiscoveryResult;
  readonly leaseManager: ConfigurationMutationLeaseManager;
  readonly now?: () => Date;
  readonly randomId?: () => string;
  readonly discardProviderRetagBackup?: () => Promise<boolean>;
  readonly providerRetagBackupDeletable?: () => Promise<boolean>;
}

interface RolloutFile {
  readonly id: string;
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly archived: boolean;
  readonly size: number;
  readonly updatedAt: number;
  readonly parentThreadId: string | null;
  readonly sourceIsSubagent: boolean;
  readonly agentNickname: string | null;
  readonly agentRole: string | null;
  readonly agentPath: string | null;
  readonly subagentType: CodexStorageSubagentType | null;
  readonly cwd: string | null;
  readonly metadataTrusted: boolean;
}

interface InternalThread extends CodexStorageThread {
  readonly absolutePath: string | null;
  readonly relativePath: string | null;
}

interface CleanupManifestEntry {
  readonly threadId: string;
  readonly sourceRelativePath: string;
  readonly backupRelativePath: string;
  readonly size: number;
  readonly sha256: string;
}

interface CleanupManifest {
  readonly schemaVersion: 1;
  readonly kind: typeof CLEANUP_MANIFEST_KIND;
  readonly backupId: string;
  readonly createdAt: string;
  readonly codexHomeFingerprint: string;
  readonly entries: readonly CleanupManifestEntry[];
}

interface BackupIndexEntry {
  readonly backupId: string;
  readonly directory: string;
}

interface BackupIndex {
  readonly schemaVersion: 1;
  readonly entries: readonly BackupIndexEntry[];
}

export class CodexStorageCleanerError extends Error {
  public constructor(
    public readonly code:
      | "backup-conflict"
      | "backup-missing"
      | "backup-space-insufficient"
      | "codex-cli-ambiguous"
      | "codex-cli-not-found"
      | "confirmation-required"
      | "invalid-selection"
      | "unsafe-path"
      | "verification-failed",
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "CodexStorageCleanerError";
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function safeTimestamp(milliseconds: number): string {
  return new Date(Number.isFinite(milliseconds) ? milliseconds : 0).toISOString();
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

function pathApiFor(platform: NodeJS.Platform): typeof path.posix {
  if (platform === "win32") return path.win32;
  if (platform === "darwin") return path.posix;
  throw new CodexStorageCleanerError("unsafe-path", "Unsupported Codex storage platform");
}

function isWithin(parent: string, candidate: string, pathApi: typeof path.posix): boolean {
  const relative = pathApi.relative(parent, candidate);
  return relative !== "" && !relative.startsWith("..") && !pathApi.isAbsolute(relative);
}

function normalizedIdentity(value: string, platform: NodeJS.Platform): string {
  const normalized = pathApiFor(platform).normalize(value);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

interface SubagentMetadata {
  readonly isSubagent: boolean;
  readonly agentNickname: string | null;
  readonly agentRole: string | null;
  readonly agentPath: string | null;
  readonly type: CodexStorageSubagentType | null;
  readonly parentThreadId: string | null;
}

function boundedMetadataString(value: unknown): string | null {
  const parsed = nonEmptyString(value);
  return parsed !== null && parsed.length <= 512 ? parsed : null;
}

function subagentMetadata(source: unknown): SubagentMetadata {
  const sourceRecord = record(source);
  const raw =
    sourceRecord === null ? null : (sourceRecord["subagent"] ?? sourceRecord["subAgent"] ?? null);
  if (raw === null || raw === undefined) {
    return {
      isSubagent: false,
      agentNickname: null,
      agentRole: null,
      agentPath: null,
      type: null,
      parentThreadId: null,
    };
  }
  if (raw === "review" || raw === "compact" || raw === "memory_consolidation") {
    return {
      isSubagent: true,
      agentNickname: null,
      agentRole: null,
      agentPath: null,
      type: raw === "memory_consolidation" ? "memory" : raw,
      parentThreadId: null,
    };
  }
  const rawRecord = record(raw);
  const spawn =
    rawRecord === null
      ? null
      : (record(rawRecord["thread_spawn"]) ?? record(rawRecord["threadSpawn"]));
  const other = rawRecord === null ? null : boundedMetadataString(rawRecord["other"]);
  return {
    isSubagent: true,
    agentNickname: boundedMetadataString(spawn?.["agent_nickname"] ?? spawn?.["agentNickname"]),
    agentRole: boundedMetadataString(spawn?.["agent_role"] ?? spawn?.["agentRole"]),
    agentPath: boundedMetadataString(spawn?.["agent_path"] ?? spawn?.["agentPath"]),
    type: spawn !== null ? "spawned" : other?.toLowerCase() === "guardian" ? "guardian" : "other",
    parentThreadId: boundedMetadataString(spawn?.["parent_thread_id"] ?? spawn?.["parentThreadId"]),
  };
}

function classifyThread(
  parentThreadId: string | null,
  subagentSource: boolean,
  hasTrustedMetadata: boolean,
): CodexStorageThreadKind {
  if (parentThreadId !== null || subagentSource) return "subagent";
  return hasTrustedMetadata ? "root" : "unknown";
}

function publicThread(thread: InternalThread): CodexStorageThread {
  return {
    id: thread.id,
    parentThreadId: thread.parentThreadId,
    name: thread.name,
    agentNickname: thread.agentNickname,
    agentRole: thread.agentRole,
    agentPath: thread.agentPath,
    subagentType: thread.subagentType,
    workspaceName: thread.workspaceName,
    archived: thread.archived,
    kind: thread.kind,
    sizeBytes: thread.sizeBytes,
    descendantCount: thread.descendantCount,
    descendantBytes: thread.descendantBytes,
    updatedAt: thread.updatedAt,
    protected: thread.protected,
    snapshotAvailable: thread.snapshotAvailable,
  };
}

function discoveryCandidate(discovery: CodexCliDiscoveryResult): CodexCliCandidate {
  if (discovery.status === "found") return discovery.candidate;
  if (discovery.status === "ambiguous") {
    throw new CodexStorageCleanerError(
      "codex-cli-ambiguous",
      "More than one Codex CLI installation was found",
    );
  }
  throw new CodexStorageCleanerError("codex-cli-not-found", "Codex CLI was not found");
}

async function fileSha256(target: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(target, { highWaterMark: COPY_BUFFER_BYTES })) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

async function directoryBytes(directory: string): Promise<number> {
  let total = 0;
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop()!;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch (error) {
      if (errnoCode(error) === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(target);
      else if (entry.isFile()) total += (await fs.stat(target)).size;
    }
  }
  return total;
}

async function readFirstJsonRecord(target: string): Promise<Record<string, unknown> | null> {
  const handle = await fs.open(target, "r");
  try {
    const buffer = Buffer.allocUnsafe(MAX_FIRST_RECORD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const newline = buffer.subarray(0, bytesRead).indexOf(0x0a);
    if (newline < 0 && bytesRead === buffer.length) return null;
    const source = buffer.subarray(0, newline < 0 ? bytesRead : newline).toString("utf8");
    const parsed = JSON.parse(source) as unknown;
    return record(parsed);
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

function metadataFromRecord(value: Record<string, unknown> | null): {
  readonly id: string | null;
  readonly cwd: string | null;
  readonly parentThreadId: string | null;
  readonly sourceIsSubagent: boolean;
  readonly agentNickname: string | null;
  readonly agentRole: string | null;
  readonly agentPath: string | null;
  readonly subagentType: CodexStorageSubagentType | null;
} {
  const payload = value?.["type"] === "session_meta" ? record(value["payload"]) : null;
  const source = payload?.["source"];
  const subagent = subagentMetadata(source);
  return {
    id: nonEmptyString(payload?.["id"]) ?? nonEmptyString(payload?.["session_id"]),
    cwd: nonEmptyString(payload?.["cwd"]),
    parentThreadId: nonEmptyString(payload?.["parent_thread_id"]) ?? subagent.parentThreadId,
    sourceIsSubagent: subagent.isSubagent,
    agentNickname:
      boundedMetadataString(payload?.["agent_nickname"] ?? payload?.["agentNickname"]) ??
      subagent.agentNickname,
    agentRole:
      boundedMetadataString(payload?.["agent_role"] ?? payload?.["agentRole"]) ??
      subagent.agentRole,
    agentPath:
      boundedMetadataString(payload?.["agent_path"] ?? payload?.["agentPath"]) ??
      subagent.agentPath,
    subagentType: subagent.type,
  };
}

function parseCleanupManifest(source: string): CleanupManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch {
    return null;
  }
  const item = record(value);
  if (
    item === null ||
    item["schemaVersion"] !== CLEANUP_MANIFEST_VERSION ||
    item["kind"] !== CLEANUP_MANIFEST_KIND ||
    nonEmptyString(item["backupId"]) === null ||
    nonEmptyString(item["createdAt"]) === null ||
    nonEmptyString(item["codexHomeFingerprint"]) === null ||
    !Array.isArray(item["entries"])
  ) {
    return null;
  }
  const entries: CleanupManifestEntry[] = [];
  for (const raw of item["entries"]) {
    const entry = record(raw);
    const threadId = nonEmptyString(entry?.["threadId"]);
    const sourceRelativePath = nonEmptyString(entry?.["sourceRelativePath"]);
    const backupRelativePath = nonEmptyString(entry?.["backupRelativePath"]);
    const sha256 = nonEmptyString(entry?.["sha256"]);
    const size = entry?.["size"];
    if (
      threadId === null ||
      sourceRelativePath === null ||
      backupRelativePath === null ||
      sha256 === null ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 0
    ) {
      return null;
    }
    entries.push({ threadId, sourceRelativePath, backupRelativePath, sha256, size });
  }
  return {
    schemaVersion: 1,
    kind: CLEANUP_MANIFEST_KIND,
    backupId: item["backupId"] as string,
    createdAt: item["createdAt"] as string,
    codexHomeFingerprint: item["codexHomeFingerprint"] as string,
    entries,
  };
}

function parseBackupIndex(source: string): BackupIndex {
  try {
    const item = record(JSON.parse(source) as unknown);
    if (item?.["schemaVersion"] !== BACKUP_INDEX_VERSION || !Array.isArray(item["entries"])) {
      return { schemaVersion: 1, entries: [] };
    }
    const entries = item["entries"].flatMap((value): BackupIndexEntry[] => {
      const entry = record(value);
      const backupId = nonEmptyString(entry?.["backupId"]);
      const directory = nonEmptyString(entry?.["directory"]);
      return backupId === null || directory === null ? [] : [{ backupId, directory }];
    });
    return { schemaVersion: 1, entries };
  } catch {
    return { schemaVersion: 1, entries: [] };
  }
}

function parseProviderRetagManifest(source: string): {
  readonly backupId: string;
  readonly createdAt: string;
  readonly itemCount: number;
} | null {
  try {
    const value = record(JSON.parse(source) as unknown);
    const backupId = nonEmptyString(value?.["backupId"]);
    const createdAt = nonEmptyString(value?.["createdAt"]);
    const entries = value?.["entries"];
    if (
      value?.["schemaVersion"] !== 1 ||
      value?.["kind"] !== PROVIDER_RETAG_MANIFEST_KIND ||
      backupId === null ||
      createdAt === null ||
      !Number.isFinite(Date.parse(createdAt)) ||
      !BACKUP_ID_PATTERN.test(backupId) ||
      !Array.isArray(entries) ||
      entries.length > MAX_ROLLOUT_FILES + 16
    ) {
      return null;
    }
    return { backupId, createdAt, itemCount: entries.length };
  } catch {
    return null;
  }
}

function configBackupFileName(backupId: string): string | null {
  if (!backupId.startsWith(CONFIG_BACKUP_ID_PREFIX)) return null;
  const fileName = backupId.slice(CONFIG_BACKUP_ID_PREFIX.length);
  return CONFIG_BACKUP_FILE_PATTERN.test(fileName) ? fileName : null;
}

export class CodexStorageCleanerService {
  readonly #codexHome: string;
  readonly #applicationDataDirectory: string;
  readonly #platform: NodeJS.Platform;
  readonly #pathApi: typeof path.posix;
  readonly #discover: () => CodexCliDiscoveryResult;
  readonly #leaseManager: ConfigurationMutationLeaseManager;
  readonly #now: () => Date;
  readonly #randomId: () => string;
  readonly #defaultBackupRoot: string;
  readonly #backupIndexPath: string;
  readonly #integrationBackupDirectory: string;
  readonly #discardProviderRetagBackup: (() => Promise<boolean>) | undefined;
  readonly #providerRetagBackupDeletable: (() => Promise<boolean>) | undefined;

  public constructor(options: CodexStorageCleanerServiceOptions) {
    this.#pathApi = pathApiFor(options.platform);
    this.#codexHome = this.#pathApi.normalize(options.codexHome);
    this.#applicationDataDirectory = this.#pathApi.normalize(options.applicationDataDirectory);
    this.#platform = options.platform;
    this.#discover = options.discover;
    this.#leaseManager = options.leaseManager;
    this.#now = options.now ?? (() => new Date());
    this.#randomId = options.randomId ?? randomUUID;
    this.#discardProviderRetagBackup = options.discardProviderRetagBackup;
    this.#providerRetagBackupDeletable = options.providerRetagBackupDeletable;
    this.#defaultBackupRoot = this.#pathApi.join(
      this.#applicationDataDirectory,
      "backups",
      "storage-cleaner",
    );
    this.#backupIndexPath = this.#pathApi.join(this.#defaultBackupRoot, "backup-index.json");
    this.#integrationBackupDirectory = this.#pathApi.join(
      this.#applicationDataDirectory,
      "integration",
      "backups",
    );
  }

  public async inventory(): Promise<CodexStorageInventory> {
    const [apiInventory, rolloutFiles, backups] = await Promise.all([
      this.#readAppServerInventory(),
      this.#scanRollouts(),
      this.listBackups(),
    ]);
    const { files: fileById, conflicts } = this.#rolloutFilesById(rolloutFiles);
    const threadsById = new Map<string, InternalThread>();
    for (const entry of [...apiInventory.active, ...apiInventory.archived]) {
      const archived = apiInventory.archivedIds.has(entry.id);
      const file = fileById.get(entry.id);
      const apiSubagent = subagentMetadata(entry.source);
      const parentThreadId = entry.parentThreadId ?? file?.parentThreadId ?? null;
      const kind = conflicts.has(entry.id)
        ? "unknown"
        : classifyThread(
            parentThreadId,
            apiSubagent.isSubagent || file?.sourceIsSubagent === true,
            true,
          );
      const cwd = entry.cwd || file?.cwd || "";
      threadsById.set(entry.id, {
        id: entry.id,
        parentThreadId,
        name: entry.name,
        agentNickname:
          entry.agentNickname ?? apiSubagent.agentNickname ?? file?.agentNickname ?? null,
        agentRole: entry.agentRole ?? apiSubagent.agentRole ?? file?.agentRole ?? null,
        agentPath: apiSubagent.agentPath ?? file?.agentPath ?? null,
        subagentType: apiSubagent.type ?? file?.subagentType ?? null,
        workspaceName: this.#workspaceName(cwd),
        archived,
        kind,
        sizeBytes: file?.size ?? 0,
        descendantCount: 0,
        descendantBytes: 0,
        updatedAt: safeTimestamp(
          entry.updatedAt > 0 ? entry.updatedAt * 1_000 : (file?.updatedAt ?? 0),
        ),
        protected: !archived && kind === "root",
        snapshotAvailable: file !== undefined && !conflicts.has(entry.id),
        absolutePath: file?.absolutePath ?? null,
        relativePath: file?.relativePath ?? null,
      });
      fileById.delete(entry.id);
    }
    for (const file of fileById.values()) {
      const kind = conflicts.has(file.id)
        ? "unknown"
        : classifyThread(file.parentThreadId, file.sourceIsSubagent, file.metadataTrusted);
      threadsById.set(file.id, {
        id: file.id,
        parentThreadId: file.parentThreadId,
        name: null,
        agentNickname: file.agentNickname,
        agentRole: file.agentRole,
        agentPath: file.agentPath,
        subagentType: file.subagentType,
        workspaceName: this.#workspaceName(file.cwd ?? ""),
        archived: file.archived,
        kind,
        sizeBytes: file.size,
        descendantCount: 0,
        descendantBytes: 0,
        updatedAt: safeTimestamp(file.updatedAt),
        protected: !file.archived && kind === "root",
        snapshotAvailable: !conflicts.has(file.id),
        absolutePath: file.absolutePath,
        relativePath: file.relativePath,
      });
    }
    const threads = this.#withDescendantTotals([...threadsById.values()]);
    const activeRoots = this.#summary(
      threads.filter((item) => !item.archived && item.kind === "root"),
    );
    const subagents = this.#summary(threads.filter((item) => item.kind === "subagent"));
    const archived = this.#summary(threads.filter((item) => item.archived));
    const unknown = this.#summary(threads.filter((item) => item.kind === "unknown"));
    const historyBytes = threads.reduce((total, item) => total + item.sizeBytes, 0);
    const backupBytes = backups.reduce((total, item) => total + item.bytes, 0);
    const reclaimable = new Set(
      threads.filter((item) => item.kind === "subagent" || item.archived).map((item) => item.id),
    );
    return {
      scannedAt: this.#now().toISOString(),
      defaultBackupLocationPath: this.#defaultBackupRoot,
      threads: threads.map(publicThread),
      activeRoots,
      subagents,
      archived,
      unknown,
      historyBytes,
      backupBytes,
      reclaimableBytes: threads
        .filter((item) => reclaimable.has(item.id))
        .reduce((total, item) => total + item.sizeBytes, 0),
      backups,
    };
  }

  public async preview(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectory?: string;
  }): Promise<CodexStorageCleanupPreview> {
    const threads = await this.#internalInventory();
    const preview = this.#previewFromThreads(threads, input);
    if (
      input.backupMode === "recovery-snapshot" &&
      input.backupDirectory !== undefined &&
      (await this.#isDifferentVolume(input.backupDirectory))
    ) {
      return { ...preview, immediateReclaimBytes: preview.bytes };
    }
    return preview;
  }

  public async cleanup(options: CodexStorageCleanupOptions): Promise<CodexStorageCleanupResult> {
    if (options.confirmed !== true) {
      throw new CodexStorageCleanerError(
        "confirmation-required",
        "Storage cleanup requires explicit confirmation",
      );
    }
    if (options.backupMode === "none" && options.confirmedWithoutBackup !== true) {
      throw new CodexStorageCleanerError(
        "confirmation-required",
        "Cleanup without a recovery snapshot requires a second confirmation",
      );
    }
    const lease = await this.#leaseManager.acquire({
      operation: "storage-cleanup",
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    let client: CodexAppServerClient | null = null;
    try {
      await lease.assertOwned();
      const threads = await this.#internalInventory();
      const preview = this.#previewFromThreads(threads, options);
      if (preview.itemCount === 0) {
        throw new CodexStorageCleanerError("invalid-selection", "No deletable chats were selected");
      }
      const byId = new Map(threads.map((thread) => [thread.id, thread]));
      const selected = preview.selectedThreadIds.map((id) => byId.get(id)!);
      let backupId: string | null = null;
      if (options.backupMode === "recovery-snapshot") {
        if (selected.some((thread) => !thread.snapshotAvailable)) {
          throw new CodexStorageCleanerError(
            "invalid-selection",
            "Some selected chats cannot be included in a recovery snapshot",
          );
        }
        backupId = await this.#createBackup(selected, options.backupDirectory, options.signal);
      }

      client = await this.#openClient();
      const loaded = await client.listLoadedThreadIds();
      if (preview.selectedThreadIds.some((id) => loaded.has(id))) {
        throw new CodexStorageCleanerError(
          "invalid-selection",
          "A selected chat is still loaded by Codex",
        );
      }
      const failedThreadIds: string[] = [];
      const selectedIds = new Set(preview.selectedThreadIds);
      const deletionOrder = [...preview.selectedThreadIds].sort(
        (left, right) =>
          this.#selectedDepth(right, byId, selectedIds) -
          this.#selectedDepth(left, byId, selectedIds),
      );
      for (const id of deletionOrder) {
        await lease.assertOwned();
        try {
          await client.deleteThread(id);
        } catch {
          failedThreadIds.push(id);
        }
      }
      await client.refreshThreadIndex();
      const remaining = await this.#scanRollouts();
      const remainingIds = new Set(remaining.map((item) => item.id));
      const verifiedDeleted = preview.selectedThreadIds.filter((id) => !remainingIds.has(id));
      for (const id of preview.selectedThreadIds) {
        if (remainingIds.has(id) && !failedThreadIds.includes(id)) failedThreadIds.push(id);
      }
      return {
        backupId,
        deletedCount: verifiedDeleted.length,
        deletedBytes: selected
          .filter((thread) => !remainingIds.has(thread.id))
          .reduce((total, thread) => total + thread.sizeBytes, 0),
        failedThreadIds,
      };
    } finally {
      await client?.close().catch(() => undefined);
      await lease.release();
    }
  }

  public async listBackups(): Promise<readonly CodexStorageBackup[]> {
    const index = await this.#readBackupIndex();
    const result: CodexStorageBackup[] = [];
    for (const entry of index.entries) {
      const manifest = await this.#readManifest(entry.directory);
      if (manifest === null || manifest.backupId !== entry.backupId) {
        result.push({
          id: entry.backupId,
          kind: "cleanup-recovery",
          createdAt: new Date(0).toISOString(),
          bytes: 0,
          itemCount: 0,
          locationPath: entry.directory,
          available: false,
          restorable: false,
          deletable: false,
        });
        continue;
      }
      result.push({
        id: entry.backupId,
        kind: "cleanup-recovery",
        createdAt: manifest.createdAt,
        bytes: manifest.entries.reduce((total, item) => total + item.size, 0),
        itemCount: manifest.entries.length,
        locationPath: entry.directory,
        available: true,
        restorable: true,
        deletable: true,
      });
    }
    const providerRoot = this.#pathApi.join(
      this.#codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
    );
    const providerBytes = await directoryBytes(providerRoot).catch(() => 0);
    if (providerBytes > 0) {
      const latest = await this.#latestProviderRetagBackup(providerRoot);
      let deletable = latest !== null && this.#discardProviderRetagBackup !== undefined;
      if (deletable && this.#providerRetagBackupDeletable !== undefined) {
        try {
          deletable = await this.#providerRetagBackupDeletable();
        } catch {
          deletable = false;
        }
      }
      const deletionBlocked =
        latest !== null && this.#providerRetagBackupDeletable !== undefined && !deletable;
      result.push({
        id: "provider-retag",
        kind: "provider-retag",
        createdAt: latest?.createdAt ?? safeTimestamp((await fs.stat(providerRoot)).mtimeMs),
        bytes: providerBytes,
        itemCount: latest?.itemCount ?? 0,
        locationPath: latest?.directory ?? providerRoot,
        available: latest !== null,
        restorable: false,
        deletable,
        ...(deletionBlocked ? { deleteBlockedReason: "active-operation" as const } : {}),
      });
    }
    result.push(...(await this.#listIntegrationConfigBackups()));
    return result.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  public async restoreBackup(
    backupId: string,
    confirmed: true,
    signal?: AbortSignal,
  ): Promise<CodexStorageRestoreResult> {
    if (confirmed !== true) {
      throw new CodexStorageCleanerError(
        "confirmation-required",
        "Backup restore requires explicit confirmation",
      );
    }
    const lease = await this.#leaseManager.acquire({
      operation: "storage-restore",
      ...(signal === undefined ? {} : { signal }),
    });
    let client: CodexAppServerClient | null = null;
    try {
      const located = await this.#findBackup(backupId);
      let restoredCount = 0;
      let alreadyPresentCount = 0;
      for (const entry of located.manifest.entries) {
        await lease.assertOwned();
        const source = this.#safeBackupEntryPath(located.directory, entry.backupRelativePath);
        const target = this.#safeCodexEntryPath(entry.sourceRelativePath);
        await this.#assertRegularFile(source);
        await this.#assertSafePathComponents(target, this.#codexHome);
        if ((await fileSha256(source)) !== entry.sha256) {
          throw new CodexStorageCleanerError(
            "verification-failed",
            "Recovery snapshot verification failed",
          );
        }
        try {
          const existingHash = await fileSha256(target);
          if (existingHash === entry.sha256) {
            alreadyPresentCount += 1;
            continue;
          }
          throw new CodexStorageCleanerError(
            "backup-conflict",
            "A different chat file already exists at a restore destination",
          );
        } catch (error) {
          if (error instanceof CodexStorageCleanerError || errnoCode(error) !== "ENOENT")
            throw error;
        }
        await ensurePrivateDirectory(this.#pathApi.dirname(target), { platform: this.#platform });
        const temporary = `${target}.codex-switcher-restore-${this.#randomId()}`;
        await withFileOperationRetry(() =>
          fs.copyFile(source, temporary, fsConstants.COPYFILE_FICLONE),
        );
        if ((await fileSha256(temporary)) !== entry.sha256) {
          await fs.unlink(temporary).catch(() => undefined);
          throw new CodexStorageCleanerError(
            "verification-failed",
            "Restored chat verification failed",
          );
        }
        await withFileOperationRetry(() => fs.rename(temporary, target));
        restoredCount += 1;
      }
      client = await this.#openClient();
      await client.refreshThreadIndex();
      return { backupId, restoredCount, alreadyPresentCount };
    } finally {
      await client?.close().catch(() => undefined);
      await lease.release();
    }
  }

  public async deleteBackup(backupId: string, confirmed: true): Promise<void> {
    if (confirmed !== true) {
      throw new CodexStorageCleanerError(
        "confirmation-required",
        "Backup deletion requires explicit confirmation",
      );
    }
    if (backupId === "provider-retag") {
      if (
        this.#discardProviderRetagBackup === undefined ||
        !(await this.#discardProviderRetagBackup())
      ) {
        throw new CodexStorageCleanerError(
          "backup-missing",
          "The chat visibility rollback snapshot was not found",
        );
      }
      return;
    }
    const configFileName = configBackupFileName(backupId);
    if (configFileName !== null) {
      const lease = await this.#leaseManager.acquire({ operation: "storage-backup-delete" });
      try {
        await lease.assertOwned();
        const target = this.#pathApi.join(this.#integrationBackupDirectory, configFileName);
        if ((await this.#readIntegrationConfigBackup(target, configFileName)) === null) {
          throw new CodexStorageCleanerError(
            "backup-missing",
            "The integration configuration backup was not found",
          );
        }
        await withFileOperationRetry(() => fs.unlink(target));
      } finally {
        await lease.release();
      }
      return;
    }
    const lease = await this.#leaseManager.acquire({ operation: "storage-backup-delete" });
    try {
      await lease.assertOwned();
      const located = await this.#findBackup(backupId);
      await fs.rm(located.directory, { recursive: true, force: false });
      const index = await this.#readBackupIndex();
      await this.#writeBackupIndex({
        schemaVersion: 1,
        entries: index.entries.filter((entry) => entry.backupId !== backupId),
      });
    } finally {
      await lease.release();
    }
  }

  async #readAppServerInventory(): Promise<{
    readonly active: readonly CodexStoredThread[];
    readonly archived: readonly CodexStoredThread[];
    readonly archivedIds: ReadonlySet<string>;
  }> {
    const client = await this.#openClient();
    try {
      const [active, archived] = await Promise.all([
        client.listThreads(false),
        client.listThreads(true),
      ]);
      return { active, archived, archivedIds: new Set(archived.map((item) => item.id)) };
    } finally {
      await client.close();
    }
  }

  async #openClient(): Promise<CodexAppServerClient> {
    const client = new CodexAppServerClient({
      candidate: discoveryCandidate(this.#discover()),
      codexHome: this.#codexHome,
    });
    await client.start();
    return client;
  }

  async #internalInventory(): Promise<readonly InternalThread[]> {
    const [apiInventory, rolloutFiles] = await Promise.all([
      this.#readAppServerInventory(),
      this.#scanRollouts(),
    ]);
    const { files, conflicts } = this.#rolloutFilesById(rolloutFiles);
    const result: InternalThread[] = [];
    for (const entry of [...apiInventory.active, ...apiInventory.archived]) {
      const file = files.get(entry.id);
      const archived = apiInventory.archivedIds.has(entry.id);
      const apiSubagent = subagentMetadata(entry.source);
      const parentThreadId = entry.parentThreadId ?? file?.parentThreadId ?? null;
      const kind = conflicts.has(entry.id)
        ? "unknown"
        : classifyThread(
            parentThreadId,
            apiSubagent.isSubagent || file?.sourceIsSubagent === true,
            true,
          );
      result.push({
        id: entry.id,
        parentThreadId,
        name: entry.name,
        agentNickname:
          entry.agentNickname ?? apiSubagent.agentNickname ?? file?.agentNickname ?? null,
        agentRole: entry.agentRole ?? apiSubagent.agentRole ?? file?.agentRole ?? null,
        agentPath: apiSubagent.agentPath ?? file?.agentPath ?? null,
        subagentType: apiSubagent.type ?? file?.subagentType ?? null,
        workspaceName: this.#workspaceName(entry.cwd || file?.cwd || ""),
        archived,
        kind,
        sizeBytes: file?.size ?? 0,
        descendantCount: 0,
        descendantBytes: 0,
        updatedAt: safeTimestamp((entry.updatedAt || 0) * 1_000),
        protected: !archived && kind === "root",
        snapshotAvailable: file !== undefined && !conflicts.has(entry.id),
        absolutePath: file?.absolutePath ?? null,
        relativePath: file?.relativePath ?? null,
      });
      files.delete(entry.id);
    }
    for (const file of files.values()) {
      const kind = conflicts.has(file.id)
        ? "unknown"
        : classifyThread(file.parentThreadId, file.sourceIsSubagent, file.metadataTrusted);
      result.push({
        id: file.id,
        parentThreadId: file.parentThreadId,
        name: null,
        agentNickname: file.agentNickname,
        agentRole: file.agentRole,
        agentPath: file.agentPath,
        subagentType: file.subagentType,
        workspaceName: this.#workspaceName(file.cwd ?? ""),
        archived: file.archived,
        kind,
        sizeBytes: file.size,
        descendantCount: 0,
        descendantBytes: 0,
        updatedAt: safeTimestamp(file.updatedAt),
        protected: !file.archived && kind === "root",
        snapshotAvailable: !conflicts.has(file.id),
        absolutePath: file.absolutePath,
        relativePath: file.relativePath,
      });
    }
    return this.#withDescendantTotals(result);
  }

  #previewFromThreads(
    threads: readonly InternalThread[],
    input: {
      readonly preset?: CodexStorageCleanupPreset;
      readonly threadIds?: readonly string[];
      readonly backupMode: CodexStorageBackupMode;
    },
  ): CodexStorageCleanupPreview {
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    const children = new Map<string, InternalThread[]>();
    for (const thread of threads) {
      if (thread.parentThreadId === null) continue;
      const group = children.get(thread.parentThreadId) ?? [];
      group.push(thread);
      children.set(thread.parentThreadId, group);
    }
    const requested = new Set<string>();
    if (input.preset !== undefined) {
      for (const thread of threads) {
        if (
          (input.preset === "subagents" && thread.kind === "subagent") ||
          (input.preset === "archived" && thread.archived) ||
          (input.preset === "subagents-and-archived" &&
            (thread.kind === "subagent" || thread.archived))
        ) {
          requested.add(thread.id);
        }
      }
    }
    for (const id of input.threadIds ?? []) requested.add(id);
    let unknownExcludedCount = [...requested].filter(
      (id) => byId.get(id)?.kind === "unknown",
    ).length;
    const selected = new Set<string>();
    for (const id of requested) {
      const thread = byId.get(id);
      if (thread === undefined || thread.protected || thread.kind === "unknown") continue;
      const closure = this.#deletableClosure(id, byId, children);
      if (closure === null) {
        unknownExcludedCount += 1;
        continue;
      }
      for (const closureId of closure) selected.add(closureId);
    }
    const deleteRootIds = [...selected].filter((id) => {
      let parent = byId.get(id)?.parentThreadId ?? null;
      const visited = new Set<string>();
      while (parent !== null && !visited.has(parent)) {
        if (selected.has(parent)) return false;
        visited.add(parent);
        parent = byId.get(parent)?.parentThreadId ?? null;
      }
      return true;
    });
    const bytes = [...selected].reduce((total, id) => total + (byId.get(id)?.sizeBytes ?? 0), 0);
    return {
      selectedThreadIds: [...selected],
      deleteRootIds,
      itemCount: selected.size,
      bytes,
      backupBytes: input.backupMode === "recovery-snapshot" ? bytes : 0,
      immediateReclaimBytes: input.backupMode === "recovery-snapshot" ? 0 : bytes,
      unknownExcludedCount,
    };
  }

  #deletableClosure(
    rootId: string,
    threads: ReadonlyMap<string, InternalThread>,
    children: ReadonlyMap<string, readonly InternalThread[]>,
    visiting = new Set<string>(),
  ): ReadonlySet<string> | null {
    if (visiting.has(rootId)) return null;
    const root = threads.get(rootId);
    if (root === undefined || root.protected || root.kind === "unknown") return null;
    const nextVisiting = new Set(visiting).add(rootId);
    const result = new Set([rootId]);
    for (const child of children.get(rootId) ?? []) {
      const nested = this.#deletableClosure(child.id, threads, children, nextVisiting);
      if (nested === null) return null;
      for (const id of nested) result.add(id);
    }
    return result;
  }

  #withDescendantTotals(threads: readonly InternalThread[]): readonly InternalThread[] {
    const children = new Map<string, InternalThread[]>();
    for (const thread of threads) {
      if (thread.parentThreadId === null) continue;
      const entries = children.get(thread.parentThreadId) ?? [];
      entries.push(thread);
      children.set(thread.parentThreadId, entries);
    }
    const totals = (id: string, visited = new Set<string>()): { count: number; bytes: number } => {
      if (visited.has(id)) return { count: 0, bytes: 0 };
      const nextVisited = new Set(visited).add(id);
      let count = 0;
      let bytes = 0;
      for (const child of children.get(id) ?? []) {
        count += 1;
        bytes += child.sizeBytes;
        const nested = totals(child.id, nextVisited);
        count += nested.count;
        bytes += nested.bytes;
      }
      return { count, bytes };
    };
    return threads.map((thread) => {
      const descendant = totals(thread.id);
      return {
        ...thread,
        descendantCount: descendant.count,
        descendantBytes: descendant.bytes,
      };
    });
  }

  #rolloutFilesById(rollouts: readonly RolloutFile[]): {
    readonly files: Map<string, RolloutFile>;
    readonly conflicts: ReadonlySet<string>;
  } {
    const files = new Map<string, RolloutFile>();
    const conflicts = new Set<string>();
    for (const rollout of rollouts) {
      const existing = files.get(rollout.id);
      if (existing === undefined) {
        files.set(rollout.id, rollout);
        continue;
      }
      conflicts.add(rollout.id);
      files.set(rollout.id, {
        ...existing,
        size: existing.size + rollout.size,
        updatedAt: Math.max(existing.updatedAt, rollout.updatedAt),
      });
    }
    return { files, conflicts };
  }

  async #scanRollouts(): Promise<readonly RolloutFile[]> {
    const roots = [
      { directory: this.#pathApi.join(this.#codexHome, "sessions"), archived: false },
      { directory: this.#pathApi.join(this.#codexHome, "archived_sessions"), archived: true },
    ];
    const result: RolloutFile[] = [];
    for (const root of roots) {
      const pending = [root.directory];
      while (pending.length > 0) {
        const directory = pending.pop()!;
        let entries: Dirent[];
        try {
          entries = await fs.readdir(directory, { withFileTypes: true });
        } catch (error) {
          if (errnoCode(error) === "ENOENT") continue;
          throw error;
        }
        for (const entry of entries) {
          const target = this.#pathApi.join(directory, entry.name);
          if (entry.isDirectory()) {
            pending.push(target);
            continue;
          }
          if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
          if (result.length >= MAX_ROLLOUT_FILES) {
            throw new CodexStorageCleanerError(
              "verification-failed",
              "Codex history exceeds the bounded inventory limit",
            );
          }
          const stat = await fs.lstat(target);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          const metadata = metadataFromRecord(await readFirstJsonRecord(target));
          const relativePath = this.#pathApi.relative(this.#codexHome, target);
          result.push({
            id:
              metadata.id ??
              `unknown-${createHash("sha256").update(relativePath).digest("hex").slice(0, 32)}`,
            absolutePath: target,
            relativePath,
            archived: root.archived,
            size: stat.size,
            updatedAt: stat.mtimeMs,
            parentThreadId: metadata.parentThreadId,
            sourceIsSubagent: metadata.sourceIsSubagent,
            agentNickname: metadata.agentNickname,
            agentRole: metadata.agentRole,
            agentPath: metadata.agentPath,
            subagentType: metadata.subagentType,
            cwd: metadata.cwd,
            metadataTrusted: metadata.id !== null,
          });
        }
      }
    }
    return result;
  }

  async #createBackup(
    threads: readonly InternalThread[],
    selectedRoot: string | undefined,
    signal?: AbortSignal,
  ): Promise<string> {
    const root =
      selectedRoot === undefined ? this.#defaultBackupRoot : this.#validateBackupRoot(selectedRoot);
    await ensurePrivateDirectory(root, { platform: this.#platform, ...(signal ? { signal } : {}) });
    const requiredBytes = threads.reduce((total, thread) => total + thread.sizeBytes, 0);
    const space = await fs.statfs(root);
    if (Number(space.bavail) * Number(space.bsize) < requiredBytes) {
      throw new CodexStorageCleanerError(
        "backup-space-insufficient",
        "The recovery snapshot location does not have enough free space",
      );
    }
    const backupId = `${this.#now().toISOString().replace(/[:.]/gu, "-")}-${this.#randomId()}`;
    const directory = this.#pathApi.join(root, "codex-switcher-cleanup", backupId);
    const filesDirectory = this.#pathApi.join(directory, "files");
    await ensurePrivateDirectory(filesDirectory, {
      platform: this.#platform,
      ...(signal ? { signal } : {}),
    });
    const entries: CleanupManifestEntry[] = [];
    try {
      for (const thread of threads) {
        if (signal?.aborted === true) throw signal.reason;
        if (thread.absolutePath === null || thread.relativePath === null) {
          throw new CodexStorageCleanerError(
            "invalid-selection",
            "A selected chat has no recoverable rollout file",
          );
        }
        const backupRelativePath = this.#pathApi.join("files", thread.relativePath);
        const destination = this.#safeBackupEntryPath(directory, backupRelativePath);
        await this.#assertSafePathComponents(destination, directory);
        await ensurePrivateDirectory(this.#pathApi.dirname(destination), {
          platform: this.#platform,
          ...(signal ? { signal } : {}),
        });
        await withFileOperationRetry(() =>
          fs.copyFile(thread.absolutePath!, destination, fsConstants.COPYFILE_FICLONE),
        );
        const sha256 = await fileSha256(destination);
        if (sha256 !== (await fileSha256(thread.absolutePath))) {
          throw new CodexStorageCleanerError(
            "verification-failed",
            "Recovery snapshot did not match its source",
          );
        }
        entries.push({
          threadId: thread.id,
          sourceRelativePath: thread.relativePath,
          backupRelativePath,
          size: thread.sizeBytes,
          sha256,
        });
      }
      const manifest: CleanupManifest = {
        schemaVersion: 1,
        kind: CLEANUP_MANIFEST_KIND,
        backupId,
        createdAt: this.#now().toISOString(),
        codexHomeFingerprint: createHash("sha256")
          .update(normalizedIdentity(this.#codexHome, this.#platform))
          .digest("hex"),
        entries,
      };
      await atomicWriteFile(
        this.#pathApi.join(directory, "manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
        { platform: this.#platform, ...(signal ? { signal } : {}) },
      );
      const index = await this.#readBackupIndex();
      await this.#writeBackupIndex({
        schemaVersion: 1,
        entries: [
          ...index.entries.filter((entry) => entry.backupId !== backupId),
          { backupId, directory },
        ],
      });
      return backupId;
    } catch (error) {
      await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  #validateBackupRoot(candidate: string): string {
    const normalized = this.#pathApi.normalize(candidate);
    if (
      candidate.includes("\0") ||
      !this.#pathApi.isAbsolute(normalized) ||
      normalized === this.#pathApi.parse(normalized).root ||
      normalizedIdentity(normalized, this.#platform) ===
        normalizedIdentity(this.#codexHome, this.#platform) ||
      isWithin(this.#codexHome, normalized, this.#pathApi)
    ) {
      throw new CodexStorageCleanerError(
        "unsafe-path",
        "Recovery snapshots cannot be stored inside CODEX_HOME",
      );
    }
    return normalized;
  }

  async #isDifferentVolume(candidate: string): Promise<boolean> {
    const root = this.#validateBackupRoot(candidate);
    try {
      const [codexStat, backupStat] = await Promise.all([fs.stat(this.#codexHome), fs.stat(root)]);
      return codexStat.dev !== backupStat.dev;
    } catch {
      return false;
    }
  }

  #safeBackupEntryPath(directory: string, relativePath: string): string {
    const target = this.#pathApi.resolve(directory, relativePath);
    if (!isWithin(directory, target, this.#pathApi)) {
      throw new CodexStorageCleanerError("unsafe-path", "Backup entry escapes its directory");
    }
    return target;
  }

  #safeCodexEntryPath(relativePath: string): string {
    const target = this.#pathApi.resolve(this.#codexHome, relativePath);
    if (!isWithin(this.#codexHome, target, this.#pathApi)) {
      throw new CodexStorageCleanerError("unsafe-path", "Chat entry escapes CODEX_HOME");
    }
    const sessions = this.#pathApi.join(this.#codexHome, "sessions");
    const archived = this.#pathApi.join(this.#codexHome, "archived_sessions");
    if (!isWithin(sessions, target, this.#pathApi) && !isWithin(archived, target, this.#pathApi)) {
      throw new CodexStorageCleanerError(
        "unsafe-path",
        "Chat entry is outside a supported history directory",
      );
    }
    return target;
  }

  async #assertRegularFile(target: string): Promise<void> {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new CodexStorageCleanerError(
        "unsafe-path",
        "Recovery snapshot entry is not a regular file",
      );
    }
  }

  async #assertSafePathComponents(target: string, boundary: string): Promise<void> {
    const relative = this.#pathApi.relative(boundary, target);
    let current = boundary;
    for (const component of relative.split(this.#pathApi.sep).slice(0, -1)) {
      if (component.length === 0) continue;
      current = this.#pathApi.join(current, component);
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new CodexStorageCleanerError(
            "unsafe-path",
            "A recovery path contains an unsafe directory",
          );
        }
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") throw error;
      }
    }
  }

  async #latestProviderRetagBackup(providerRoot: string): Promise<{
    readonly directory: string;
    readonly createdAt: string;
    readonly itemCount: number;
  } | null> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(providerRoot, { withFileTypes: true });
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return null;
      throw error;
    }
    for (const entry of entries
      .filter(
        (candidate) =>
          candidate.isDirectory() &&
          !candidate.isSymbolicLink() &&
          BACKUP_ID_PATTERN.test(candidate.name),
      )
      .sort((left, right) => right.name.localeCompare(left.name))) {
      const directory = this.#pathApi.join(providerRoot, entry.name);
      try {
        const stat = await fs.lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        const manifest = parseProviderRetagManifest(
          await fs.readFile(this.#pathApi.join(directory, "manifest.json"), "utf8"),
        );
        if (manifest === null || manifest.backupId !== entry.name) continue;
        return {
          directory,
          createdAt: new Date(Date.parse(manifest.createdAt)).toISOString(),
          itemCount: manifest.itemCount,
        };
      } catch {
        continue;
      }
    }
    return null;
  }

  async #listIntegrationConfigBackups(): Promise<readonly CodexStorageBackup[]> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(this.#integrationBackupDirectory, { withFileTypes: true });
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return [];
      throw error;
    }
    const result: CodexStorageBackup[] = [];
    for (const entry of entries) {
      const parsed = CONFIG_BACKUP_FILE_PATTERN.exec(entry.name);
      if (parsed === null || !entry.isFile() || entry.isSymbolicLink()) {
        continue;
      }
      const target = this.#pathApi.join(this.#integrationBackupDirectory, entry.name);
      const backup = await this.#readIntegrationConfigBackup(target, entry.name);
      if (backup === null) continue;
      let stat: Awaited<ReturnType<typeof fs.lstat>>;
      try {
        stat = await fs.lstat(target);
      } catch (error) {
        if (errnoCode(error) === "ENOENT") continue;
        throw error;
      }
      result.push({
        id: `${CONFIG_BACKUP_ID_PREFIX}${entry.name}`,
        kind: "integration-config",
        createdAt: safeTimestamp(backup.createdAt),
        bytes: stat.size,
        itemCount: 1,
        locationPath: target,
        available: true,
        restorable: false,
        deletable: true,
      });
    }
    return result;
  }

  async #readIntegrationConfigBackup(
    target: string,
    expectedFileName: string,
  ): Promise<ReturnType<typeof parseCodexBindingBackup>> {
    if (
      !CONFIG_BACKUP_FILE_PATTERN.test(expectedFileName) ||
      this.#pathApi.basename(target) !== expectedFileName ||
      normalizedIdentity(this.#pathApi.dirname(target), this.#platform) !==
        normalizedIdentity(this.#integrationBackupDirectory, this.#platform)
    ) {
      return null;
    }
    try {
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FIRST_RECORD_BYTES) {
        return null;
      }
      const backup = parseCodexBindingBackup(await fs.readFile(target, "utf8"));
      const expectedConfigPath = this.#pathApi.join(this.#codexHome, "config.toml");
      if (
        backup === null ||
        normalizedIdentity(backup.configPath, this.#platform) !==
          normalizedIdentity(expectedConfigPath, this.#platform)
      ) {
        return null;
      }
      return backup;
    } catch {
      return null;
    }
  }

  async #readManifest(directory: string): Promise<CleanupManifest | null> {
    try {
      return parseCleanupManifest(
        await fs.readFile(this.#pathApi.join(directory, "manifest.json"), "utf8"),
      );
    } catch {
      return null;
    }
  }

  async #findBackup(
    backupId: string,
  ): Promise<{ readonly directory: string; readonly manifest: CleanupManifest }> {
    if (!BACKUP_ID_PATTERN.test(backupId)) {
      throw new CodexStorageCleanerError("backup-missing", "Recovery snapshot was not found");
    }
    const index = await this.#readBackupIndex();
    const entry = index.entries.find((value) => value.backupId === backupId);
    if (entry === undefined) {
      throw new CodexStorageCleanerError("backup-missing", "Recovery snapshot was not found");
    }
    const normalizedDirectory = this.#pathApi.normalize(entry.directory);
    if (
      this.#pathApi.basename(normalizedDirectory) !== backupId ||
      this.#pathApi.basename(this.#pathApi.dirname(normalizedDirectory)) !==
        "codex-switcher-cleanup"
    ) {
      throw new CodexStorageCleanerError(
        "unsafe-path",
        "Recovery snapshot path does not match the managed storage layout",
      );
    }
    const directoryStat = await fs.lstat(normalizedDirectory).catch(() => null);
    if (directoryStat === null || directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      throw new CodexStorageCleanerError(
        "backup-missing",
        "Recovery snapshot directory is unavailable",
      );
    }
    const manifest = await this.#readManifest(normalizedDirectory);
    if (manifest === null || manifest.backupId !== backupId) {
      throw new CodexStorageCleanerError(
        "backup-missing",
        "Recovery snapshot manifest is unavailable",
      );
    }
    const expectedFingerprint = createHash("sha256")
      .update(normalizedIdentity(this.#codexHome, this.#platform))
      .digest("hex");
    if (manifest.codexHomeFingerprint !== expectedFingerprint) {
      throw new CodexStorageCleanerError(
        "backup-conflict",
        "Recovery snapshot belongs to another Codex home",
      );
    }
    return { directory: normalizedDirectory, manifest };
  }

  async #readBackupIndex(): Promise<BackupIndex> {
    try {
      return parseBackupIndex(await fs.readFile(this.#backupIndexPath, "utf8"));
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return { schemaVersion: 1, entries: [] };
      throw error;
    }
  }

  async #writeBackupIndex(index: BackupIndex): Promise<void> {
    await atomicWriteFile(this.#backupIndexPath, `${JSON.stringify(index, null, 2)}\n`, {
      platform: this.#platform,
    });
  }

  #summary(threads: readonly InternalThread[]): CodexStorageCategorySummary {
    return {
      count: threads.length,
      bytes: threads.reduce((total, item) => total + item.sizeBytes, 0),
    };
  }

  #selectedDepth(
    id: string,
    threads: ReadonlyMap<string, InternalThread>,
    selected: ReadonlySet<string>,
  ): number {
    let depth = 0;
    let parent = threads.get(id)?.parentThreadId ?? null;
    const visited = new Set([id]);
    while (parent !== null && selected.has(parent) && !visited.has(parent)) {
      depth += 1;
      visited.add(parent);
      parent = threads.get(parent)?.parentThreadId ?? null;
    }
    return depth;
  }

  #workspaceName(cwd: string): string {
    const name = cwd.length === 0 ? "" : this.#pathApi.basename(cwd);
    return name.length > 0 ? name : "—";
  }
}

export const codexStorageCleanerInternals = {
  classifyThread,
  parseCleanupManifest,
};
