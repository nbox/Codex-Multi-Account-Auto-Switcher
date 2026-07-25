import { describe, expect, it } from "vitest";

import { ServiceLifecycle, type LifecycleService } from "./service-lifecycle.js";

function service(name: string, events: string[], failOn?: "start" | "stop"): LifecycleService {
  return {
    name,
    start() {
      events.push(`start:${name}`);
      if (failOn === "start") throw new Error(`${name} start failed`);
    },
    stop() {
      events.push(`stop:${name}`);
      if (failOn === "stop") throw new Error(`${name} stop failed`);
    },
  };
}

describe("ServiceLifecycle", () => {
  it("starts in declaration order and stops in reverse order", async () => {
    const events: string[] = [];
    const lifecycle = new ServiceLifecycle([
      service("storage", events),
      service("router", events),
      service("ipc", events),
    ]);

    await lifecycle.start();
    expect(lifecycle.state).toBe("running");
    await lifecycle.stop();

    expect(events).toEqual([
      "start:storage",
      "start:router",
      "start:ipc",
      "stop:ipc",
      "stop:router",
      "stop:storage",
    ]);
    expect(lifecycle.state).toBe("stopped");
  });

  it("rolls back already-started services after a startup failure", async () => {
    const events: string[] = [];
    const lifecycle = new ServiceLifecycle([
      service("first", events),
      service("second", events, "start"),
      service("never", events),
    ]);

    await expect(lifecycle.start()).rejects.toThrow("second start failed");
    expect(events).toEqual(["start:first", "start:second", "stop:first"]);
    expect(lifecycle.state).toBe("stopped");
  });

  it("attempts every reverse-order stop and reports collected failures", async () => {
    const events: string[] = [];
    const lifecycle = new ServiceLifecycle([
      service("first", events, "stop"),
      service("second", events, "stop"),
    ]);
    await lifecycle.start();

    await expect(lifecycle.stop()).rejects.toThrow("failed to stop cleanly");
    expect(events.slice(-2)).toEqual(["stop:second", "stop:first"]);
    expect(lifecycle.state).toBe("stopped");
  });
});
