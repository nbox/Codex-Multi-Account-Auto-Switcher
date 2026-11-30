import { createReadStream } from "node:fs";
import { mkdtemp, open, rm, statfs, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

const MEBIBYTE = 1024 * 1024;

export const DEFAULT_MAX_INGRESS_BODY_BYTES = 512 * MEBIBYTE;
export const DEFAULT_MAX_MATERIALIZED_BODY_BYTES = 32 * MEBIBYTE;
export const DEFAULT_MEMORY_BODY_BYTES = 4 * MEBIBYTE;
export const DEFAULT_MAX_SPOOL_BYTES = 2 * 1024 * MEBIBYTE;
const MINIMUM_SPOOL_HEADROOM_BYTES = 64 * MEBIBYTE;
const SPOOL_DISK_WINDOW_BYTES = 4 * MEBIBYTE;
const MAX_INSPECTED_SCALAR_BYTES = 8 * 1024;

export interface TopLevelJsonMetadata {
  readonly model?: string;
  readonly previousResponseId?: string | null;
  readonly promptCacheKey?: string;
}

export interface ReplayableJsonBody {
  readonly kind: "replayable-json";
  readonly byteLength: number;
  readonly metadata: TopLevelJsonMetadata;
  readonly storage: "memory" | "file";
  open(): AsyncIterable<Uint8Array>;
  readText(maxBytes: number, onReadProgress?: () => void): Promise<string>;
  dispose(): Promise<void>;
}

export interface CollectReplayableJsonBodyOptions {
  readonly maxBytes?: number;
  readonly memoryBytes?: number;
  readonly signal?: AbortSignal;
  readonly temporaryRoot?: string;
  readonly spoolBudget?: ReplayableBodySpoolBudget;
  readonly onSpoolProgress?: () => void;
}

/** Shared process-local ceiling for private temporary request files. */
export class ReplayableBodySpoolBudget {
  readonly #maxBytes: number;
  #usedBytes = 0;

  constructor(maxBytes = DEFAULT_MAX_SPOOL_BYTES) {
    this.#maxBytes = boundedPositiveInteger(
      maxBytes,
      DEFAULT_MAX_SPOOL_BYTES,
      Number.MAX_SAFE_INTEGER,
      "Maximum temporary request storage",
    );
  }

  get usedBytes(): number {
    return this.#usedBytes;
  }

  get maxBytes(): number {
    return this.#maxBytes;
  }

  reserve(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0)
      throw new RangeError("Invalid spool reservation");
    if (this.#usedBytes + bytes > this.#maxBytes) throw new Error("spool-budget-exhausted");
    this.#usedBytes += bytes;
  }

  release(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.#usedBytes) {
      throw new RangeError("Invalid spool release");
    }
    this.#usedBytes -= bytes;
  }
}

const PROCESS_SPOOL_BUDGET = new ReplayableBodySpoolBudget();

export class SpoolCapacityError extends Error {
  constructor(
    readonly availableBytes: number,
    readonly requestedBytes: number,
    readonly headroomBytes: number,
    readonly pendingBytes = 0,
  ) {
    super("spool-capacity-exhausted");
    this.name = "SpoolCapacityError";
  }
}

// Production writers share the OS temporary directory. Reserve only bytes
// about to be written, separately from the limit on total live spool bytes.
class SpoolDiskCapacity {
  #pendingBytes = 0;
  #checksInFlight = 0;
  #writtenDuringChecks = 0;

