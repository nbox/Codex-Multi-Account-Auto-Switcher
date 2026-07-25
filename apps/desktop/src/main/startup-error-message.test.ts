import { describe, expect, it } from "vitest";

import { MigrationError } from "@codex-switcher/storage";

import { startupErrorMessage } from "./startup-error-message.js";

describe("startup error message", () => {
  const translate = (key: string) =>
    key === "main:dialogs.databaseTooNew" ? "Install a current build; data is unchanged." : key;

  it("explains a future database without exposing the raw migration failure", () => {
    const error = new MigrationError(
      "DATABASE_TOO_NEW",
      "Database schema version 3 is newer than supported version 2",
    );
    expect(startupErrorMessage(error, translate, "fallback")).toBe(
      "Install a current build; data is unchanged.",
    );
  });

  it("recognizes a wrapped migration failure", () => {
    const error = new Error("storage startup failed", {
      cause: new MigrationError("DATABASE_TOO_NEW", "private version detail"),
    });
    expect(startupErrorMessage(error, translate, "fallback")).toBe(
      "Install a current build; data is unchanged.",
    );
  });

  it("keeps the redacted generic fallback for unrelated failures", () => {
    expect(startupErrorMessage(new Error("ordinary failure"), translate, "fallback")).toBe(
      "ordinary failure",
    );
  });
});
