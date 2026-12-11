import { Worker } from "node:worker_threads";

import {
  LocalUsageReadError,
  type LocalUsageReadMessage,
  type LocalUsageReadReply,
  type LocalUsageReadRequest,
  type LocalUsageReadSnapshot,
  type LocalUsageStorageRequest,
  type LocalUsageStorageSnapshot,
} from "./usage-summary-read-worker-protocol.js";

const LOCAL_USAGE_READ_TIMEOUT_MS = 30_000;

export interface LocalUsageReadWorkerPort {
  postMessage(message: LocalUsageReadMessage): void;
  on(event: "message", listener: (reply: LocalUsageReadReply) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  terminate(): Promise<number>;
  unref(): void;
}

export type LocalUsageReadWorkerFactory = (databasePath: string) => LocalUsageReadWorkerPort;

interface PendingRead {
  readonly id: number;
  readonly request: LocalUsageReadRequest | LocalUsageStorageRequest;
  readonly promise: Promise<LocalUsageReadSnapshot | LocalUsageStorageSnapshot>;
  readonly resolve: (snapshot: LocalUsageReadSnapshot | LocalUsageStorageSnapshot) => void;
  readonly reject: (error: Error) => void;
}

function sameRequest(left: PendingRead["request"], right: PendingRead["request"]): boolean {
  if (left.budgetBytes !== right.budgetBytes) return false;
  if (!("startAt" in left)) return !("startAt" in right);
  return "startAt" in right && left.startAt === right.startAt && left.endAt === right.endAt;
}

function createWorker(databasePath: string): LocalUsageReadWorkerPort {
  return new Worker(new URL("./usage-summary-read-worker.js", import.meta.url), {
    workerData: { databasePath },
  });
}

/** One active read and at most one queued range. No SQL runs on the caller's thread. */
export class LocalUsageReadWorker {
  #worker: LocalUsageReadWorkerPort | null = null;
  #active: PendingRead | null = null;
  #queued: PendingRead | null = null;
  #nextId = 0;
  #closed = false;
  #closing: Promise<void> | null = null;
  #draining: Promise<void> | null = null;
  #deadline: ReturnType<typeof setTimeout> | null = null;

  public constructor(
    private readonly databasePath: string,
    private readonly workerFactory: LocalUsageReadWorkerFactory = createWorker,
  ) {}

  public read(request: LocalUsageReadRequest): Promise<LocalUsageReadSnapshot> {
    // #receive validates the reply shape against the request kind.
    return this.#read(request) as Promise<LocalUsageReadSnapshot>;
  }

  public readStorage(budgetBytes: number): Promise<LocalUsageStorageSnapshot> {
    return this.#read({ budgetBytes });
  }

  #read(request: PendingRead["request"]): PendingRead["promise"] {
    if (this.#closed) return Promise.reject(new LocalUsageReadError("CLOSED"));
    if (this.#active !== null && sameRequest(this.#active.request, request)) {
      return this.#active.promise;
    }
    if (this.#queued !== null && sameRequest(this.#queued.request, request)) {
      return this.#queued.promise;
    }
    let resolve!: PendingRead["resolve"];
    let reject!: PendingRead["reject"];
    const promise = new Promise<LocalUsageReadSnapshot | LocalUsageStorageSnapshot>(
      (resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      },
    );
    const pending = { id: ++this.#nextId, request: { ...request }, promise, resolve, reject };
    if (this.#active === null) this.#start(pending);
    else {
      this.#queued?.reject(new LocalUsageReadError("SUPERSEDED"));
      this.#queued = pending;
    }
    return promise;
  }

  public close(): Promise<void> {
    if (this.#closing !== null) return this.#closing;
    this.#closed = true;
    this.#rejectReads(new LocalUsageReadError("CLOSED"));
    const worker = this.#worker;
    this.#worker = null;
    this.#closing = Promise.all([
      this.#draining,
      worker === null ? Promise.resolve() : worker.terminate(),
    ]).then(() => undefined);
    return this.#closing;
  }

  #start(pending: PendingRead): void {
    this.#active = pending;
    if (this.#draining !== null) {
      void this.#draining.then(() => {
        if (!this.#closed && this.#active === pending) this.#send(pending);
      });
      return;
    }
    this.#send(pending);
  }

  #send(pending: PendingRead): void {
    try {
      if (this.#worker === null) {
        const worker = this.workerFactory(this.databasePath);
        this.#worker = worker;
        worker.on("message", (reply) => this.#receive(worker, reply));
        worker.on("error", () => this.#failed(worker));
        worker.on("exit", () => this.#failed(worker));
        worker.unref();
      }
      const worker = this.#worker;
      this.#deadline = setTimeout(() => this.#failed(worker), LOCAL_USAGE_READ_TIMEOUT_MS);
      this.#deadline.unref();
      this.#worker.postMessage({ id: pending.id, request: pending.request });
    } catch {
      if (this.#worker === null) this.#rejectReads(new LocalUsageReadError("FAILED"));
      else this.#failed(this.#worker);
    }
  }

  #receive(worker: LocalUsageReadWorkerPort, reply: LocalUsageReadReply): void {
    if (this.#worker !== worker || this.#active?.id !== reply.id) return;
    this.#clearDeadline();
    const pending = this.#active;
    this.#active = null;
    if ("failed" in reply || "startAt" in pending.request !== "routingUsage" in reply.snapshot) {
      pending.reject(new LocalUsageReadError("FAILED"));
    } else pending.resolve(reply.snapshot);
    const queued = this.#queued;
    this.#queued = null;
    if (queued !== null) this.#start(queued);
  }

  #failed(worker: LocalUsageReadWorkerPort): void {
    if (this.#worker !== worker) return;
    this.#worker = null;
    this.#rejectReads(new LocalUsageReadError("FAILED"));
    const draining = worker.terminate().then(
      () => undefined,
      () => undefined,
    );
    this.#draining = draining;
    void draining.then(() => {
      if (this.#draining === draining) this.#draining = null;
    });
  }

  #rejectReads(error: Error): void {
    this.#clearDeadline();
    this.#active?.reject(error);
    this.#queued?.reject(error);
    this.#active = null;
    this.#queued = null;
  }

  #clearDeadline(): void {
    if (this.#deadline !== null) clearTimeout(this.#deadline);
    this.#deadline = null;
  }
}