  async reserve(directory: string, required: number, preferred: number): Promise<number> {
    const writtenAtStart = this.#writtenDuringChecks;
    this.#checksInFlight += 1;
    try {
      const { bavail, bsize } = await statfs(directory);
      const available = bavail * bsize;
      // statfs may have sampled before a concurrent write finished. Keep
      // that write charged until this sample is processed; never charge
      // bytes already written before we requested the sample.
      const pending = this.#pendingBytes + this.#writtenDuringChecks - writtenAtStart;
      const usable = available - MINIMUM_SPOOL_HEADROOM_BYTES - pending;
      if (usable < required) {
        throw new SpoolCapacityError(available, required, MINIMUM_SPOOL_HEADROOM_BYTES, pending);
      }
      const granted = Math.min(preferred, usable);
      this.#pendingBytes += granted;
      return granted;
    } finally {
      this.#checksInFlight -= 1;
      if (this.#checksInFlight === 0) this.#writtenDuringChecks = 0;
    }
  }

  written(bytes: number): void {
    this.#pendingBytes -= bytes;
    if (this.#checksInFlight > 0) this.#writtenDuringChecks += bytes;
  }

  release(bytes: number): void {
    this.#pendingBytes -= bytes;
  }
}

const SPOOL_DISK_CAPACITY = new SpoolDiskCapacity();

export class ReplayableJsonBodyWriter {
  readonly #maxBytes: number;
  readonly #memoryBytes: number;
  readonly #signal: AbortSignal | undefined;
  readonly #temporaryRoot: string;
  readonly #spoolBudget: ReplayableBodySpoolBudget;
  readonly #onSpoolProgress: (() => void) | undefined;
  readonly #inspector = new TopLevelJsonInspector();
  readonly #memoryChunks: Uint8Array[] = [];
  #total = 0;
  #spool: { directory: string; filePath: string; handle: FileHandle } | undefined;
  #finished = false;
  #pendingWrite: Promise<void> | undefined;
  #deferredFailure: Error | undefined;
  #reservedSpoolBytes = 0;
  #reservedDiskBytes = 0;
  #writtenSpoolBytes = 0;

  constructor(options: CollectReplayableJsonBodyOptions = {}) {
    this.#maxBytes = boundedPositiveInteger(
      options.maxBytes,
      DEFAULT_MAX_INGRESS_BODY_BYTES,
      DEFAULT_MAX_INGRESS_BODY_BYTES,
      "Maximum ingress body",
    );
    this.#memoryBytes = boundedPositiveInteger(
      options.memoryBytes,
      Math.min(DEFAULT_MEMORY_BODY_BYTES, this.#maxBytes),
      this.#maxBytes,
      "In-memory body threshold",
    );
    this.#signal = options.signal;
    this.#temporaryRoot = options.temporaryRoot ?? tmpdir();
    this.#spoolBudget = options.spoolBudget ?? PROCESS_SPOOL_BUDGET;
    this.#onSpoolProgress = options.onSpoolProgress;
  }

  get byteLength(): number {
    return this.#total;
  }

  async write(rawChunk: Uint8Array | string): Promise<void> {
    if (this.#finished) throw new Error("Request body writer was already finished");
    if (this.#pendingWrite !== undefined) throw new Error("Request body writes must be sequential");
    if (this.#signal?.aborted === true) throw abortedError();
    const chunk =
      typeof rawChunk === "string" ? Buffer.from(rawChunk, "utf8") : Buffer.from(rawChunk);
    this.#total += chunk.byteLength;
    if (this.#total > this.#maxBytes) {
      this.#deferredFailure ??= bodyTooLargeError();
      return;
    }
    if (this.#deferredFailure !== undefined) return;
    try {
      this.#inspector.write(chunk);
    } catch (error) {
      this.#deferredFailure =
        error instanceof Error && error.message === "invalid-json" ? error : invalidJsonError();
      return;
    }
    if (this.#spool === undefined && this.#total <= this.#memoryBytes) {
      this.#memoryChunks.push(chunk);
      return;
    }
    this.#pendingWrite = this.#spoolChunk(chunk);
    try {
      await this.#pendingWrite;
    } finally {
      this.#pendingWrite = undefined;
    }
  }

  async #spoolChunk(chunk: Uint8Array): Promise<void> {
    if (this.#spool === undefined) {
      this.#spool = await createSpool(this.#temporaryRoot);
      for (const buffered of this.#memoryChunks) await this.#writeSpool(buffered);
      this.#memoryChunks.length = 0;
    }
    await this.#writeSpool(chunk);
  }

  async finish(): Promise<ReplayableJsonBody> {
    if (this.#finished) throw new Error("Request body writer was already finished");
    if (this.#pendingWrite !== undefined) throw new Error("Request body write is still pending");
    this.#finished = true;
    this.#releaseDiskReservation();
    if (this.#signal?.aborted === true) {
      await this.#cleanup();
      throw abortedError();
    }
    if (this.#deferredFailure !== undefined) {
      const failure = this.#deferredFailure;
      await this.#cleanup();
      throw failure;
    }
    if (this.#total === 0) {
      await this.#cleanup();
      throw new Error("empty-body");
    }
    let metadata: TopLevelJsonMetadata;
    try {
      metadata = this.#inspector.finish();
    } catch (error) {
      await this.#cleanup();
      throw error;
    }
    if (this.#spool === undefined) {
      return new MemoryReplayableJsonBody(Buffer.concat(this.#memoryChunks), metadata);
    }
    try {
      await this.#spool.handle.sync();
      await this.#spool.handle.close();
      const body = new FileReplayableJsonBody(
        this.#spool.directory,
        this.#spool.filePath,
        this.#total,
        metadata,
        () => this.#releaseSpoolReservation(),
      );
      // The body owns the file and reservation only after finalization succeeds.
      this.#spool = undefined;
      return body;
    } catch (error) {
      // abort() cannot clean a finished writer; finalization still owns this spool.
      await this.#cleanup();
      throw error;
    }
  }

  async abort(): Promise<void> {
    if (this.#finished) return;
    this.#finished = true;
    // WebSocket shutdown can race an in-flight statfs or write. Wait for
    // ownership to settle before closing the file or returning any credit.
    await this.#pendingWrite?.catch(() => undefined);
    await this.#cleanup();
  }

  async #cleanup(): Promise<void> {
    this.#releaseDiskReservation();
    await this.#spool?.handle.close().catch(() => undefined);
    if (this.#spool !== undefined) {
      await rm(this.#spool.directory, { recursive: true, force: true }).catch(() => undefined);
    }
    this.#releaseSpoolReservation();
  }

  async #writeSpool(chunk: Uint8Array): Promise<void> {
    if (this.#spool === undefined) throw new Error("Request spool was not initialized");
    this.#throwIfWriteCancelled();
    this.#spoolBudget.reserve(chunk.byteLength);
    this.#reservedSpoolBytes += chunk.byteLength;
    let offset = 0;
    while (offset < chunk.byteLength) {
      if (this.#reservedDiskBytes === 0) {
        const required = Math.min(chunk.byteLength - offset, SPOOL_DISK_WINDOW_BYTES);
        const preferred = Math.min(
          this.#maxBytes - this.#writtenSpoolBytes,
          SPOOL_DISK_WINDOW_BYTES,
        );
        this.#reservedDiskBytes = await SPOOL_DISK_CAPACITY.reserve(
          this.#spool.directory,
          required,
          preferred,
        );
        this.#throwIfWriteCancelled();
      }
      const length = Math.min(chunk.byteLength - offset, this.#reservedDiskBytes);
      const result = await this.#spool.handle.write(chunk, offset, length, null);
      if (result.bytesWritten <= 0) throw new Error("Request spool write made no progress");
      offset += result.bytesWritten;
      this.#writtenSpoolBytes += result.bytesWritten;
      this.#reservedDiskBytes -= result.bytesWritten;
      SPOOL_DISK_CAPACITY.written(result.bytesWritten);
      this.#throwIfWriteCancelled();
      this.#onSpoolProgress?.();
    }
  }

  #throwIfWriteCancelled(): void {
    if (this.#finished || this.#signal?.aborted === true) throw abortedError();
  }

  #releaseDiskReservation(): void {
    SPOOL_DISK_CAPACITY.release(this.#reservedDiskBytes);
    this.#reservedDiskBytes = 0;
  }

  #releaseSpoolReservation(): void {
    if (this.#reservedSpoolBytes === 0) return;
    this.#spoolBudget.release(this.#reservedSpoolBytes);
    this.#reservedSpoolBytes = 0;
  }
}

interface MutableMetadata {
  model?: string;
  previousResponseId?: string | null;
  promptCacheKey?: string;
}

type RootState = "start" | "key-or-end" | "colon" | "value" | "comma-or-end" | "done";
type StringPurpose = "root-key" | "root-value" | "nested";

function boundedPositiveInteger(
  value: number | undefined,
  fallback: number,
  maximum: number,
  label: string,
): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > maximum) {
    throw new RangeError(`${label} must be an integer from 1 through ${String(maximum)}`);
  }
  return selected;
}

function abortedError(): Error {
  return new Error("aborted");
}

function bodyTooLargeError(): Error {
  return new Error("body-too-large");
}

function invalidJsonError(): Error {
  return new Error("invalid-json");
}

function isWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function decodedJsonString(bytes: readonly number[], truncated: boolean): string | undefined {
  if (truncated) return undefined;
  try {
    const raw = Buffer.from(bytes).toString("utf8");
    const decoded: unknown = JSON.parse(`"${raw}"`);
    return typeof decoded === "string" ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Extracts the few bounded root-level string fields required for routing.
 *
 * The inspector never retains nested strings, attachments, prompts, or tool
 * output. Full JSON validity is still checked by JSON.parse for materialized
 * requests and by the upstream for streamed requests.
 */
class TopLevelJsonInspector {
  readonly #metadata: MutableMetadata = {};
  #state: RootState = "start";
  #rootKey: string | undefined;
  #nestedDepth = 0;
  #inString = false;
  #stringPurpose: StringPurpose = "nested";
  #escaped = false;
  #captured: number[] = [];
  #captureTruncated = false;
  #scalar = false;

  write(chunk: Uint8Array): void {
    for (const byte of chunk) this.#writeByte(byte);
  }

  finish(): TopLevelJsonMetadata {
    if (this.#inString || this.#nestedDepth !== 0 || this.#state !== "done") {
      throw invalidJsonError();
    }
    return { ...this.#metadata };
  }

  #startString(purpose: StringPurpose): void {
    this.#inString = true;
    this.#stringPurpose = purpose;
    this.#escaped = false;
    this.#captured = [];
    this.#captureTruncated = false;
  }

  #capture(byte: number): void {
    if (this.#stringPurpose === "nested" || this.#captureTruncated) return;
    if (this.#captured.length >= MAX_INSPECTED_SCALAR_BYTES) {
      this.#captureTruncated = true;
      this.#captured = [];
      return;
    }
    this.#captured.push(byte);
  }

  #finishString(): void {
    const decoded = decodedJsonString(this.#captured, this.#captureTruncated);
    this.#inString = false;
    if (this.#stringPurpose === "root-key") {
      if (decoded === undefined) throw invalidJsonError();
      this.#rootKey = decoded;
      this.#state = "colon";
      return;
    }
    if (this.#stringPurpose === "root-value") {
      if (decoded !== undefined) this.#recordRootString(decoded);
      this.#state = "comma-or-end";
    }
  }

  #recordRootString(value: string): void {
    if (this.#rootKey === "model") this.#metadata.model = value;
    else if (this.#rootKey === "previous_response_id") {
      this.#metadata.previousResponseId = value;
    } else if (this.#rootKey === "prompt_cache_key") {
      this.#metadata.promptCacheKey = value;
    }
  }

  #writeStringByte(byte: number): void {
    if (this.#escaped) {
      this.#capture(byte);
      this.#escaped = false;
      return;
    }
    if (byte === 0x5c) {
      this.#capture(byte);
      this.#escaped = true;
      return;
    }
    if (byte === 0x22) {
      this.#finishString();
      return;
    }
    if (byte < 0x20) throw invalidJsonError();
    this.#capture(byte);
  }

  #writeNestedByte(byte: number): void {
    if (this.#inString) {
      this.#writeStringByte(byte);
      return;
    }
    if (byte === 0x22) {
      this.#startString("nested");
      return;
    }
    if (byte === 0x7b || byte === 0x5b) this.#nestedDepth += 1;
    else if (byte === 0x7d || byte === 0x5d) {
      this.#nestedDepth -= 1;
      if (this.#nestedDepth === 0) this.#state = "comma-or-end";
      if (this.#nestedDepth < 0) throw invalidJsonError();
    }
  }

  #finishScalar(byte: number): void {
    this.#scalar = false;
    this.#state = "comma-or-end";
    this.#writeByte(byte);
  }

  #writeByte(byte: number): void {
    if (this.#nestedDepth > 0) {
      this.#writeNestedByte(byte);
      return;
    }
    if (this.#inString) {
      this.#writeStringByte(byte);
      return;
    }
    if (this.#scalar) {
      if (byte === 0x2c || byte === 0x7d) this.#finishScalar(byte);
      return;
    }
    if (isWhitespace(byte)) return;

    if (this.#state === "start") {
      if (byte !== 0x7b) throw invalidJsonError();
      this.#state = "key-or-end";
      return;
    }
    if (this.#state === "key-or-end") {
      if (byte === 0x7d) {
        this.#state = "done";
        return;
      }
      if (byte !== 0x22) throw invalidJsonError();
      this.#startString("root-key");
      return;
    }
    if (this.#state === "colon") {
      if (byte !== 0x3a) throw invalidJsonError();
      this.#state = "value";
      return;
    }
    if (this.#state === "value") {
      if (byte === 0x22) {
        this.#startString("root-value");
        return;
      }
      if (byte === 0x7b || byte === 0x5b) {
        this.#nestedDepth = 1;
        return;
      }
      if (byte === 0x6e && this.#rootKey === "previous_response_id") {
        this.#metadata.previousResponseId = null;
      }
      this.#scalar = true;
      return;
    }
    if (this.#state === "comma-or-end") {
      if (byte === 0x2c) {
        this.#rootKey = undefined;
        this.#state = "key-or-end";
        return;
      }
      if (byte === 0x7d) {
        this.#state = "done";
        return;
      }
      throw invalidJsonError();
    }
    throw invalidJsonError();
  }
}

class MemoryReplayableJsonBody implements ReplayableJsonBody {
  readonly kind = "replayable-json" as const;
  readonly storage = "memory" as const;
  readonly #bytes: Uint8Array;
  #disposed = false;

  constructor(
    bytes: Uint8Array,
    readonly metadata: TopLevelJsonMetadata,
  ) {
    this.#bytes = bytes;
  }

  get byteLength(): number {
    return this.#bytes.byteLength;
  }

  open(): AsyncIterable<Uint8Array> {
    if (this.#disposed) throw new Error("Request body was disposed");
    return Readable.from([this.#bytes]);
  }

  readText(maxBytes: number): Promise<string> {
    if (this.#disposed) return Promise.reject(new Error("Request body was disposed"));
    if (this.byteLength > maxBytes) return Promise.reject(bodyTooLargeError());
    return Promise.resolve(new TextDecoder("utf-8", { fatal: true }).decode(this.#bytes));
  }

  dispose(): Promise<void> {
    this.#disposed = true;
    return Promise.resolve();
  }
}

class FileReplayableJsonBody implements ReplayableJsonBody {
  readonly kind = "replayable-json" as const;
  readonly storage = "file" as const;
  readonly #directory: string;
  readonly #filePath: string;
  #disposed = false;
  readonly #releaseReservation: () => void;

  constructor(
    directory: string,
    filePath: string,
    readonly byteLength: number,
    readonly metadata: TopLevelJsonMetadata,
    releaseReservation: () => void,
  ) {
    this.#directory = directory;
    this.#filePath = filePath;
    this.#releaseReservation = releaseReservation;
  }

  async *open(): AsyncIterable<Uint8Array> {
    if (this.#disposed) throw new Error("Request body was disposed");
    for await (const chunk of createReadStream(this.#filePath, { highWaterMark: 256 * 1024 })) {
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
  }

  async readText(maxBytes: number, onReadProgress?: () => void): Promise<string> {
    if (this.#disposed) throw new Error("Request body was disposed");
    if (this.byteLength > maxBytes) throw bodyTooLargeError();
    const chunks: Uint8Array[] = [];
    for await (const chunk of this.open()) {
      chunks.push(chunk);
      onReadProgress?.();
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      await rm(this.#directory, { recursive: true, force: true }).catch(() => undefined);
    } finally {
      this.#releaseReservation();
    }
  }
}

async function createSpool(
  root: string,
): Promise<{ directory: string; filePath: string; handle: FileHandle }> {
  const directory = await mkdtemp(join(root, "codex-switcher-body-"));
  try {
    const filePath = join(directory, "request.json");
    const handle = await open(filePath, "wx", 0o600);
    return { directory, filePath, handle };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function collectReplayableJsonBody(
  source: AsyncIterable<Uint8Array | string>,
  options: CollectReplayableJsonBodyOptions = {},
): Promise<ReplayableJsonBody> {
  const writer = new ReplayableJsonBodyWriter(options);
  try {
    for await (const rawChunk of source) {
      await writer.write(rawChunk);
    }
    return await writer.finish();
  } catch (error) {
    await writer.abort();
    throw error;
  }
}

export function isReplayableJsonBody(value: unknown): value is ReplayableJsonBody {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { readonly kind?: unknown }).kind === "replayable-json"
  );
}

export async function materializeReplayableJsonBody(
  body: ReplayableJsonBody,
  maxBytes = DEFAULT_MAX_MATERIALIZED_BODY_BYTES,
  onReadProgress?: () => void,
): Promise<Record<string, unknown> | null> {
  if (body.byteLength > maxBytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await body.readText(maxBytes, onReadProgress));
  } catch (error) {
    if (
      error instanceof SyntaxError ||
      (error instanceof TypeError &&
        "code" in error &&
        error.code === "ERR_ENCODING_INVALID_ENCODED_DATA")
    )
      throw invalidJsonError();
    // Keep filesystem errors distinct from malformed JSON.
    throw error;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw invalidJsonError();
  }
  return parsed as Record<string, unknown>;
}
