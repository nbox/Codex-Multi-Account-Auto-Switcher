import { lstatSync, readFileSync } from "node:fs";

import {
  DEFAULT_USAGE_HISTORY_BUDGET_BYTES,
  USAGE_HISTORY_BUDGET_PRESETS,
} from "@codex-switcher/storage";
import { atomicWriteFile } from "@codex-switcher/platform-node";

const MAX_FILE_BYTES = 4 * 1024;
const supportedBudgets = new Set<number>(USAGE_HISTORY_BUDGET_PRESETS);

export interface UsageHistoryPreferencesStore {
  readBudgetBytes(): number;
  writeBudgetBytes(value: number): Promise<void>;
}

export function isSupportedUsageHistoryBudget(value: number): boolean {
  return Number.isSafeInteger(value) && supportedBudgets.has(value);
}

export class FileUsageHistoryPreferencesStore implements UsageHistoryPreferencesStore {
  public constructor(
    private readonly filePath: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  public readBudgetBytes(): number {
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) {
        return DEFAULT_USAGE_HISTORY_BUDGET_BYTES;
      }
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).some((key) => key !== "version" && key !== "budgetBytes") ||
        (parsed as { readonly version?: unknown }).version !== 1
      ) {
        return DEFAULT_USAGE_HISTORY_BUDGET_BYTES;
      }
      const budgetBytes = (parsed as { readonly budgetBytes?: unknown }).budgetBytes;
      return typeof budgetBytes === "number" && isSupportedUsageHistoryBudget(budgetBytes)
        ? budgetBytes
        : DEFAULT_USAGE_HISTORY_BUDGET_BYTES;
    } catch {
      return DEFAULT_USAGE_HISTORY_BUDGET_BYTES;
    }
  }

  public async writeBudgetBytes(value: number): Promise<void> {
    if (!isSupportedUsageHistoryBudget(value)) {
      throw new TypeError("Unsupported usage history budget");
    }
    await atomicWriteFile(
      this.filePath,
      `${JSON.stringify({ version: 1, budgetBytes: value })}\n`,
      {
        platform: this.platform,
        directoryMode: 0o700,
        fileMode: 0o600,
      },
    );
  }
}
