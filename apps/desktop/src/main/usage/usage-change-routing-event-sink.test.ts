import { accountId, requestId, type RoutingEvent } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import { UsageChangeRoutingEventSink } from "./usage-change-routing-event-sink.js";

const event = (kind: RoutingEvent["kind"]): RoutingEvent => ({
  requestId: requestId("11111111-1111-4111-8111-111111111111"),
  accountId: accountId("22222222-2222-4222-8222-222222222222"),
  occurredAt: "2026-07-24T16:00:00.000Z",
  kind,
});

describe("UsageChangeRoutingEventSink", () => {
  it("invalidates only summary-changing events after persistence", async () => {
    const order: string[] = [];
    const sink = new UsageChangeRoutingEventSink(
      {
        append: () => {
          order.push("persisted");
        },
      },
      () => order.push("notified"),
    );

    await sink.append(event("account-selected"));
    expect(order).toEqual(["persisted"]);
    order.length = 0;

    await sink.append(event("request-accepted"));
    expect(order).toEqual(["persisted", "notified"]);
    order.length = 0;

    await sink.append(event("active-account-changed"));
    expect(order).toEqual(["persisted", "notified"]);
    order.length = 0;

    await sink.append(event("request-completed"));
    expect(order).toEqual(["persisted", "notified"]);
  });

  it("does not notify when persistence fails and isolates notification failures", async () => {
    const notify = vi.fn();
    const failed = new UsageChangeRoutingEventSink(
      { append: () => Promise.reject(new Error("storage failed")) },
      notify,
    );
    await expect(failed.append(event("request-failed"))).rejects.toThrow("storage failed");
    expect(notify).not.toHaveBeenCalled();

    const isolated = new UsageChangeRoutingEventSink({ append: () => undefined }, () => {
      throw new Error("window closed");
    });
    await expect(isolated.append(event("request-completed"))).resolves.toBeUndefined();
  });
});
