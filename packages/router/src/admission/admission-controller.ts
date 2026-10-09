const DEFAULT_MAX_ACTIVE_REQUESTS = 16;
const DEFAULT_MAX_QUEUED_REQUESTS = 64;
const DEFAULT_MAX_PARKED_REQUESTS = 64;
const DEFAULT_ACQUISITION_TIMEOUT_MS = 10_000;
const MAX_ACTIVE_REQUESTS = 1_024;
const MAX_QUEUED_REQUESTS = 65_536;
const MAX_PARKED_REQUESTS = 65_536;
const MAX_ACQUISITION_TIMEOUT_MS = 300_000;
const MAX_REQUEST_ID_LENGTH = 256;

export type AdmissionControllerState = "accepting" | "draining" | "closed";
export type AdmissionRejectionCode = "queue-full" | "timed-out" | "cancelled" | "shutting-down";

export class AdmissionRejectedError extends Error {
  public constructor(public readonly code: AdmissionRejectionCode) {
    super(`HTTP work admission rejected: ${code}`);
    this.name = "AdmissionRejectedError";
  }
}

export interface AdmissionLease {
  readonly requestId: string;
  readonly released: boolean;
  release(): boolean;
}

export interface AdmissionMetrics {
  readonly state: AdmissionControllerState;
  readonly active: number;
  readonly queued: number;
  readonly parked: number;
  readonly maxActive: number;
  readonly maxQueued: number;
  readonly maxParked: number;
  readonly saturated: boolean;
  readonly peakActive: number;
  readonly peakQueued: number;
  readonly admittedTotal: number;
  readonly releasedTotal: number;
  readonly rejectedTotal: Readonly<Record<AdmissionRejectionCode, number>>;
}

export interface WorkAdmissionControllerOptions {
  readonly maxActive?: number;
  readonly maxQueued?: number;
  readonly maxParked?: number;
  readonly acquisitionTimeoutMs?: number;
  readonly onMetrics?: (metrics: AdmissionMetrics) => void;
}

