import os from "node:os";

import {
  IPC_API_VERSION,
  diagnosticPreviewRequestSchema,
  diagnosticPreviewResponseSchema,
  exportDiagnosticBundleRequestSchema,
  exportDiagnosticBundleResponseSchema,
  ipcChannels,
  type DiagnosticPreviewResponse,
  type ExportDiagnosticBundleResponse,
  type IntegrationStatusResponse,
  type IntegrationModeStatusResponse,
} from "@codex-switcher/shared-ipc";
import {
  createDiagnosticPreview,
  type DiagnosticPreview,
  type DiagnosticRequestAggregate,
} from "@codex-switcher/diagnostics";
import {
  DEFAULT_PROTOCOL_FEATURE_FLAGS,
  PROTOCOL_FEATURE_PROFILE_VERSION,
  type ProtocolCompatibilityMode,
  type ProtocolFeatureFlags,
} from "@codex-switcher/codex-integration";
import type { LoopbackServerStatus } from "@codex-switcher/router";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import type { BoundedLogStore } from "./bounded-log-store.js";
import { exportDiagnosticPreview } from "./diagnostic-export.js";
import { ROUTING_TIMELINE_LIMIT } from "./routing-timeline.js";

export interface DiagnosticPreviewActions {
  preview(): Promise<DiagnosticPreviewResponse>;
  export(): Promise<ExportDiagnosticBundleResponse>;
}

export interface DesktopDiagnosticPreviewActionsOptions {
  readonly appVersion: string;
  readonly platform: NodeJS.Platform;
  readonly homeDirectory: string;
  readonly router: { readonly status: LoopbackServerStatus };
  readonly integrationStatus: () => Promise<IntegrationStatusResponse>;
  readonly integrationModeStatus?: () => Promise<IntegrationModeStatusResponse>;
  readonly storage: {
    readonly databaseSchemaVersion: number;
    readonly vaultSchemaVersion: number;
  };
  readonly logs: BoundedLogStore;
  readonly routingLogs?: BoundedLogStore;
  readonly selectExportTarget: () => Promise<string | null>;
  readonly now?: () => Date;
  readonly compatibility?: {
    readonly mode: ProtocolCompatibilityMode;
    readonly features: ProtocolFeatureFlags;
  };
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function label(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)
    ? value
    : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function requestDiagnostics(logs: BoundedLogStore): {
  readonly completedCount: number;
  readonly failedCount: number;
  readonly incompleteCount: number;
  readonly aggregates: readonly DiagnosticRequestAggregate[];
} {
  const grouped = new Map<string, DiagnosticRequestAggregate>();
  let completedCount = 0;
  let failedCount = 0;
  let incompleteCount = 0;
  for (const entry of logs.search({ query: "", limit: 200 })) {
    if (
      entry.eventCode !== "DEV_ROUTER_REQUEST" &&
      entry.eventCode !== "DEV_ROUTER_REQUEST_INCOMPLETE"
    ) {
      continue;
    }
    const details = record(entry.details);
    if (details === null) continue;
    const rawOutcome = label(details["outcome"]);
    const outcome =
      entry.eventCode === "DEV_ROUTER_REQUEST_INCOMPLETE"
        ? "incomplete"
        : rawOutcome === "request-completed"
          ? "completed"
          : "failed";
    const count = entry.repeatCount ?? 1;
    if (outcome === "completed") completedCount += count;
    else if (outcome === "incomplete") incompleteCount += count;
    else failedCount += count;
    const upstream = Array.isArray(details["upstream"])
      ? details["upstream"].slice(0, 8).flatMap((value) => {
          const item = record(value);
          if (item === null) return [];
          return [
            {
              ...(integer(item["status"]) === undefined
                ? {}
                : { status: integer(item["status"])! }),
              ...(label(item["errorCode"]) === undefined
                ? {}
                : { errorCode: label(item["errorCode"])! }),
              count: integer(item["count"]) ?? 0,
            },
          ];
        })
      : [];
    const protocolEvents = Array.isArray(details["protocolEvents"])
      ? details["protocolEvents"].slice(0, 12).flatMap((value) => {
          const item = record(value);
          const type = label(item?.["type"]);
          if (item === null || type === undefined) return [];
          return [
            {
              type,
              count: integer(item["count"]) ?? 0,
              ...(integer(item["firstSequence"]) === undefined
                ? {}
                : { firstSequence: integer(item["firstSequence"])! }),
              ...(integer(item["lastSequence"]) === undefined
                ? {}
                : { lastSequence: integer(item["lastSequence"])! }),
            },
          ];
        })
      : [];
    const aggregate: DiagnosticRequestAggregate = {
      outcome,
      count,
      ...(label(details["transport"]) === undefined
        ? {}
        : { transport: label(details["transport"])! }),
      ...(label(details["requestKind"]) === undefined
        ? {}
        : { requestKind: label(details["requestKind"])! }),
      ...(integer(details["attempts"]) === undefined
        ? {}
        : { attempts: integer(details["attempts"])! }),
      ...(integer(details["fallbackCount"]) === undefined
        ? {}
        : { fallbackCount: integer(details["fallbackCount"])! }),
      ...(integer(details["replayCount"]) === undefined
        ? {}
        : { replayCount: integer(details["replayCount"])! }),
      ...(label(details["lastFailurePhase"]) === undefined
        ? {}
        : { failurePhase: label(details["lastFailurePhase"])! }),
      ...(label(details["lastFailureCode"]) === undefined
        ? {}
        : { failureCode: label(details["lastFailureCode"])! }),
      upstream,
      protocolEvents,
    };
    const fingerprint = JSON.stringify({ ...aggregate, count: 0 });
    const existing = grouped.get(fingerprint);
    grouped.set(
      fingerprint,
      existing === undefined ? aggregate : { ...existing, count: existing.count + count },
    );
  }
  return {
    completedCount,
    failedCount,
    incompleteCount,
    aggregates: [...grouped.values()].slice(0, 12),
  };
}

function lastIntegrationMutationCode(logs: BoundedLogStore): string | undefined {
  for (const entry of logs.search({ query: "DEV_IPC_ACTION", limit: 200 })) {
    if (entry.eventCode !== "DEV_IPC_ACTION") continue;
    const details = record(entry.details);
    const channel = label(details?.["channel"]);
    const resultCode = label(details?.["resultCode"]);
    if (channel?.startsWith("codex-switcher:integration:") && resultCode !== undefined) {
      return resultCode;
    }
  }
  return undefined;
}

export class DesktopDiagnosticPreviewActions implements DiagnosticPreviewActions {
  public constructor(private readonly options: DesktopDiagnosticPreviewActionsOptions) {}

