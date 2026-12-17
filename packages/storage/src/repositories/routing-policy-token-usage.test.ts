import { accountId, requestId } from "@codex-switcher/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openMetadataDatabase, type MetadataDatabase } from "../database/metadata-database.js";
import { SqliteAccountRepository } from "./sqlite-account-repository.js";
import { SqliteAutomaticRoutingPolicyRepository } from "./sqlite-automatic-routing-policy-repository.js";
import { SqliteTokenUsageRepository } from "./sqlite-token-usage-repository.js";

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000071");
const TIMESTAMP = "2026-07-26T00:00:00.000Z";

describe("routing policy and token usage repositories", () => {
  let database: MetadataDatabase;

  beforeEach(async () => {
    database = await openMetadataDatabase(":memory:", { now: () => TIMESTAMP });
    await new SqliteAccountRepository(database).create({
      id: ACCOUNT,
      email: "usage@example.com",
      normalizedEmail: "usage@example.com",
      status: "ready",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
    });
  });

  afterEach(() => database.close());

  it("persists the automatic strategy and active account as singleton state", async () => {
    const repository = new SqliteAutomaticRoutingPolicyRepository(database);
    await expect(repository.get()).resolves.toMatchObject({
      strategy: "active-first",
      activeAccountId: null,
      accountPoolMode: "compatible",
      requireModelCompatibility: true,
      maxRetryAttempts: 100,
      maxRetryAttemptsPerAccount: 5,
      recoveryTimeoutMs: 28_800_000,
      retryIntervalMs: 5_000,
      poolRetryIntervalMs: 60_000,
    });
    await repository.save({
      strategy: "round-robin",
      activeAccountId: ACCOUNT,
      roundRobinCursorAccountId: ACCOUNT,
      accountPoolMode: "paid",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 5,
      maxRetryAttemptsPerAccount: 2,
      recoveryTimeoutMs: 600_000,
      retryIntervalMs: 5_000,
      poolRetryIntervalMs: 60_000,
      updatedAt: TIMESTAMP,
    });
    await expect(repository.get()).resolves.toEqual({
      strategy: "round-robin",
      activeAccountId: ACCOUNT,
      roundRobinCursorAccountId: ACCOUNT,
      accountPoolMode: "paid",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 5,
      maxRetryAttemptsPerAccount: 2,
      recoveryTimeoutMs: 600_000,
      retryIntervalMs: 5_000,
      poolRetryIntervalMs: 60_000,
      updatedAt: TIMESTAMP,
    });
    await repository.save({
      strategy: "active-first",
      activeAccountId: null,
      roundRobinCursorAccountId: null,
      accountPoolMode: "free-first",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 20,
      maxRetryAttemptsPerAccount: 3,
      updatedAt: TIMESTAMP,
    });
    await expect(repository.get()).resolves.toMatchObject({ accountPoolMode: "free-first" });
  });

  it("round-trips the opt-in twelve-hour recovery profile", async () => {
    const repository = new SqliteAutomaticRoutingPolicyRepository(database);
    await repository.save({
      strategy: "active-first",
      activeAccountId: null,
      roundRobinCursorAccountId: null,
      accountPoolMode: "compatible",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 10_000,
      maxRetryAttemptsPerAccount: 10,
      recoveryTimeoutMs: 43_200_000,
      retryIntervalMs: 10_000,
      updatedAt: TIMESTAMP,
    });

    await expect(repository.get()).resolves.toMatchObject({
      maxRetryAttempts: 10_000,
      maxRetryAttemptsPerAccount: 10,
      recoveryTimeoutMs: 43_200_000,
      retryIntervalMs: 10_000,
    });
  });

  it("deduplicates responses and returns bounded interval aggregates", async () => {
    const repository = new SqliteTokenUsageRepository(database);
    const usage = {
      requestId: requestId("00000000-0000-4000-8000-000000000073"),
      accountId: ACCOUNT,
      model: "gpt-5.6-sol",
      capturedAt: TIMESTAMP,
      inputTokens: 120,
      cachedInputTokens: 20,
      outputTokens: 40,
      reasoningOutputTokens: 10,
      totalTokens: 160,
    };
    await expect(repository.record(usage)).resolves.toBe(true);
    await expect(repository.record(usage)).resolves.toBe(false);
    await expect(
      repository.summarize("2026-07-25T00:00:00.000Z", "2026-07-27T00:00:00.000Z"),
    ).resolves.toMatchObject({
      totals: {
        responseCount: 1,
        inputTokens: 120,
        cachedInputTokens: 20,
        outputTokens: 40,
        reasoningOutputTokens: 10,
        totalTokens: 160,
      },
      accounts: [{ accountId: ACCOUNT, responseCount: 1 }],
      models: [{ model: "gpt-5.6-sol", responseCount: 1 }],
      days: [{ date: "2026-07-26", responseCount: 1 }],
    });
  });

  it("removes account-scoped token totals when the account is deleted", async () => {
    const tokenUsage = new SqliteTokenUsageRepository(database);
    await tokenUsage.record({
      requestId: requestId("00000000-0000-4000-8000-000000000074"),
      accountId: ACCOUNT,
      model: "gpt-5.6-sol",
      capturedAt: TIMESTAMP,
      inputTokens: 10,
      cachedInputTokens: 0,
      outputTokens: 5,
      reasoningOutputTokens: 0,
      totalTokens: 15,
    });

    await expect(new SqliteAccountRepository(database).remove(ACCOUNT, 0)).resolves.toBe(true);
    await expect(
      tokenUsage.summarize("2026-07-25T00:00:00.000Z", "2026-07-27T00:00:00.000Z"),
    ).resolves.toMatchObject({ totals: { responseCount: 0, totalTokens: 0 } });
  });
});
