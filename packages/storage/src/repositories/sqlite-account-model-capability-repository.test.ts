import { accountId } from "@codex-switcher/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openMetadataDatabase, type MetadataDatabase } from "../database/metadata-database.js";
import { SqliteAccountModelCapabilityRepository } from "./sqlite-account-model-capability-repository.js";
import { SqliteAccountRepository } from "./sqlite-account-repository.js";

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000771");
const OBSERVED_AT = "2026-09-08T00:00:00.000Z";
const EXPIRES_AT = "2026-09-08T00:05:00.000Z";

describe("SQLite account model capabilities", () => {
  let database: MetadataDatabase;

  beforeEach(async () => {
    database = await openMetadataDatabase(":memory:");
    await new SqliteAccountRepository(database).create({
      id: ACCOUNT,
      email: "models@example.com",
      normalizedEmail: "models@example.com",
      status: "ready",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: OBSERVED_AT,
      updatedAt: OBSERVED_AT,
    });
  });

  afterEach(() => database.close());

  it("replaces a live catalog and turns removed models into bounded negative evidence", async () => {
    const repository = new SqliteAccountModelCapabilityRepository(database);
    await repository.replaceLiveCatalog({
      accountId: ACCOUNT,
      models: ["gpt-6-astra", "gpt-5.6-terra"],
      observedAt: OBSERVED_AT,
      expiresAt: EXPIRES_AT,
    });
    await expect(repository.find(ACCOUNT, "gpt-6-astra")).resolves.toMatchObject({
      state: "supported",
      source: "live-catalog",
    });

    await repository.replaceLiveCatalog({
      accountId: ACCOUNT,
      models: ["gpt-5.6-terra"],
      observedAt: "2026-09-08T00:01:00.000Z",
      expiresAt: "2026-09-08T00:06:00.000Z",
    });
    await expect(repository.find(ACCOUNT, "gpt-6-astra")).resolves.toMatchObject({
      state: "unsupported",
      source: "live-catalog",
    });
  });

  it("stores a structured model rejection without credentials", async () => {
    const repository = new SqliteAccountModelCapabilityRepository(database);
    await repository.recordRejection({
      accountId: ACCOUNT,
      model: "gpt-6-astra",
      state: "unsupported",
      source: "observed-rejection",
      observedAt: OBSERVED_AT,
      expiresAt: EXPIRES_AT,
      providerCode: "model_not_available",
    });

    await expect(repository.find(ACCOUNT, "gpt-6-astra")).resolves.toEqual({
      accountId: ACCOUNT,
      model: "gpt-6-astra",
      state: "unsupported",
      source: "observed-rejection",
      observedAt: OBSERVED_AT,
      expiresAt: EXPIRES_AT,
      providerCode: "model_not_available",
    });
  });

  it("does not let a catalog refresh erase an unexpired provider rejection", async () => {
    const repository = new SqliteAccountModelCapabilityRepository(database);
    await repository.recordRejection({
      accountId: ACCOUNT,
      model: "gpt-6-astra",
      state: "unsupported",
      source: "observed-rejection",
      observedAt: OBSERVED_AT,
      expiresAt: "2026-09-08T00:15:00.000Z",
      providerCode: "model_not_available",
    });

    await repository.replaceLiveCatalog({
      accountId: ACCOUNT,
      models: ["gpt-6-astra"],
      observedAt: "2026-09-08T00:01:00.000Z",
      expiresAt: "2026-09-09T00:01:00.000Z",
    });

    await expect(repository.find(ACCOUNT, "gpt-6-astra")).resolves.toMatchObject({
      state: "unsupported",
      source: "observed-rejection",
      providerCode: "model_not_available",
    });
  });
});
