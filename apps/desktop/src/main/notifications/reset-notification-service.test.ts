import { accountId, type AccountQuotaSnapshot } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import {
  MetadataResetNotificationSource,
  ResetNotificationService,
  type ResetNotificationCandidate,
} from "./reset-notification-service.js";

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000091");
const NOW = new Date("2026-07-23T10:00:00.000Z");

describe("ResetNotificationService", () => {
  it("notifies once per reset window and removes expired dedupe keys", async () => {
    const candidate: ResetNotificationCandidate = {
      accountId: ACCOUNT,
      label: "owner@example.com",
      windowKind: "short",
      resetsAt: "2026-07-23T10:20:00.000Z",
    };
    const source = { listResetCandidates: vi.fn().mockResolvedValue([candidate]) };
    const sink = { show: vi.fn() };
    const service = new ResetNotificationService({
      source,
      sink,
      now: () => NOW,
      leadTimeMs: 30 * 60 * 1_000,
      pollIntervalMs: 60 * 1_000,
    });

    await service.checkNow();
    await service.checkNow();
    expect(sink.show).toHaveBeenCalledTimes(1);
    expect(sink.show).toHaveBeenCalledWith({
      title: "Quota reset approaching",
      body: "owner@example.com: the short window resets in 20 min.",
    });

    source.listResetCandidates.mockResolvedValueOnce([]).mockResolvedValueOnce([candidate]);
    await service.checkNow();
    await service.checkNow();
    expect(sink.show).toHaveBeenCalledTimes(2);
  });

  it("does not notify outside the configured horizon", async () => {
    const source = {
      listResetCandidates: vi.fn().mockResolvedValue([
        {
          accountId: ACCOUNT,
          label: "owner@example.com",
          windowKind: "weekly",
          resetsAt: "2026-07-24T10:00:00.000Z",
        },
      ] satisfies readonly ResetNotificationCandidate[]),
    };
    const sink = { show: vi.fn() };
    const service = new ResetNotificationService({ source, sink, now: () => NOW });
    await service.checkNow();
    expect(sink.show).not.toHaveBeenCalled();
  });
});

describe("MetadataResetNotificationSource", () => {
  it("projects only enabled-account reset metadata", async () => {
    const snapshot: AccountQuotaSnapshot = {
      accountId: ACCOUNT,
      windows: [
        {
          kind: "short",
          remainingPercent: 50,
          resetsAt: "2026-07-23T10:20:00.000Z",
          observedAt: "2026-07-23T09:00:00.000Z",
          source: "upstream",
          confidence: "exact",
        },
      ],
      capturedAt: "2026-07-23T09:00:00.000Z",
      staleAfter: "2026-07-23T11:00:00.000Z",
    };
    const source = new MetadataResetNotificationSource(
      {
        list: vi.fn().mockResolvedValue([
          {
            entity: {
              id: ACCOUNT,
              email: "owner@example.com",
              normalizedEmail: "owner@example.com",
              status: "ready",
              enabled: true,
              manuallyPinned: false,
              routingPriority: 3,
              createdAt: "2026-07-23T09:00:00.000Z",
              updatedAt: "2026-07-23T09:00:00.000Z",
            },
            revision: 1,
          },
        ]),
      },
      { latestForAccount: vi.fn().mockResolvedValue(snapshot) },
    );
    await expect(source.listResetCandidates(NOW)).resolves.toEqual([
      {
        accountId: ACCOUNT,
        label: "owner@example.com",
        windowKind: "short",
        resetsAt: "2026-07-23T10:20:00.000Z",
      },
    ]);
  });
});
