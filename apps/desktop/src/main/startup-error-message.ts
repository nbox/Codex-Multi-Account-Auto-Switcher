import { MigrationError } from "@codex-switcher/storage";
import type { TranslationKey } from "@codex-switcher/localization";

import { safeErrorMessage } from "./diagnostics/redaction.js";

type Translate = (key: TranslationKey) => string;

function findMigrationError(error: unknown): MigrationError | null {
  const visited = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !visited.has(current)) {
    if (current instanceof MigrationError) return current;
    visited.add(current);
    current = current.cause;
  }
  return null;
}

export function startupErrorMessage(
  error: unknown,
  translate: Translate,
  fallback: string,
): string {
  const migrationError = findMigrationError(error);
  if (migrationError?.code === "DATABASE_TOO_NEW") {
    return translate("main:dialogs.databaseTooNew");
  }
  return safeErrorMessage(error, fallback);
}
