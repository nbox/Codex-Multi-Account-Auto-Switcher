import { isAccountScopedReference } from "./account-scoped-references.js";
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
const MAX_INSPECTED_SCALAR_BYTES = 8 * 1024;

export interface TopLevelJsonMetadata {
  readonly model?: string;
  readonly previousResponseId?: string | null;
  readonly promptCacheKey?: string;
  /** False only when the bounded ingress inspector completed its reference scan. */
  readonly accountScopedReferences?: boolean;
}

export interface ReplayableJsonBody {
  readonly kind: "replayable-json";
  readonly byteLength: number;
  readonly metadata: TopLevelJsonMetadata;
  readonly storage: "memory" | "file";
  open(signal?: AbortSignal): AsyncIterable<Uint8Array>;
  readText(maxBytes: number): Promise<string>;
  dispose(): Promise<void>;
}

export interface CollectReplayableJsonBodyOptions {
  readonly maxBytes?: number;
  readonly memoryBytes?: number;
  readonly signal?: AbortSignal;
  readonly temporaryRoot?: string;
  readonly spoolBudget?: ReplayableBodySpoolBudget;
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

export class ReplayableJsonBodyWriter {
  readonly #maxBytes: number;
  readonly #memoryBytes: number;
  readonly #signal: AbortSignal | undefined;
  readonly #temporaryRoot: string;
  readonly #spoolBudget: ReplayableBodySpoolBudget;
  readonly #inspector = new TopLevelJsonInspector();
  readonly #memoryChunks: Uint8Array[] = [];
  #total = 0;
  #spool: { directory: string; filePath: string; handle: FileHandle } | undefined;
  #finished = false;
  #deferredFailure: Error | undefined;
  #reservedSpoolBytes = 0;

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
  }

  get byteLength(): number {
    return this.#total;
  }

