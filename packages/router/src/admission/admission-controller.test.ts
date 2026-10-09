import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AdmissionRejectedError,
  WorkAdmissionController,
  type AdmissionMetrics,
} from "./admission-controller.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("WorkAdmissionController", () => {
  it("admits up to the active limit and promotes queued work in FIFO order", async () => {
    const controller = new WorkAdmissionController({ maxActive: 1, maxQueued: 2 });
    const first = await controller.acquire({ requestId: "first" });
    const order: string[] = [];
    const secondPromise = controller
      .acquire({ requestId: "second" })
      .then((lease) => (order.push(lease.requestId), lease));
    const thirdPromise = controller
      .acquire({ requestId: "third" })
      .then((lease) => (order.push(lease.requestId), lease));

    expect(controller.metrics).toMatchObject({ active: 1, queued: 2, peakQueued: 2 });
    first.release();
    const second = await secondPromise;
    expect(order).toEqual(["second"]);
    second.release();
    const third = await thirdPromise;
    expect(order).toEqual(["second", "third"]);
    third.release();

    expect(controller.metrics).toMatchObject({
      active: 0,
      queued: 0,
      admittedTotal: 3,
      releasedTotal: 3,
      peakActive: 1,
    });
  });

  it("rejects queue overflow without creating unbounded waiters", async () => {
    const controller = new WorkAdmissionController({ maxActive: 1, maxQueued: 1 });
    const first = await controller.acquire({ requestId: "first" });
    const queued = controller.acquire({ requestId: "queued" });
    const overflow = controller.acquire({ requestId: "overflow" });

    await expect(overflow).rejects.toMatchObject({ code: "queue-full" });
    expect(controller.metrics).toMatchObject({ active: 1, queued: 1, saturated: true });
    first.release();
    (await queued).release();
    expect(controller.metrics.rejectedTotal["queue-full"]).toBe(1);
  });

  it("removes an aborted queued acquisition and preserves the active owner", async () => {
    const controller = new WorkAdmissionController({ maxActive: 1, maxQueued: 1 });
    const first = await controller.acquire({ requestId: "first" });
    const abortController = new AbortController();
    const queued = controller.acquire({ requestId: "queued", signal: abortController.signal });
    abortController.abort();

    await expect(queued).rejects.toMatchObject({ code: "cancelled" });
    expect(controller.metrics).toMatchObject({ active: 1, queued: 0 });
    first.release();
    await expect(controller.waitForIdle()).resolves.toBeUndefined();
  });

  it("times out queued acquisition and clears its queue slot", async () => {
    vi.useFakeTimers();
    const controller = new WorkAdmissionController({
      maxActive: 1,
      maxQueued: 1,
      acquisitionTimeoutMs: 50,
    });
    const first = await controller.acquire({ requestId: "first" });
    const queued = controller.acquire({ requestId: "queued" });
    const assertion = expect(queued).rejects.toMatchObject({ code: "timed-out" });
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    expect(controller.metrics.queued).toBe(0);
    first.release();
  });

  it("makes leases idempotent and never releases another owner's slot", async () => {
    const controller = new WorkAdmissionController({ maxActive: 1 });
    const lease = await controller.acquire({ requestId: "first" });
    expect(lease.released).toBe(false);
    expect(lease.release()).toBe(true);
    expect(lease.released).toBe(true);
    expect(lease.release()).toBe(false);
    expect(controller.metrics).toMatchObject({ active: 0, releasedTotal: 1 });
  });

  it("bounds parked recovery requests without consuming active slots", async () => {
    const controller = new WorkAdmissionController({ maxActive: 1, maxParked: 1 });
    const lease = await controller.acquire({ requestId: "active" });
    expect(controller.park()).toBe(true);
    expect(controller.metrics).toMatchObject({ active: 1, parked: 1, maxParked: 1 });
    expect(controller.park()).toBe(false);
    lease.release();
    let drained = false;
    const shutdown = controller.shutdown().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    controller.unpark();
    await shutdown;
    expect(controller.metrics).toMatchObject({ state: "closed", active: 0, parked: 0 });
  });

  it("rejects queued and future work during shutdown, then drains active leases", async () => {
    const controller = new WorkAdmissionController({ maxActive: 1, maxQueued: 1 });
    const active = await controller.acquire({ requestId: "active" });
    const queued = controller.acquire({ requestId: "queued" });
    const shutdown = controller.shutdown();

    await expect(queued).rejects.toMatchObject({ code: "shutting-down" });
    await expect(controller.acquire({ requestId: "future" })).rejects.toMatchObject({
      code: "shutting-down",
    });
    expect(controller.metrics.state).toBe("draining");
    let drained = false;
    void shutdown.then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    active.release();
    await shutdown;
    expect(controller.metrics).toMatchObject({ state: "closed", active: 0, queued: 0 });
  });

  it("publishes bounded saturation metrics without request data", async () => {
    const observed: AdmissionMetrics[] = [];
    const controller = new WorkAdmissionController({
      maxActive: 1,
      maxQueued: 0,
      onMetrics: (metrics) => observed.push(metrics),
    });
    const lease = await controller.acquire({ requestId: "private-request-id" });
    await expect(controller.acquire({ requestId: "overflow" })).rejects.toBeInstanceOf(
      AdmissionRejectedError,
    );
    lease.release();

    expect(observed.some((metrics) => metrics.saturated)).toBe(true);
    expect(JSON.stringify(observed)).not.toContain("private-request-id");
  });

  it("does not let an observability failure leak or reject an admitted lease", async () => {
    const controller = new WorkAdmissionController({
      maxActive: 1,
      onMetrics: () => {
        throw new Error("metrics sink unavailable");
      },
    });
    const lease = await controller.acquire({ requestId: "first" });
    expect(controller.metrics.active).toBe(1);
    lease.release();
    await expect(controller.waitForIdle()).resolves.toBeUndefined();
  });

  it("rejects unsafe limits, timeouts, request IDs and pre-aborted work", async () => {
    expect(() => new WorkAdmissionController({ maxActive: 0 })).toThrow(RangeError);
    expect(() => new WorkAdmissionController({ maxQueued: -1 })).toThrow(RangeError);
    expect(() => new WorkAdmissionController({ acquisitionTimeoutMs: 0 })).toThrow(RangeError);
    const controller = new WorkAdmissionController();
    expect(() => controller.acquire({ requestId: "" })).toThrow(TypeError);
    const abortController = new AbortController();
    abortController.abort();
    await expect(
      controller.acquire({ requestId: "cancelled", signal: abortController.signal }),
    ).rejects.toMatchObject({ code: "cancelled" });
  });
});
