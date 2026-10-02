import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AutomaticPoolQuotaProjection } from "../accounts/automatic-pool-quota.js";
import { CodexQuotaPoolOverlay } from "./codex-quota-pool-overlay.js";

interface MockSocket extends EventTarget {
  readonly url: string;
  readonly sent: string[];
  readonly closed: boolean;
  open(): void;
}

const sockets = vi.hoisted(() => ({ autoOpen: true, instances: [] as MockSocket[] }));

vi.mock("undici", () => ({
  WebSocket: class extends EventTarget implements MockSocket {
    public readonly sent: string[] = [];
    public closed = false;

    public constructor(public readonly url: string) {
      super();
      sockets.instances.push(this);
      if (sockets.autoOpen) queueMicrotask(() => this.open());
    }

    public open(): void {
      if (!this.closed) this.dispatchEvent(new Event("open"));
    }

    public send(payload: string): void {
      this.sent.push(payload);
      queueMicrotask(() => {
        const event = new Event("message");
        Object.defineProperty(event, "data", {
          value: JSON.stringify({ id: 1, result: { result: { value: { attached: true } } } }),
        });
        this.dispatchEvent(event);
      });
    }

    public close(): void {
      this.closed = true;
      this.dispatchEvent(new Event("close"));
    }
  },
}));

const projection: AutomaticPoolQuotaProjection = {
  poolMode: "paid",
  pinned: false,
  model: null,
  accountCount: 3,
  routableAccountCount: 3,
  freshAccountCount: 3,
  staleAccountCount: 0,
  short: { remainingPercent: 196, coveredAccountCount: 3, nextPartialResetAt: null },
  weekly: null,
  generatedAt: "2026-10-02T12:00:00.000Z",
};
const labels = { pool: "Pool", short: "5h", weekly: "1W", tooltip: "Pool quota" };
const activeServices = new Set<CodexQuotaPoolOverlay>();
const releasePending: Array<() => void> = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function targetResponse(port: number): Response {
  return new Response(
    JSON.stringify([
      {
        type: "page",
        url: "app://-/index.html",
        webSocketDebuggerUrl: `ws://127.0.0.1:${String(port)}/devtools/page/test`,
      },
    ]),
    { status: 200 },
  );
}

function harness(
  options: {
    readonly holdQuery?: boolean;
    readonly enabled?: boolean;
    readonly port?: number | null;
  } = {},
) {
  let automatic = true;
  let enabled = options.enabled ?? true;
  let port: number | null = options.port === undefined ? 9222 : options.port;
  let queryCount = 0;
  const readStarted = deferred<void>();
  const readResult = deferred<AutomaticPoolQuotaProjection>();
  const queryStarted = deferred<void>();
  const queryResult = deferred<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>((input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    queryCount += 1;
    queryStarted.resolve();
    return options.holdQuery === true && queryCount === 1
      ? queryResult.promise
      : Promise.resolve(targetResponse(Number(url.port)));
  });
  vi.stubGlobal("fetch", fetch);
  const read = vi.fn(() => {
    readStarted.resolve();
    return readResult.promise;
  });
  const overlay = new CodexQuotaPoolOverlay({
    source: { read },
    launchSession: { currentPort: () => port },
    isAutomaticMode: () => automatic,
    isEnabled: () => enabled,
    labels: () => labels,
  });
  activeServices.add(overlay);
  releasePending.push(
    () => readResult.resolve(projection),
    () => queryResult.resolve(targetResponse(9222)),
  );
  return {
    overlay,
    fetch,
    read,
    currentPort: () => port,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    readStarted,
    queryStarted,
    releaseRead: () => readResult.resolve(projection),
    releaseQuery: () => queryResult.resolve(targetResponse(9222)),
    drift: (kind: "mode" | "port" | "missing-port" | "disabled") => {
      if (kind === "mode") automatic = false;
      else if (kind === "disabled") enabled = false;
      else port = kind === "port" ? 9333 : null;
    },
    stop: async () => {
      await overlay.stop();
      activeServices.delete(overlay);
    },
  };
}

function injections(): MockSocket[] {
  return sockets.instances.filter((socket) =>
    socket.sent.some((payload) => payload.includes("const data = ")),
  );
}

function cleanups(): MockSocket[] {
  return sockets.instances.filter((socket) =>
    socket.sent.some(
      (payload) =>
        !payload.includes("const data = ") &&
        payload.includes("delete window.__codexSwitcherQuotaPool"),
    ),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  sockets.autoOpen = true;
  sockets.instances.length = 0;
});