  private async createPreview(): Promise<DiagnosticPreview> {
    const compatibility = this.options.compatibility ?? {
      mode: "standard" as const,
      features: DEFAULT_PROTOCOL_FEATURE_FLAGS,
    };
    const [integration, integrationMode] = await Promise.all([
      this.options.integrationStatus(),
      this.options.integrationModeStatus?.() ?? Promise.resolve(null),
    ]);
    const lastMutationCode = lastIntegrationMutationCode(this.options.logs);
    return createDiagnosticPreview({
      generatedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      applicationVersion: this.options.appVersion,
      homeDirectory: this.options.homeDirectory,
      system: {
        platform: this.options.platform,
        architecture: os.arch(),
        release: os.release(),
      },
      router: {
        state: this.options.router.status.state,
        ...(this.options.router.status.address === null
          ? {}
          : { port: this.options.router.status.address.port }),
      },
      storage: {
        databaseState: "ready",
        vaultState: "ready",
        databaseSchemaVersion: this.options.storage.databaseSchemaVersion,
        vaultSchemaVersion: this.options.storage.vaultSchemaVersion,
      },
      operations: {
        lastIntegrationVerificationCode: integration.code,
        ...(lastMutationCode === undefined
          ? {}
          : { lastIntegrationMutationCode: lastMutationCode }),
        ...(integrationMode === null ? {} : { integrationMode: integrationMode.mode }),
      },
      compatibility: {
        profileVersion: PROTOCOL_FEATURE_PROFILE_VERSION,
        mode: compatibility.mode,
        features: compatibility.features,
        clients: [],
      },
      configuration: {
        state: integration.code,
        topLevelKeys: [],
        providerIds: integration.bound ? ["codex-switcher"] : [],
      },
      recentErrors: this.options.logs
        // Raw capture stays intact in local JSONL, never in the shareable summary.
        .search({ query: "", limit: 50, excludeSensitive: true })
        .filter(
          ({ level, eventCode }) =>
            level === "warn" ||
            level === "error" ||
            eventCode === "INTEGRATION_MODE_TRANSITION_STEP" ||
            eventCode === "NATIVE_AUTH_MODE_STEP",
        )
        .map(({ timestamp, eventCode, message, details }) => ({
          occurredAt: timestamp,
          code: eventCode,
          message,
          ...(details === undefined ? {} : { details }),
        })),
      requests: requestDiagnostics(this.options.logs),
      ...(this.options.routingLogs === undefined
        ? {}
        : {
            routingTrace: [
              ...this.options.routingLogs.search({ query: "", limit: ROUTING_TIMELINE_LIMIT }),
            ]
              .reverse()
              .map(({ timestamp, details }) => ({ occurredAt: timestamp, details })),
          }),
    });
  }

  public async preview(): Promise<DiagnosticPreviewResponse> {
    const preview = await this.createPreview();
    return {
      apiVersion: IPC_API_VERSION,
      generatedAt: preview.bundle.generatedAt,
      byteLength: preview.byteLength,
      json: preview.json,
    };
  }

  public async export(): Promise<ExportDiagnosticBundleResponse> {
    const target = await this.options.selectExportTarget();
    if (target === null) {
      return { apiVersion: IPC_API_VERSION, result: "cancelled" };
    }
    await exportDiagnosticPreview(target, await this.createPreview(), {
      platform: this.options.platform,
    });
    return { apiVersion: IPC_API_VERSION, result: "saved" };
  }
}

export class IpcDiagnosticPreviewService implements LifecycleService {
  readonly name = "ipc-diagnostic-preview";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: DiagnosticPreviewActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getDiagnosticPreview, async (request) => {
      diagnosticPreviewRequestSchema.parse(request);
      return diagnosticPreviewResponseSchema.parse(await this.actions.preview());
    });
    this.endpoint.register(ipcChannels.exportDiagnosticBundle, async (request) => {
      exportDiagnosticBundleRequestSchema.parse(request);
      return exportDiagnosticBundleResponseSchema.parse(await this.actions.export());
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.getDiagnosticPreview);
    this.endpoint.unregister(ipcChannels.exportDiagnosticBundle);
  }
}