export interface AdmissionAcquireOptions {
  readonly requestId: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

interface QueueEntry {
  readonly requestId: string;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (lease: AdmissionLease) => void;
  readonly reject: (error: AdmissionRejectedError) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  onAbort: (() => void) | undefined;
  settled: boolean;
}

function integerInRange(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${label} must be an integer from ${minimum} through ${maximum}`);
  }
  return value;
}

function validateRequestId(requestId: string): void {
  if (requestId.length === 0 || requestId.length > MAX_REQUEST_ID_LENGTH) {
    throw new TypeError("Admission request ID must be non-empty and bounded");
  }
}

class ControllerLease implements AdmissionLease {
  #released = false;

  public constructor(
    public readonly requestId: string,
    private readonly releaseOwner: () => void,
  ) {}

  public get released(): boolean {
    return this.#released;
  }

  public release(): boolean {
    if (this.#released) return false;
    this.#released = true;
    this.releaseOwner();
    return true;
  }
}

/**
 * Process-local FIFO admission for HTTP work. The queue and active set are
 * explicitly bounded, and every accepted unit is represented by an idempotent
 * lease that must cover the complete downstream stream lifetime.
 */
export class WorkAdmissionController {
  readonly #maxActive: number;
  readonly #maxQueued: number;
  readonly #maxParked: number;
  readonly #acquisitionTimeoutMs: number;
  readonly #onMetrics: ((metrics: AdmissionMetrics) => void) | undefined;
  readonly #queue: QueueEntry[] = [];
  readonly #idleWaiters = new Set<() => void>();
  readonly #rejectedTotal: Record<AdmissionRejectionCode, number> = {
    "queue-full": 0,
    "timed-out": 0,
    cancelled: 0,
    "shutting-down": 0,
  };
  #state: AdmissionControllerState = "accepting";
  #active = 0;
  #parked = 0;
  #peakActive = 0;
  #peakQueued = 0;
  #admittedTotal = 0;
  #releasedTotal = 0;

  public constructor(options: WorkAdmissionControllerOptions = {}) {
    this.#maxActive = integerInRange(
      options.maxActive ?? DEFAULT_MAX_ACTIVE_REQUESTS,
      1,
      MAX_ACTIVE_REQUESTS,
      "Maximum active admission",
    );
    this.#maxQueued = integerInRange(
      options.maxQueued ?? DEFAULT_MAX_QUEUED_REQUESTS,
      0,
      MAX_QUEUED_REQUESTS,
      "Maximum queued admission",
    );
    this.#maxParked = integerInRange(
      options.maxParked ?? DEFAULT_MAX_PARKED_REQUESTS,
      0,
      MAX_PARKED_REQUESTS,
      "Maximum parked recovery requests",
    );
    this.#acquisitionTimeoutMs = integerInRange(
      options.acquisitionTimeoutMs ?? DEFAULT_ACQUISITION_TIMEOUT_MS,
      1,
      MAX_ACQUISITION_TIMEOUT_MS,
      "Admission timeout",
    );
    this.#onMetrics = options.onMetrics;
  }

  public get metrics(): AdmissionMetrics {
    return {
      state: this.#state,
      active: this.#active,
      queued: this.#queue.length,
      parked: this.#parked,
      maxActive: this.#maxActive,
      maxQueued: this.#maxQueued,
      maxParked: this.#maxParked,
      saturated: this.#active >= this.#maxActive,
      peakActive: this.#peakActive,
      peakQueued: this.#peakQueued,
      admittedTotal: this.#admittedTotal,
      releasedTotal: this.#releasedTotal,
      rejectedTotal: { ...this.#rejectedTotal },
    };
  }

  public acquire(options: AdmissionAcquireOptions): Promise<AdmissionLease> {
    validateRequestId(options.requestId);
    const timeoutMs = integerInRange(
      options.timeoutMs ?? this.#acquisitionTimeoutMs,
      1,
      MAX_ACQUISITION_TIMEOUT_MS,
      "Admission acquisition timeout",
    );

    if (this.#state !== "accepting") {
      return this.#immediateRejection("shutting-down");
    }
    if (options.signal?.aborted === true) {
      return this.#immediateRejection("cancelled");
    }
    if (this.#active < this.#maxActive) {
      const lease = this.#admit(options.requestId);
      this.#notifyMetrics();
      return Promise.resolve(lease);
    }
    if (this.#queue.length >= this.#maxQueued) {
      return this.#immediateRejection("queue-full");
    }

    return new Promise<AdmissionLease>((resolve, reject) => {
      const entry: QueueEntry = {
        requestId: options.requestId,
        signal: options.signal,
        resolve,
        reject,
        timer: undefined,
        onAbort: undefined,
        settled: false,
      };
      entry.onAbort = () => this.#rejectQueued(entry, "cancelled");
      options.signal?.addEventListener("abort", entry.onAbort, { once: true });
      entry.timer = setTimeout(() => this.#rejectQueued(entry, "timed-out"), timeoutMs);
      this.#queue.push(entry);
      this.#peakQueued = Math.max(this.#peakQueued, this.#queue.length);
      if (options.signal?.aborted === true) entry.onAbort();
      else this.#notifyMetrics();
    });
  }

  /** Reserve a bounded logical recovery slot without consuming active work. */
  public park(): boolean {
    if (this.#state !== "accepting" || this.#parked >= this.#maxParked) return false;
    this.#parked += 1;
    this.#notifyMetrics();
    return true;
  }

  /** Release a previously reserved recovery slot. Idempotence is caller-owned. */
  public unpark(): void {
    if (this.#parked <= 0) throw new Error("Admission parked count underflow");
    this.#parked -= 1;
    this.#finishShutdownIfIdle();
    this.#notifyMetrics();
    this.#notifyIdleIfNeeded();
  }

  public shutdown(): Promise<void> {
    if (this.#state === "accepting") {
      this.#state = "draining";
      for (const entry of [...this.#queue]) this.#rejectQueued(entry, "shutting-down", false);
      this.#finishShutdownIfIdle();
      this.#notifyMetrics();
    }
    return this.waitForIdle();
  }

  public waitForIdle(): Promise<void> {
    if (this.#active === 0 && this.#queue.length === 0 && this.#parked === 0)
      return Promise.resolve();
    return new Promise((resolve) => this.#idleWaiters.add(resolve));
  }

  #immediateRejection(code: AdmissionRejectionCode): Promise<never> {
    this.#rejectedTotal[code] += 1;
    this.#notifyMetrics();
    return Promise.reject(new AdmissionRejectedError(code));
  }

  #admit(requestId: string): AdmissionLease {
    this.#active += 1;
    this.#peakActive = Math.max(this.#peakActive, this.#active);
    this.#admittedTotal += 1;
    return new ControllerLease(requestId, () => this.#release());
  }

  #release(): void {
    if (this.#active <= 0) throw new Error("Admission active count underflow");
    this.#active -= 1;
    this.#releasedTotal += 1;
    if (this.#state === "accepting") this.#promoteQueued();
    this.#finishShutdownIfIdle();
    this.#notifyMetrics();
    this.#notifyIdleIfNeeded();
  }

  #promoteQueued(): void {
    while (this.#active < this.#maxActive) {
      const entry = this.#queue.shift();
      if (entry === undefined) return;
      if (entry.settled) continue;
      entry.settled = true;
      this.#cleanupEntry(entry);
      entry.resolve(this.#admit(entry.requestId));
    }
  }

  #rejectQueued(entry: QueueEntry, code: AdmissionRejectionCode, notify = true): void {
    if (entry.settled) return;
    entry.settled = true;
    const index = this.#queue.indexOf(entry);
    if (index >= 0) this.#queue.splice(index, 1);
    this.#cleanupEntry(entry);
    this.#rejectedTotal[code] += 1;
    entry.reject(new AdmissionRejectedError(code));
    if (notify) this.#notifyMetrics();
    this.#notifyIdleIfNeeded();
  }

  #cleanupEntry(entry: QueueEntry): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    if (entry.onAbort !== undefined) entry.signal?.removeEventListener("abort", entry.onAbort);
    entry.timer = undefined;
    entry.onAbort = undefined;
  }

  #finishShutdownIfIdle(): void {
    if (
      this.#state === "draining" &&
      this.#active === 0 &&
      this.#queue.length === 0 &&
      this.#parked === 0
    ) {
      this.#state = "closed";
    }
  }

  #notifyIdleIfNeeded(): void {
    if (this.#active !== 0 || this.#queue.length !== 0 || this.#parked !== 0) return;
    for (const resolve of this.#idleWaiters) resolve();
    this.#idleWaiters.clear();
  }

  #notifyMetrics(): void {
    try {
      this.#onMetrics?.(this.metrics);
    } catch {
      // Observability must never change admission ownership or leak a lease.
    }
  }
}