afterEach(async () => {
  sockets.autoOpen = true;
  for (const release of releasePending.splice(0)) release();
  for (const socket of sockets.instances) socket.open();
  await Promise.all([...activeServices].map((service) => service.stop()));
  activeServices.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Codex quota-pool overlay lifecycle", () => {
  it("injects into a stable automatic session and removes the overlay on stop", async () => {
    const h = harness();
    h.overlay.start();
    await h.readStarted.promise;
    h.releaseRead();
    await vi.waitFor(() => expect(injections()).toHaveLength(1));
    await h.stop();

    expect(injections()[0]?.url).toBe("ws://127.0.0.1:9222/devtools/page/test");
    expect(cleanups()).toHaveLength(1);
    expect(sockets.instances.every((socket) => socket.closed)).toBe(true);
  });

  it.each(["mode", "port", "missing-port", "disabled"] as const)(
    "does not inject after %s drift during a projection read",
    async (kind) => {
      const h = harness();
      h.overlay.start();
      await h.readStarted.promise;
      h.drift(kind);
      h.releaseRead();
      await h.stop();

      expect(injections()).toHaveLength(0);
      if (kind === "port") expect(h.fetch.mock.calls[0]?.[0]).toContain(":9333/");
      if (kind === "missing-port") expect(h.fetch).not.toHaveBeenCalled();
    },
  );

  it.each(["mode", "port", "missing-port", "disabled"] as const)(
    "does not open an injection socket after %s drift during target discovery",
    async (kind) => {
      const h = harness({ holdQuery: true });
      h.overlay.start();
      h.releaseRead();
      await h.queryStarted.promise;
      h.drift(kind);
      h.releaseQuery();
      await h.stop();

      expect(injections()).toHaveLength(0);
      expect(sockets.instances).toHaveLength(kind === "missing-port" ? 0 : 1);
    },
  );

  it.each(["mode", "port", "missing-port", "disabled"] as const)(
    "closes without sending Runtime.evaluate after %s drift while a socket opens",
    async (kind) => {
      sockets.autoOpen = false;
      const h = harness();
      h.overlay.start();
      h.releaseRead();
      await vi.waitFor(() => expect(sockets.instances).toHaveLength(1));
      const pendingSocket = sockets.instances[0]!;
      h.drift(kind);
      sockets.autoOpen = true;
      pendingSocket.open();
      await h.stop();

      expect(pendingSocket.sent).toEqual([]);
      expect(pendingSocket.closed).toBe(true);
      expect(injections()).toHaveLength(0);
    },
  );

  it.each(["mode", "port", "disabled"] as const)(
    "keeps stop cleanup available after %s drift",
    async (kind) => {
      const h = harness();
      h.overlay.start();
      h.releaseRead();
      await vi.waitFor(() => expect(injections()).toHaveLength(1));
      h.drift(kind);
      await h.stop();

      expect(cleanups()).toHaveLength(1);
      expect(cleanups()[0]?.url).toBe(
        `ws://127.0.0.1:${kind === "port" ? "9333" : "9222"}/devtools/page/test`,
      );
    },
  );

  it("does not read projections or inject while the saved preference is disabled", async () => {
    const h = harness({ enabled: false });
    h.overlay.start();
    await Promise.resolve();

    expect(h.read).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(injections()).toHaveLength(0);
    await h.stop();
  });

  it("drains an active read before disabled-preference cleanup without clearing the launch port", async () => {
    const h = harness();
    h.overlay.start();
    await h.readStarted.promise;
    h.setEnabled(false);
    const completed = vi.fn();
    const changed = h.overlay.refreshPreference().then(completed);
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();

    h.releaseRead();
    await changed;

    expect(injections()).toHaveLength(0);
    expect(cleanups()).toHaveLength(1);
    expect(h.currentPort()).toBe(9222);
    expect(cleanups()[0]?.url).toBe("ws://127.0.0.1:9222/devtools/page/test");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.read).toHaveBeenCalledOnce();
    expect(injections()).toHaveLength(0);
    await h.stop();
  });

  it("removes an existing row on disable and can resume on the same tracked launch port", async () => {
    const h = harness();
    h.overlay.start();
    h.releaseRead();
    await vi.waitFor(() => expect(injections()).toHaveLength(1));

    h.setEnabled(false);
    await h.overlay.refreshPreference();
    expect(cleanups()).toHaveLength(1);
    expect(h.currentPort()).toBe(9222);

    h.setEnabled(true);
    await h.overlay.refreshPreference();
    expect(injections()).toHaveLength(2);
    expect(h.read).toHaveBeenCalledTimes(2);
    expect(injections()[1]?.url).toBe("ws://127.0.0.1:9222/devtools/page/test");
    await h.stop();
  });

  it("starts a projection read when enabled again with an existing port", async () => {
    const h = harness({ enabled: false });
    h.overlay.start();
    h.setEnabled(true);
    const changed = h.overlay.refreshPreference();
    await h.readStarted.promise;
    h.releaseRead();
    await changed;

    expect(injections()).toHaveLength(1);
    expect(h.currentPort()).toBe(9222);
    await h.stop();
  });

  it("cannot attach merely by enabling the preference when no launch port is tracked", async () => {
    const h = harness({ enabled: false, port: null });
    h.overlay.start();
    h.setEnabled(true);
    await h.overlay.refreshPreference();

    expect(h.read).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(sockets.instances).toHaveLength(0);
    expect(h.currentPort()).toBeNull();
    await h.stop();
  });
});