  async write(rawChunk: Uint8Array | string): Promise<void> {
    if (this.#finished) throw new Error("Request body writer was already finished");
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
    if (this.#spool === undefined) {
      this.#spool = await createSpool(this.#temporaryRoot, this.#maxBytes);
      for (const buffered of this.#memoryChunks) await this.#writeSpool(buffered);
      this.#memoryChunks.length = 0;
    }
    await this.#writeSpool(chunk);
  }

  async finish(): Promise<ReplayableJsonBody> {
    if (this.#finished) throw new Error("Request body writer was already finished");
    this.#finished = true;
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
    await this.#cleanup();
  }

  async #cleanup(): Promise<void> {
    await this.#spool?.handle.close().catch(() => undefined);
    if (this.#spool !== undefined) {
      await rm(this.#spool.directory, { recursive: true, force: true }).catch(() => undefined);
    }
    this.#releaseSpoolReservation();
  }

  async #writeSpool(chunk: Uint8Array): Promise<void> {
    if (this.#spool === undefined) throw new Error("Request spool was not initialized");
    this.#spoolBudget.reserve(chunk.byteLength);
    this.#reservedSpoolBytes += chunk.byteLength;
    let offset = 0;
    while (offset < chunk.byteLength) {
      const result = await this.#spool.handle.write(chunk, offset, chunk.byteLength - offset, null);
      if (result.bytesWritten <= 0) throw new Error("Request spool write made no progress");
      offset += result.bytesWritten;
    }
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
  accountScopedReferences?: boolean;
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
  #nestedString: string | undefined;
  #scopedValueKey: string | undefined;
  #capturedValueKey: string | undefined;

  write(chunk: Uint8Array): void {
    for (const byte of chunk) this.#writeByte(byte);
  }

  finish(): TopLevelJsonMetadata {
    if (this.#inString || this.#nestedDepth !== 0 || this.#state !== "done") {
      throw invalidJsonError();
    }
    return { accountScopedReferences: false, ...this.#metadata };
  }

  #startString(purpose: StringPurpose): void {
    this.#inString = true;
    this.#stringPurpose = purpose;
    this.#escaped = false;
    this.#captured = [];
    this.#captureTruncated = false;
  }

  #capture(byte: number): void {
    if (this.#captureTruncated) return;
    const limit = this.#stringPurpose === "nested" ? 128 : MAX_INSPECTED_SCALAR_BYTES;
    if (this.#captured.length >= limit) {
      this.#captureTruncated = true;
      this.#captured = [];
      return;
    }
    this.#captured.push(byte);
  }

  #finishString(): void {
    const decoded = decodedJsonString(this.#captured, this.#captureTruncated);
    this.#inString = false;
    if (this.#stringPurpose === "nested") {
      if (
        this.#capturedValueKey !== undefined &&
        isAccountScopedReference(this.#capturedValueKey, decoded)
      )
        this.#metadata.accountScopedReferences = true;
      this.#capturedValueKey = undefined;
      this.#nestedString = decoded;
      return;
    }
    if (this.#stringPurpose === "root-key") {
      if (decoded === undefined) throw invalidJsonError();
      this.#rootKey = decoded;
      if (isAccountScopedReference(decoded, true)) this.#metadata.accountScopedReferences = true;
      this.#state = "colon";
      return;
    }
    if (this.#stringPurpose === "root-value") {
      if (decoded !== undefined) this.#recordRootString(decoded);
      this.#state = "comma-or-end";
    }
  }

  #recordRootString(value: string): void {
    if (this.#rootKey !== undefined && isAccountScopedReference(this.#rootKey, value))
      this.#metadata.accountScopedReferences = true;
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
    if (isWhitespace(byte)) return;
    if (byte === 0x3a && this.#nestedString !== undefined) {
      if (isAccountScopedReference(this.#nestedString, true))
        this.#metadata.accountScopedReferences = true;
      this.#scopedValueKey = this.#nestedString;
    } else {
      const valueKey = this.#scopedValueKey;
      this.#scopedValueKey = undefined;
      if (byte === 0x22) {
        this.#capturedValueKey = valueKey;
        this.#nestedString = undefined;
        this.#startString("nested");
        return;
      }
    }
    this.#nestedString = undefined;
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

  open(signal?: AbortSignal): AsyncIterable<Uint8Array> {
    if (this.#disposed) throw new Error("Request body was disposed");
    return Readable.from([this.#bytes], { signal });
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

  async *open(signal?: AbortSignal): AsyncIterable<Uint8Array> {
    if (this.#disposed) throw new Error("Request body was disposed");
    for await (const chunk of createReadStream(this.#filePath, {
      highWaterMark: 256 * 1024,
      signal,
    })) {
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
  }

  async readText(maxBytes: number): Promise<string> {
    if (this.#disposed) throw new Error("Request body was disposed");
    if (this.byteLength > maxBytes) throw bodyTooLargeError();
    const chunks: Uint8Array[] = [];
    for await (const chunk of this.open()) chunks.push(chunk);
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

async function ensureSpoolCapacity(directory: string, maximumBodyBytes: number): Promise<void> {
  const statistics = await statfs(directory);
  const available = statistics.bavail * statistics.bsize;
  if (available < maximumBodyBytes + MINIMUM_SPOOL_HEADROOM_BYTES) {
    throw new Error("spool-capacity-exhausted");
  }
}

async function createSpool(
  root: string,
  maximumBodyBytes: number,
): Promise<{ directory: string; filePath: string; handle: FileHandle }> {
  const directory = await mkdtemp(join(root, "codex-switcher-body-"));
  try {
    await ensureSpoolCapacity(directory, maximumBodyBytes);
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
): Promise<Record<string, unknown> | null> {
  if (body.byteLength > maxBytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await body.readText(maxBytes));
  } catch {
    throw invalidJsonError();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw invalidJsonError();
  }
  return parsed as Record<string, unknown>;
}
