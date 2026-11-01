import { Worker } from "node:worker_threads";
import type { SessionHistoryStatusResponse } from "@codex-switcher/shared-ipc";

export type HistoryReadReply =
  { readonly status: SessionHistoryStatusResponse } | { readonly failed: true };

export interface HistoryReadWorkerPort {
  postMessage(message: "read"): void;
  on(event: "message", listener: (reply: HistoryReadReply) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  terminate(): Promise<number>;
  unref(): void;
}

/** One read-only worker and one coalesced request; never fabricate a cold snapshot. */
export class SessionHistoryReadWorker {
  #worker: HistoryReadWorkerPort | null = null;
  #pending: {
    resolve: (value: SessionHistoryStatusResponse) => void;
    reject: (error: Error) => void;
    promise: Promise<SessionHistoryStatusResponse>;
  } | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  #draining: Promise<void> | null = null;

  public constructor(
    private readonly codexHome: string,
    private readonly createWorker: (codexHome: string) => HistoryReadWorkerPort = (home) =>
      new Worker(new URL("./session-history-read-worker.js", import.meta.url), {
        workerData: { codexHome: home },
      }),
  ) {}

  public read(): Promise<SessionHistoryStatusResponse> {
    if (this.#closed) return Promise.reject(new Error("History reader is closed"));
    if (this.#draining !== null) return this.#draining.then(() => this.read());
    if (this.#pending !== null) return this.#pending.promise;
    let resolve!: (value: SessionHistoryStatusResponse) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<SessionHistoryStatusResponse>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.#pending = { resolve, reject, promise };
    try {
      if (this.#worker === null) {
        const worker = this.createWorker(this.codexHome);
        this.#worker = worker;
        worker.on("message", (reply) => {
          if (this.#worker !== worker) return;
          clearTimeout(this.#timer);
          const pending = this.#pending;
          this.#pending = null;
          if ("failed" in reply) pending?.reject(new Error("History read failed"));
          else pending?.resolve(reply.status);
        });
        worker.on("error", () => {
          if (this.#worker === worker) void this.#fail();
        });
        worker.on("exit", () => {
          if (this.#worker === worker) void this.#fail();
        });
        worker.unref();
      }
      this.#timer = setTimeout(() => {
        void this.#fail();
      }, 120_000);
      this.#timer.unref();
      this.#worker.postMessage("read");
    } catch {
      void this.#fail();
    }
    return promise;
  }

  public async close(): Promise<void> {
    this.#closed = true;
    await this.#fail();
  }

  async #fail(): Promise<void> {
    clearTimeout(this.#timer);
    this.#pending?.reject(new Error("History reader unavailable"));
    this.#pending = null;
    const worker = this.#worker;
    this.#worker = null;
    if (worker === null) {
      await this.#draining;
      return;
    }
    const draining = worker.terminate().then(
      () => undefined,
      () => undefined,
    );
    this.#draining = draining;
    await draining;
    if (this.#draining === draining) this.#draining = null;
  }
}
