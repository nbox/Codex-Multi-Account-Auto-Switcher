import type { RoutingUsageAggregate, TokenUsageAggregate } from "@codex-switcher/core";
import type { UsageHistoryStorageStatus } from "@codex-switcher/storage";

export interface LocalUsageReadRequest {
  readonly startAt: string;
  readonly endAt: string;
  readonly budgetBytes: number;
}

export interface LocalUsageReadSnapshot {
  readonly routingUsage: RoutingUsageAggregate;
  readonly tokenUsage: TokenUsageAggregate;
  readonly storage: UsageHistoryStorageStatus;
}

export interface LocalUsageStorageRequest {
  readonly budgetBytes: number;
}

export type LocalUsageStorageSnapshot = Pick<LocalUsageReadSnapshot, "storage">;

export interface LocalUsageReadMessage {
  readonly id: number;
  readonly request: LocalUsageReadRequest | LocalUsageStorageRequest;
}

export type LocalUsageReadReply =
  | { readonly id: number; readonly snapshot: LocalUsageReadSnapshot | LocalUsageStorageSnapshot }
  | { readonly id: number; readonly failed: true };

export type LocalUsageReadErrorCode = "CLOSED" | "SUPERSEDED" | "FAILED";

export class LocalUsageReadError extends Error {
  public constructor(public readonly code: LocalUsageReadErrorCode) {
    super(
      code === "CLOSED"
        ? "Local usage reader is closed"
        : code === "SUPERSEDED"
          ? "Local usage read was superseded"
          : "Local usage read failed",
    );
    this.name = "LocalUsageReadError";
  }
}
