import { describe, expect, it, vi } from "vitest";

import {
  accountId,
  type AccountQuotaSnapshot,
  type QuotaSnapshotRepository,
} from "@codex-switcher/core";

import { RoutedQuotaObserver } from "./routed-quota-observer.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000311");
const OBSERVED_AT = "2026-07-28T00:00:00.000Z";

class MemorySnapshots implements QuotaSnapshotRepository {
  public latest: AccountQuotaSnapshot | null = null;
  public readonly saved: AccountQuotaSnapshot[] = [];

  public latestForAccount(): Promise<AccountQuotaSnapshot | null> {
    return Promise.resolve(this.latest);
  }

  public save(snapshot: AccountQuotaSnapshot): Promise<void> {
    this.saved.push(snapshot);
    this.latest = snapshot;
    return Promise.resolve();
  }
}

function observation(observedAt = OBSERVED_AT, usedPercent = "25") {
  return {
    accountId: ACCOUNT_ID,
    model: "gpt-5.6-sol",
    status: 200,
    observedAt,
    headers: {
      "x-codex-primary-used-percent": usedPercent,
      "x-codex-primary-window-minutes": "10080",
      "x-codex-primary-reset-after-seconds": "3600",
    },
  } as const;
}

describe("RoutedQuotaObserver", () => {
  it("persists changed routed quota headers and preserves reset credits", async () => {
    const snapshots = new MemorySnapshots();
    snapshots.latest = {
      accountId: ACCOUNT_ID,
      windows: [],
      resetCredits: { availableCount: 1 },
      capturedAt: "2026-07-27T23:55:00.000Z",
      staleAfter: "2026-07-28T00:00:00.000Z",
    };
    const observer = new RoutedQuotaObserver(snapshots);

    await expect(observer.observe(observation())).resolves.toBe(true);

    expect(snapshots.saved).toHaveLength(1);
    expect(snapshots.saved[0]).toMatchObject({
      accountId: ACCOUNT_ID,
      modelFamily: "gpt-5.6-sol",
      resetCredits: { availableCount: 1 },
      capturedAt: OBSERVED_AT,
      windows: [
        expect.objectContaining({
          kind: "weekly",
          usedPercent: 25,
          remainingPercent: 75,
          source: "response-headers",
        }),
      ],
    });
  });

  it("deduplicates unchanged headers but immediately persists changed values", async () => {
    const snapshots = new MemorySnapshots();
    const observer = new RoutedQuotaObserver(snapshots);

    await expect(observer.observe(observation())).resolves.toBe(true);
    await expect(observer.observe(observation("2026-07-28T00:01:00.000Z"))).resolves.toBe(false);
    await expect(observer.observe(observation("2026-07-28T00:02:00.000Z", "26"))).resolves.toBe(
      true,
    );
    await expect(observer.observe(observation("2026-07-28T00:06:00.000Z", "26"))).resolves.toBe(
      true,
    );

    expect(snapshots.saved).toHaveLength(3);
  });

  it("does not treat opaque turn-state changes as quota changes", async () => {
    const snapshots = new MemorySnapshots();
    const observer = new RoutedQuotaObserver(snapshots);

    await expect(
      observer.observe({
        ...observation(),
        headers: { ...observation().headers, "x-codex-turn-state": "state-1" },
      }),
    ).resolves.toBe(true);
    await expect(
      observer.observe({
        ...observation("2026-07-28T00:01:00.000Z"),
        headers: { ...observation().headers, "x-codex-turn-state": "state-2" },
      }),
    ).resolves.toBe(false);

    expect(snapshots.saved).toHaveLength(1);
  });

  it("ignores non-quota, failed and older observations", async () => {
    const snapshots = new MemorySnapshots();
    snapshots.latest = {
      accountId: ACCOUNT_ID,
      windows: [],
      capturedAt: "2026-07-28T00:10:00.000Z",
      staleAfter: "2026-07-28T00:15:00.000Z",
    };
    const observer = new RoutedQuotaObserver(snapshots);

    await expect(observer.observe({ ...observation(), status: 429 })).resolves.toBe(false);
    await expect(
      observer.observe({
        ...observation(),
        headers: { "content-type": "text/event-stream" },
      }),
    ).resolves.toBe(false);
    await expect(observer.observe(observation())).resolves.toBe(false);
    expect(snapshots.saved).toHaveLength(0);
  });

  it("allows a failed persistence attempt to be retried", async () => {
    const snapshots = new MemorySnapshots();
    const save = vi
      .spyOn(snapshots, "save")
      .mockRejectedValueOnce(new Error("write failed"))
      .mockImplementation((snapshot) => {
        snapshots.saved.push(snapshot);
        snapshots.latest = snapshot;
        return Promise.resolve();
      });
    const observer = new RoutedQuotaObserver(snapshots);

    await expect(observer.observe(observation())).rejects.toThrow("write failed");
    await expect(observer.observe(observation())).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
