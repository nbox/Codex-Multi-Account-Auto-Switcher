import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, createReadStream, type Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { createZstdDecompress } from "node:zlib";

import {
  atomicWriteFile,
  ensurePrivateDirectory,
  withFileOperationRetry,
} from "@codex-switcher/platform-node";

import { parseCodexBindingBackup } from "../binding/binding-transaction.js";
import type { ConfigurationMutationLeaseManager } from "../binding/mutation-lease.js";
import type { CodexCliCandidate, CodexCliDiscoveryResult } from "../cli/discovery.js";
import { CodexAppServerClient, type CodexStoredThread } from "./app-server-client.js";
import { parseSessionRetagBackupManifest } from "./provider-retag.js";

const CLEANUP_MANIFEST_VERSION = 1;
const CLEANUP_MANIFEST_KIND = "codex-switcher-storage-cleanup";
const BACKUP_INDEX_VERSION = 1;
const MAX_ROLLOUT_FILES = 50_000;
const MAX_FIRST_RECORD_BYTES = 512 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const COPY_BUFFER_BYTES = 1024 * 1024;
const ROLLOUT_SUFFIX = /\.jsonl(?:\.zst)?$/u;
const ROLLOUT_FILE_ID = /([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.jsonl(?:\.zst)?$/iu;
const BACKUP_ID_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONFIG_BACKUP_FILE_PATTERN =
  /^codex-config-(\d{1,16})-([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/iu;
const CONFIG_BACKUP_ID_PREFIX = "integration-config:";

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
  readonly protectionReason?: "main-chat" | "index-unverified" | "related-chat" | "unfinished";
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
  readonly recommendedThreadIds?: readonly string[];
  readonly chatIndexUnavailable?: boolean;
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
  readonly snapshotUnsupportedCount?: number;
}

export interface CodexStorageCleanupOptions {
  readonly onProgress?: (progress: CodexStorageCleanupProgress) => void;
  readonly preset?: CodexStorageCleanupPreset;
  readonly threadIds?: readonly string[];
  readonly backupMode: CodexStorageBackupMode;
  readonly backupDirectory?: string;
  readonly confirmed: true;
  readonly confirmedWithoutBackup?: true;
  readonly expectedThreadIds?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface CodexStorageCleanupProgress {
  readonly stage: "checking" | "snapshot" | "deleting" | "verifying";
  readonly processed: number;
  readonly total: number;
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
  readonly discardProviderRetagBackup?: (backupId: string) => Promise<boolean>;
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
  readonly forkedFromId?: string | null;
  readonly attachedToThreadId?: string | null;
  readonly indexed: boolean;
}

async function forEachBounded<T>(
  items: readonly T[],
  visit: (item: T) => Promise<void>,
): Promise<void> {
  for (let offset = 0; offset < items.length; offset += 4) {
    await Promise.all(items.slice(offset, offset + 4).map(visit));
  }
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
  subagentSource: boolean,
  hasTrustedMetadata: boolean,
): CodexStorageThreadKind {
  if (subagentSource) return "subagent";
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
    ...(thread.protectionReason === undefined ? {} : { protectionReason: thread.protectionReason }),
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

async function syncPath(target: string, mode: "r" | "r+"): Promise<void> {
  const handle = await fs.open(target, mode);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function directoryBytes(
  directory: string,
  skipAtRoot?: ReadonlySet<string>,
): Promise<number> {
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
      if (current === directory && skipAtRoot?.has(entry.name) === true) continue;
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(target);
      else if (entry.isFile()) total += (await fs.stat(target)).size;
    }
  }
  return total;
}

async function readFirstJsonRecord(target: string): Promise<Record<string, unknown> | null> {
  if (target.endsWith(".zst")) {
    const source = createReadStream(target, { end: MAX_FIRST_RECORD_BYTES - 1 });
    const decoder = createZstdDecompress();
    source.on("error", (error) => decoder.destroy(error));
    source.pipe(decoder);
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of decoder as AsyncIterable<Buffer>) {
        const newline = chunk.indexOf(0x0a);
        const prefix = newline < 0 ? chunk : chunk.subarray(0, newline);
        total += prefix.length;
        if (total > MAX_FIRST_RECORD_BYTES) return null;
        chunks.push(prefix);
        if (newline >= 0) return record(JSON.parse(Buffer.concat(chunks, total).toString("utf8")));
      }
      return null;
    } catch {
      return null;
    } finally {
      source.destroy();
      decoder.destroy();
    }
  }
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
    typeof item["createdAt"] !== "string" ||
    !Number.isFinite(Date.parse(item["createdAt"])) ||
    nonEmptyString(item["codexHomeFingerprint"]) === null ||
    !Array.isArray(item["entries"]) ||
    item["entries"].length > MAX_ROLLOUT_FILES ||
    item["entries"].length === 0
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
      !/^[a-f0-9]{64}$/u.test(sha256) ||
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
    createdAt: item["createdAt"],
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
  readonly #discardProviderRetagBackup: ((backupId: string) => Promise<boolean>) | undefined;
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
    const [{ threads, chatIndexUnavailable }, backups] = await Promise.all([
      this.#internalInventory(true),
      this.listBackups(),
    ]);
    const activeRoots = this.#summary(
      threads.filter((item) => !item.archived && item.kind === "root"),
    );
    const subagents = this.#summary(threads.filter((item) => item.kind === "subagent"));
    const archived = this.#summary(threads.filter((item) => item.archived));
    const unknown = this.#summary(threads.filter((item) => item.kind === "unknown"));
    const historyBytes = threads.reduce((total, item) => total + item.sizeBytes, 0);
    const backupBytes = backups.reduce((total, item) => total + item.bytes, 0);
    const recommended = this.#previewFromThreads(threads, {
      preset: "subagents",
      backupMode: "none",
    });
    const reclaimable = this.#previewFromThreads(threads, {
      preset: "subagents-and-archived",
      backupMode: "none",
    });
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
      recommendedThreadIds: recommended.selectedThreadIds,
      ...(chatIndexUnavailable ? { chatIndexUnavailable: true } : {}),
      reclaimableBytes: reclaimable.bytes,
      backups,
    };
  }

  public async preview(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectory?: string;
  }): Promise<CodexStorageCleanupPreview> {
    const { threads } = await this.#internalInventory();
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
    const report = (stage: CodexStorageCleanupProgress["stage"], processed = 0, total = 0) => {
      try {
        options.onProgress?.({ stage, processed, total });
      } catch {
        /* Observation must not affect cleanup. */
      }
    };
    report("checking");
    const lease = await this.#leaseManager.acquire({
      operation: "storage-cleanup",
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    let client: CodexAppServerClient | null = null;
    try {
      await lease.assertOwned();
      const { threads } = await this.#internalInventory();
      const preview = this.#previewFromThreads(threads, options);
      if (options.expectedThreadIds !== undefined) {
        const approved = new Set(options.expectedThreadIds);
        if (
          preview.itemCount !== approved.size ||
          preview.selectedThreadIds.some((id) => !approved.has(id))
        ) {
          throw new CodexStorageCleanerError(
            "invalid-selection",
            "The cleanup selection changed; preview it again",
          );
        }
      }
      if (preview.itemCount === 0) {
        throw new CodexStorageCleanerError("invalid-selection", "No deletable chats were selected");
      }
      const byId = new Map(threads.map((thread) => [thread.id, thread]));
      const selected = preview.selectedThreadIds.map((id) => byId.get(id)!);
      client = await this.#openClient();
      const loaded = await client.listLoadedThreadIds();
      if (preview.selectedThreadIds.some((id) => loaded.has(id))) {
        throw new CodexStorageCleanerError(
          "invalid-selection",
          "A selected chat is still loaded by Codex",
        );
      }
      const selectedIds = new Set(preview.selectedThreadIds);
      // Native deletion follows the persisted spawn graph, not the sidebar list.
      // Verify the whole approved subtree before deleting any of its files.
      const relatedAnchors = new Set<string>();
      for (const id of preview.deleteRootIds) {
        let top = id;
        const seen = new Set([id]);
        for (
          let parent = byId.get(top)?.parentThreadId;
          parent != null && !seen.has(parent);
          parent = byId.get(top)?.parentThreadId
        ) {
          top = parent;
          seen.add(parent);
        }
        relatedAnchors.add(top);
      }
      const checkGraph = async (afterDeletion: boolean, remaining?: Set<string>) => {
        const active = client!;
        await forEachBounded([...relatedAnchors], async (ancestor) => {
          const related = await active.listDescendants(ancestor);
          const parents = new Map(related.map((entry) => [entry.id, entry.parentThreadId]));
          for (const entry of related) {
            let parent = entry.parentThreadId;
            let selectedAncestor = false;
            while (parent !== null) {
              if (selectedIds.has(parent)) {
                selectedAncestor = true;
                break;
              }
              parent = parents.get(parent) ?? null;
            }
            if (!afterDeletion && selectedAncestor && !selectedIds.has(entry.id)) {
              throw new CodexStorageCleanerError(
                "invalid-selection",
                "The native descendant list changed; preview cleanup again",
              );
            }
            if (afterDeletion && selectedIds.has(entry.id)) remaining?.add(entry.id);
          }
          if (!afterDeletion) {
            for (const entry of related) {
              if (
                selectedIds.has(entry.id) &&
                (entry.status === "active" || entry.attachedToThreadId != null)
              ) {
                throw new CodexStorageCleanerError(
                  "invalid-selection",
                  "A selected descendant is active or attached",
                );
              }
            }
          }
        });
      };
      await checkGraph(false);
      let backupId: string | null = null;
      if (options.backupMode === "recovery-snapshot") {
        if (selected.some((thread) => !thread.snapshotAvailable)) {
          throw new CodexStorageCleanerError(
            "invalid-selection",
            "Some selected chats cannot be included in a recovery snapshot",
          );
        }
        report("snapshot");
        backupId = await this.#createBackup(selected, options.backupDirectory, options.signal);
      }
      const failures = new Set<string>();
      const deletionOrder = [...preview.selectedThreadIds].sort(
        (left, right) =>
          this.#selectedDepth(right, byId, selectedIds) -
          this.#selectedDepth(left, byId, selectedIds),
      );
      report("deleting", 0, deletionOrder.length);
      for (const [index, id] of deletionOrder.entries()) {
        await lease.assertOwned();
        if (failures.has(id)) {
          report("deleting", index + 1, deletionOrder.length);
          continue;
        }
        try {
          await client.deleteThread(id);
        } catch {
          failures.add(id);
          // A later ancestor RPC would otherwise retry this entire failed subtree.
          for (
            let parent = byId.get(id)?.parentThreadId;
            parent != null && selectedIds.has(parent);
            parent = byId.get(parent)?.parentThreadId
          ) {
            if (failures.has(parent)) break;
            failures.add(parent);
          }
        }
        report("deleting", index + 1, deletionOrder.length);
      }
      report("verifying", deletionOrder.length, deletionOrder.length);
      const [active, archived, remaining] = await Promise.all([
        client.listThreads(false, { refreshIndex: true }),
        client.listThreads(true, { refreshIndex: true }),
        this.#scanRollouts(),
      ]);
      const remainingIds = new Set([...active, ...archived, ...remaining].map((item) => item.id));
      try {
        await checkGraph(true, remainingIds);
      } catch {
        // A failed follow-up must not be presented as verified deletion.
        for (const id of selectedIds) remainingIds.add(id);
      }
      const verifiedDeleted = new Set(
        preview.selectedThreadIds.filter((id) => !remainingIds.has(id) && !failures.has(id)),
      );
      for (const id of preview.selectedThreadIds) {
        if (remainingIds.has(id)) failures.add(id);
      }
      return {
        backupId,
        deletedCount: verifiedDeleted.size,
        deletedBytes: selected
          .filter((thread) => verifiedDeleted.has(thread.id))
          .reduce((total, thread) => total + thread.sizeBytes, 0),
        failedThreadIds: [...failures],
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
    {
      const snapshots = await this.#listProviderRetagBackups(providerRoot).catch(() => []);
      let deletable = snapshots.length > 0 && this.#discardProviderRetagBackup !== undefined;
      if (deletable && this.#providerRetagBackupDeletable !== undefined) {
        try {
          deletable = await this.#providerRetagBackupDeletable();
        } catch {
          deletable = false;
        }
      }
      for (const snapshot of snapshots) {
        result.push({
          id: `provider-retag:${snapshot.backupId}`,
          kind: "provider-retag",
          createdAt: snapshot.createdAt,
          bytes: snapshot.bytes,
          itemCount: snapshot.itemCount,
          locationPath: snapshot.directory,
          available: true,
          restorable: false,
          deletable,
          ...(!deletable && this.#providerRetagBackupDeletable !== undefined
            ? { deleteBlockedReason: "active-operation" as const }
            : {}),
        });
      }
      const unrecognizedBytes = await directoryBytes(
        providerRoot,
        new Set(["active-transaction.json", ...snapshots.map(({ backupId }) => backupId)]),
      ).catch(() => 0);
      if (unrecognizedBytes > 0) {
        result.push({
          id: "provider-retag-unrecognized",
          kind: "provider-retag",
          createdAt: "1970-01-01T00:00:00.000Z",
          bytes: unrecognizedBytes,
          itemCount: 0,
          locationPath: providerRoot,
          available: false,
          restorable: false,
          deletable: false,
        });
      }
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
      const existing = this.#rolloutFilesById(await this.#scanRollouts());
      client = await this.#openClient();
      const [activeBefore, archivedBefore] = await Promise.all([
        client.listThreads(false),
        client.listThreads(true),
      ]);
      const indexedBefore = new Set(
        [...activeBefore, ...archivedBefore].map((thread) => thread.id),
      );
      let restoredCount = 0;
      let alreadyPresentCount = 0;
      const pending: Array<{ source: string; target: string; entry: CleanupManifestEntry }> = [];
      for (const entry of located.manifest.entries) {
        await lease.assertOwned();
        const source = this.#safeBackupEntryPath(located.directory, entry.backupRelativePath);
        const target = this.#safeCodexEntryPath(entry.sourceRelativePath);
        const current = existing.files.get(entry.threadId);
        if (
          existing.conflicts.has(entry.threadId) ||
          (current !== undefined && current.absolutePath !== target) ||
          (current === undefined && indexedBefore.has(entry.threadId))
        ) {
          throw new CodexStorageCleanerError(
            "backup-conflict",
            "The chat already exists at a different location",
          );
        }
        if (!target.endsWith(".jsonl")) {
          throw new CodexStorageCleanerError(
            "invalid-selection",
            "This snapshot requires a newer restore format",
          );
        }
        await this.#assertSafePathComponents(source, located.directory);
        await this.#assertRegularFile(source);
        await this.#assertSafePathComponents(target, this.#codexHome);
        if (
          (await fs.lstat(source)).size !== entry.size ||
          (await fileSha256(source)) !== entry.sha256 ||
          metadataFromRecord(await readFirstJsonRecord(source)).id !== entry.threadId
        ) {
          throw new CodexStorageCleanerError(
            "verification-failed",
            "Recovery snapshot verification failed",
          );
        }
        try {
          await this.#assertRegularFile(target);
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
        pending.push({ source, target, entry });
      }
      const storage = await fs.statfs(this.#codexHome);
      if (
        storage.bsize * storage.bavail <
        pending.reduce((sum, item) => sum + item.entry.size, 0)
      ) {
        throw new CodexStorageCleanerError(
          "backup-space-insufficient",
          "Not enough free space to restore the snapshot",
        );
      }
      for (const { source, target, entry } of pending) {
        await lease.assertOwned();
        await this.#assertSafePathComponents(target, this.#codexHome);
        await ensurePrivateDirectory(this.#pathApi.dirname(target), { platform: this.#platform });
        const temporaryDirectory = await fs.mkdtemp(
          this.#pathApi.join(this.#pathApi.dirname(target), ".switcher-restore-"),
        );
        const temporary = this.#pathApi.join(temporaryDirectory, "rollout");
        try {
          await withFileOperationRetry(() =>
            fs.copyFile(
              source,
              temporary,
              fsConstants.COPYFILE_FICLONE | fsConstants.COPYFILE_EXCL,
            ),
          );
          if ((await fileSha256(temporary)) !== entry.sha256) {
            throw new CodexStorageCleanerError(
              "verification-failed",
              "Restored chat verification failed",
            );
          }
          await fs.link(temporary, target); // Never replace a new chat at the destination.
          restoredCount += 1;
        } finally {
          await fs.unlink(temporary).catch(() => undefined);
          await fs.rmdir(temporaryDirectory).catch(() => undefined);
        }
      }
      const [active, archived] = await Promise.all([
        client.listThreads(false, { refreshIndex: true }),
        client.listThreads(true, { refreshIndex: true }),
      ]);
      const indexed = new Set([...active, ...archived].map((thread) => thread.id));
      if (located.manifest.entries.some((entry) => !indexed.has(entry.threadId))) {
        throw new CodexStorageCleanerError(
          "verification-failed",
          "Codex did not index all restored chats",
        );
      }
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
    if (backupId.startsWith("provider-retag:")) {
      const snapshotId = backupId.slice("provider-retag:".length);
      if (
        !BACKUP_ID_PATTERN.test(snapshotId) ||
        this.#discardProviderRetagBackup === undefined ||
        !(await this.#discardProviderRetagBackup(snapshotId))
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
      await this.#removeSnapshotFiles(located.directory, located.manifest, () =>
        lease.assertOwned(),
      );
      const index = await this.#readBackupIndex();
      await this.#writeBackupIndex({
        schemaVersion: 1,
        entries: index.entries.filter((entry) => entry.backupId !== backupId),
      });
    } finally {
      await lease.release();
    }
  }

  async #readAppServerInventory(rolloutFiles: readonly RolloutFile[]): Promise<{
    readonly active: readonly CodexStoredThread[];
    readonly archived: readonly CodexStoredThread[];
    readonly archivedIds: ReadonlySet<string>;
    readonly newlyDiscovered: ReadonlySet<string>;
    readonly verifiedCompleted: ReadonlySet<string>;
  }> {
    const client = await this.#openClient();
    try {
      const [active, archived] = await Promise.all([
        client.listThreads(false),
        client.listThreads(true),
      ]);
      const archivedIds = new Set(archived.map((item) => item.id));
      if (active.some((item) => archivedIds.has(item.id))) {
        throw new CodexStorageCleanerError(
          "verification-failed",
          "Codex listed a chat as both active and archived",
        );
      }
      const visible = new Map([...active, ...archived].map((entry) => [entry.id, entry]));
      const disk = new Map(rolloutFiles.map((file) => [file.id, file]));
      const candidates = rolloutFiles.filter(
        (file) =>
          !visible.has(file.id) &&
          file.metadataTrusted &&
          file.sourceIsSubagent &&
          file.parentThreadId !== null,
      );
      const anchors = new Set(
        candidates.flatMap((file) => {
          const seen = new Set([file.id]);
          let parent = file.parentThreadId;
          let last = parent;
          while (parent !== null && !seen.has(parent)) {
            if (visible.has(parent)) return [parent];
            seen.add(parent);
            last = parent;
            parent = disk.get(parent)?.parentThreadId ?? null;
          }
          return parent === null && last !== null ? [last] : [];
        }),
      );
      const hidden = new Map<string, CodexStoredThread>();
      const ambiguous = new Set<string>();
      await forEachBounded([...anchors], async (anchor) => {
        const related = await client.listDescendants(anchor).catch(() => []);
        for (const entry of related) {
          if (visible.has(entry.id)) continue;
          const seen = hidden.get(entry.id);
          if (
            seen !== undefined &&
            (seen.archived !== entry.archived || seen.parentThreadId !== entry.parentThreadId)
          ) {
            ambiguous.add(entry.id);
          }
          hidden.set(entry.id, entry);
        }
      });
      for (const id of ambiguous) hidden.delete(id);
      const verifiedCompleted = new Set<string>();
      await forEachBounded(
        [...hidden.values()].filter((entry) => {
          const file = disk.get(entry.id);
          return (
            file?.sourceIsSubagent === true &&
            file.metadataTrusted &&
            entry.parentThreadId === file.parentThreadId &&
            entry.attachedToThreadId == null &&
            (entry.status === "idle" || entry.status === "notLoaded")
          );
        }),
        async (entry) => {
          if (await client.hasCompletedTurn(entry.id).catch(() => false))
            verifiedCompleted.add(entry.id);
        },
      );
      for (const entry of hidden.values()) if (entry.archived) archivedIds.add(entry.id);
      return {
        active: [...active, ...[...hidden.values()].filter((entry) => !entry.archived)],
        archived: [...archived, ...[...hidden.values()].filter((entry) => entry.archived)],
        archivedIds,
        newlyDiscovered: new Set(hidden.keys()),
        verifiedCompleted,
      };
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

  async #internalInventory(allowDiskOnly = false) {
    const rolloutFiles = await this.#scanRollouts();
    const apiInventory = await this.#readAppServerInventory(rolloutFiles).catch(
      (error: unknown) => {
        if (!allowDiskOnly) throw error;
        return null;
      },
    );
    const { files, conflicts } = this.#rolloutFilesById(rolloutFiles);
    const result: InternalThread[] = [];
    const entries = [...(apiInventory?.active ?? []), ...(apiInventory?.archived ?? [])];
    const referenced = new Set(
      entries.flatMap((entry) =>
        [entry.forkedFromId, entry.attachedToThreadId].filter((id): id is string => id != null),
      ),
    );
    for (const entry of entries) {
      const file = files.get(entry.id);
      const archived = apiInventory?.archivedIds.has(entry.id) === true && file?.archived !== false;
      const apiSubagent = subagentMetadata(entry.source);
      const parentThreadId = entry.parentThreadId ?? file?.parentThreadId ?? null;
      const kind =
        conflicts.has(entry.id) ||
        (file?.parentThreadId != null &&
          entry.parentThreadId !== null &&
          file.parentThreadId !== entry.parentThreadId)
          ? "unknown"
          : classifyThread(apiSubagent.isSubagent || file?.sourceIsSubagent === true, true);
      const protectionReason =
        kind === "unknown" || file === undefined
          ? "index-unverified"
          : entry.attachedToThreadId != null || referenced.has(entry.id)
            ? "related-chat"
            : !archived && kind === "root"
              ? "main-chat"
              : entry.status === "active" ||
                  (apiInventory?.newlyDiscovered.has(entry.id) &&
                    !apiInventory.verifiedCompleted.has(entry.id))
                ? "unfinished"
                : undefined;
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
        updatedAt: safeTimestamp(
          entry.updatedAt > 0 ? entry.updatedAt * 1_000 : (file?.updatedAt ?? 0),
        ),
        protected: protectionReason !== undefined,
        ...(protectionReason === undefined ? {} : { protectionReason }),
        // A rollout alone is not a reliable recovery artifact for paginated history.
        snapshotAvailable:
          file !== undefined &&
          protectionReason === undefined &&
          kind !== "unknown" &&
          !file.absolutePath.endsWith(".zst") &&
          (entry.historyMode == null || entry.historyMode === "legacy"),
        absolutePath: file?.absolutePath ?? null,
        relativePath: file?.relativePath ?? null,
        forkedFromId: entry.forkedFromId ?? null,
        attachedToThreadId: entry.attachedToThreadId ?? null,
        indexed: true,
      });
      files.delete(entry.id);
    }
    for (const file of files.values()) {
      const kind = conflicts.has(file.id)
        ? "unknown"
        : classifyThread(file.sourceIsSubagent, file.metadataTrusted);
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
        protected: true,
        protectionReason: "index-unverified",
        snapshotAvailable: false,
        absolutePath: file.absolutePath,
        relativePath: file.relativePath,
        indexed: false,
      });
    }
    return {
      threads: this.#withDescendantTotals(result),
      chatIndexUnavailable: apiInventory === null,
    };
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
    const referenced = new Set<string>();
    for (const thread of threads) {
      if (thread.forkedFromId != null) referenced.add(thread.forkedFromId);
      if (thread.attachedToThreadId != null) referenced.add(thread.attachedToThreadId);
      if (thread.parentThreadId === null) continue;
      const group = children.get(thread.parentThreadId) ?? [];
      group.push(thread);
      children.set(thread.parentThreadId, group);
    }
    const requested = new Set<string>();
    if (input.preset !== undefined) {
      for (const thread of threads) {
        if (
          (input.preset === "subagents" &&
            thread.kind === "subagent" &&
            thread.parentThreadId !== null &&
            byId.has(thread.parentThreadId)) ||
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
      const closure = this.#deletableClosure(id, byId, children, referenced);
      if (closure === null) {
        unknownExcludedCount += 1;
        continue;
      }
      if (
        thread.kind === "subagent" &&
        [...closure].some(
          (childId) => byId.get(childId)?.kind !== "subagent" && !requested.has(childId),
        )
      )
        continue;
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
    const snapshotUnsupportedCount =
      input.backupMode === "recovery-snapshot"
        ? [...selected].filter((id) => byId.get(id)?.snapshotAvailable !== true).length
        : 0;
    return {
      selectedThreadIds: [...selected],
      deleteRootIds,
      itemCount: selected.size,
      bytes,
      backupBytes: input.backupMode === "recovery-snapshot" ? bytes : 0,
      immediateReclaimBytes: input.backupMode === "recovery-snapshot" ? 0 : bytes,
      unknownExcludedCount,
      ...(snapshotUnsupportedCount === 0 ? {} : { snapshotUnsupportedCount }),
    };
  }

  #deletableClosure(
    rootId: string,
    threads: ReadonlyMap<string, InternalThread>,
    children: ReadonlyMap<string, readonly InternalThread[]>,
    referenced: ReadonlySet<string>,
    visiting = new Set<string>(),
  ): ReadonlySet<string> | null {
    if (visiting.has(rootId)) return null;
    const root = threads.get(rootId);
    if (
      root === undefined ||
      root.protected ||
      root.kind === "unknown" ||
      !root.indexed ||
      root.absolutePath === null ||
      referenced.has(rootId)
    )
      return null;
    const nextVisiting = new Set(visiting).add(rootId);
    const result = new Set([rootId]);
    for (const child of children.get(rootId) ?? []) {
      const nested = this.#deletableClosure(child.id, threads, children, referenced, nextVisiting);
      if (nested === null) return null;
      for (const id of nested) result.add(id);
    }
    return result;
  }

  public async moveBackup(
    backupId: string,
    destinationRoot: string,
  ): Promise<{ sourceRemoved: boolean }> {
    const lease = await this.#leaseManager.acquire({ operation: "storage-backup-delete" });
    try {
      await lease.assertOwned();
      const source = await this.#findBackup(backupId);
      const root = await this.#resolveBackupRoot(destinationRoot);
      const target = this.#pathApi.join(root, "codex-switcher-cleanup", backupId);
      if (target === source.directory || isWithin(source.directory, target, this.#pathApi)) {
        throw new CodexStorageCleanerError(
          "backup-conflict",
          "Select a different snapshot location",
        );
      }
      await this.#assertSafePathComponents(target, root);
      await ensurePrivateDirectory(this.#pathApi.dirname(target), { platform: this.#platform });
      await fs.mkdir(target, { mode: 0o700 });
      let destinationDurable = false;
      try {
        const space = await fs.statfs(root);
        if (
          space.bavail * space.bsize <
          source.manifest.entries.reduce((sum, entry) => sum + entry.size, 0)
        ) {
          throw new CodexStorageCleanerError(
            "backup-space-insufficient",
            "Not enough space on the selected disk",
          );
        }
        for (const entry of source.manifest.entries) {
          await lease.assertOwned();
          const original = this.#safeBackupEntryPath(source.directory, entry.backupRelativePath);
          const copied = this.#safeBackupEntryPath(target, entry.backupRelativePath);
          await this.#assertSafePathComponents(original, source.directory);
          await this.#assertRegularFile(original);
          await ensurePrivateDirectory(this.#pathApi.dirname(copied), { platform: this.#platform });
          await fs.copyFile(original, copied, fsConstants.COPYFILE_EXCL);
          await syncPath(copied, "r+");
          if (
            (await fs.lstat(copied)).size !== entry.size ||
            (await fileSha256(copied)) !== entry.sha256
          ) {
            throw new CodexStorageCleanerError(
              "verification-failed",
              "Snapshot copy did not match the manifest",
            );
          }
        }
        await atomicWriteFile(
          this.#pathApi.join(target, "manifest.json"),
          `${JSON.stringify(source.manifest, null, 2)}\n`,
          { platform: this.#platform },
        );
        destinationDurable = await this.#syncSnapshotDirectories(
          root,
          target,
          source.manifest.entries,
        );
        await lease.assertOwned();
        if (!destinationDurable) return { sourceRemoved: false };
        await this.#registerBackup(backupId, target);
      } catch (error) {
        // Leave a completed copy available to Locate if committing the index failed.
        if ((await this.#readManifest(target)) === null) {
          await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
        }
        throw error;
      }
      // The index points to a verified copy now. Never roll it back if old files
      // cannot be removed, and never remove unrelated files in a snapshot folder.
      try {
        await syncPath(this.#pathApi.dirname(this.#backupIndexPath), "r");
        return {
          sourceRemoved: await this.#removeSnapshotFiles(
            source.directory,
            source.manifest,
            () => lease.assertOwned(),
            true,
          ),
        };
      } catch {
        return { sourceRemoved: false };
      }
    } finally {
      await lease.release();
    }
  }

  async #syncSnapshotDirectories(
    root: string,
    snapshot: string,
    entries: readonly CleanupManifestEntry[],
  ): Promise<boolean> {
    if (this.#platform === "win32") return false; // File handles are synced; Node cannot fsync directories on Windows.
    const directories = new Set([root, this.#pathApi.dirname(snapshot), snapshot]);
    for (const entry of entries) {
      let directory = this.#pathApi.dirname(
        this.#safeBackupEntryPath(snapshot, entry.backupRelativePath),
      );
      while (!directories.has(directory)) {
        directories.add(directory);
        directory = this.#pathApi.dirname(directory);
      }
    }
    try {
      for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
        await syncPath(directory, "r");
      }
      return true;
    } catch {
      return false;
    }
  }

  async #removeSnapshotFiles(
    directory: string,
    manifest: CleanupManifest,
    assertOwned: () => Promise<void>,
    verify = false,
  ): Promise<boolean> {
    const directories = new Set([directory]);
    for (const entry of manifest.entries) {
      await assertOwned();
      const target = this.#safeBackupEntryPath(directory, entry.backupRelativePath);
      await this.#assertSafePathComponents(target, directory);
      try {
        await this.#assertRegularFile(target);
        if (verify && (await fileSha256(target)) !== entry.sha256) return false;
        await fs.unlink(target);
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") throw error;
      }
      for (
        let parent = this.#pathApi.dirname(target);
        parent !== directory;
        parent = this.#pathApi.dirname(parent)
      ) {
        directories.add(parent);
      }
    }
    await assertOwned();
    await fs.unlink(this.#pathApi.join(directory, "manifest.json"));
    let removed = true;
    for (const entry of [...directories].sort((a, b) => b.length - a.length)) {
      try {
        await fs.rmdir(entry);
      } catch (error) {
        if (
          errnoCode(error) !== "ENOENT" &&
          errnoCode(error) !== "ENOTEMPTY" &&
          errnoCode(error) !== "EEXIST"
        )
          throw error;
        if (errnoCode(error) !== "ENOENT") removed = false;
      }
    }
    return removed;
  }

  public async locateBackup(candidate: string): Promise<string> {
    const lease = await this.#leaseManager.acquire({ operation: "storage-restore" });
    try {
      const directory = await this.#resolveBackupRoot(candidate);
      const backupId = this.#pathApi.basename(directory);
      const located = await this.#readLocatedBackup(backupId, directory);
      for (const entry of located.manifest.entries) {
        const target = this.#safeBackupEntryPath(directory, entry.backupRelativePath);
        await this.#assertSafePathComponents(target, directory);
        await this.#assertRegularFile(target);
        if (
          (await fs.lstat(target)).size !== entry.size ||
          (await fileSha256(target)) !== entry.sha256
        ) {
          throw new CodexStorageCleanerError(
            "verification-failed",
            "Snapshot file did not match the manifest",
          );
        }
      }
      await lease.assertOwned();
      await this.#registerBackup(backupId, directory);
      return backupId;
    } finally {
      await lease.release();
    }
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
      if (!rollout.metadataTrusted) conflicts.add(rollout.id);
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
          if (!(await fs.lstat(directory)).isDirectory()) continue;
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
          if (!entry.isFile() || !ROLLOUT_SUFFIX.test(entry.name)) continue;
          if (result.length >= MAX_ROLLOUT_FILES) {
            throw new CodexStorageCleanerError(
              "verification-failed",
              "Codex history exceeds the bounded inventory limit",
            );
          }
          const stat = await fs.lstat(target).catch((error: unknown) => {
            if (errnoCode(error) === "ENOENT") return null;
            throw error;
          });
          if (stat === null || !stat.isFile()) continue;
          const metadata = metadataFromRecord(await readFirstJsonRecord(target));
          const fileId = ROLLOUT_FILE_ID.exec(entry.name)?.[1];
          const relativePath = this.#pathApi.relative(this.#codexHome, target);
          result.push({
            id:
              fileId ??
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
            metadataTrusted:
              metadata.id !== null &&
              (fileId === undefined || fileId === metadata.id) &&
              stat.nlink === 1,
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
    const chosenRoot =
      selectedRoot === undefined ? this.#defaultBackupRoot : this.#validateBackupRoot(selectedRoot);
    if (selectedRoot === undefined) {
      await ensurePrivateDirectory(chosenRoot, {
        platform: this.#platform,
        ...(signal ? { signal } : {}),
      });
    }
    const root = await this.#resolveBackupRoot(chosenRoot);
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
    await this.#assertSafePathComponents(directory, root);
    await ensurePrivateDirectory(this.#pathApi.dirname(directory), {
      platform: this.#platform,
      ...(signal ? { signal } : {}),
    });
    await fs.mkdir(directory, { mode: 0o700 });
    const entries: CleanupManifestEntry[] = [];
    let manifestWritten = false;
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
        await this.#assertSafePathComponents(thread.absolutePath, this.#codexHome);
        await this.#assertRegularFile(thread.absolutePath);
        await withFileOperationRetry(() =>
          fs.copyFile(
            thread.absolutePath!,
            destination,
            fsConstants.COPYFILE_FICLONE | fsConstants.COPYFILE_EXCL,
          ),
        );
        await syncPath(destination, "r+");
        const sha256 = await fileSha256(destination);
        if (
          (await fs.lstat(destination)).size !== thread.sizeBytes ||
          sha256 !== (await fileSha256(thread.absolutePath))
        ) {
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
      manifestWritten = true;
      if (
        !(await this.#syncSnapshotDirectories(root, directory, entries)) &&
        this.#platform !== "win32"
      ) {
        throw new CodexStorageCleanerError(
          "verification-failed",
          "Could not durably save the recovery snapshot",
        );
      }
      const index = await this.#readBackupIndex();
      await this.#writeBackupIndex({
        schemaVersion: 1,
        entries: [
          ...index.entries.filter((entry) => entry.backupId !== backupId),
          { backupId, directory },
        ],
      });
      if (this.#platform !== "win32")
        await syncPath(this.#pathApi.dirname(this.#backupIndexPath), "r");
      return backupId;
    } catch (error) {
      if (!manifestWritten)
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

  async #resolveBackupRoot(candidate: string): Promise<string> {
    const root = this.#validateBackupRoot(await fs.realpath(candidate));
    const home = await fs.realpath(this.#codexHome).catch((error: unknown) => {
      if (errnoCode(error) === "ENOENT") return this.#codexHome;
      throw error;
    });
    if (
      normalizedIdentity(root, this.#platform) === normalizedIdentity(home, this.#platform) ||
      isWithin(home, root, this.#pathApi)
    ) {
      throw new CodexStorageCleanerError(
        "unsafe-path",
        "Recovery snapshots cannot be stored inside CODEX_HOME",
      );
    }
    return root;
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

  async #listProviderRetagBackups(providerRoot: string): Promise<
    readonly {
      readonly backupId: string;
      readonly directory: string;
      readonly createdAt: string;
      readonly itemCount: number;
      readonly bytes: number;
    }[]
  > {
    const snapshots = [];
    let entries: Dirent[];
    try {
      entries = await fs.readdir(providerRoot, { withFileTypes: true });
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return [];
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
        const manifestPath = this.#pathApi.join(directory, "manifest.json");
        if (!(await fs.lstat(manifestPath)).isFile()) continue;
        const manifest = parseSessionRetagBackupManifest(await fs.readFile(manifestPath, "utf8"));
        if (manifest === null || manifest.backupId !== entry.name) continue;
        snapshots.push({
          backupId: entry.name,
          directory,
          createdAt: new Date(Date.parse(manifest.createdAt)).toISOString(),
          itemCount: manifest.entries.length,
          bytes: await directoryBytes(directory),
        });
      } catch {
        continue;
      }
    }
    return snapshots;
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
      const target = this.#pathApi.join(directory, "manifest.json");
      await this.#assertRegularFile(target);
      if ((await fs.lstat(target)).size > MAX_MANIFEST_BYTES) return null;
      return parseCleanupManifest(await fs.readFile(target, "utf8"));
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
    return this.#readLocatedBackup(backupId, entry.directory);
  }

  async #readLocatedBackup(backupId: string, directory: string) {
    const normalizedDirectory = this.#pathApi.normalize(directory);
    if (
      !BACKUP_ID_PATTERN.test(backupId) ||
      this.#pathApi.basename(normalizedDirectory) !== backupId ||
      this.#pathApi.basename(this.#pathApi.dirname(normalizedDirectory)) !==
        "codex-switcher-cleanup"
    ) {
      throw new CodexStorageCleanerError(
        "unsafe-path",
        "Recovery snapshot path does not match the managed storage layout",
      );
    }
    const parent = await fs.lstat(this.#pathApi.dirname(normalizedDirectory)).catch(() => null);
    const directoryStat = await fs.lstat(normalizedDirectory).catch(() => null);
    if (parent?.isDirectory() !== true || directoryStat?.isDirectory() !== true) {
      throw new CodexStorageCleanerError(
        "backup-missing",
        "Recovery snapshot directory is unavailable",
      );
    }
    await this.#resolveBackupRoot(normalizedDirectory);
    const manifest = await this.#readManifest(normalizedDirectory);
    if (manifest === null || manifest.backupId !== backupId) {
      throw new CodexStorageCleanerError(
        "backup-missing",
        "Recovery snapshot manifest is unavailable",
      );
    }
    const seen = new Set<string>();
    for (const entry of manifest.entries) {
      const target = this.#safeCodexEntryPath(entry.sourceRelativePath);
      if (
        !ROLLOUT_SUFFIX.test(target) ||
        entry.backupRelativePath !== this.#pathApi.join("files", entry.sourceRelativePath) ||
        !isWithin(
          this.#pathApi.join(normalizedDirectory, "files"),
          this.#safeBackupEntryPath(normalizedDirectory, entry.backupRelativePath),
          this.#pathApi,
        ) ||
        seen.has(target)
      ) {
        throw new CodexStorageCleanerError(
          "unsafe-path",
          "The snapshot contains an unsupported file path",
        );
      }
      seen.add(target);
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

  async #registerBackup(backupId: string, directory: string): Promise<void> {
    const index = await this.#readBackupIndex();
    await this.#writeBackupIndex({
      schemaVersion: 1,
      entries: [
        ...index.entries.filter((entry) => entry.backupId !== backupId),
        { backupId, directory },
      ],
    });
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
