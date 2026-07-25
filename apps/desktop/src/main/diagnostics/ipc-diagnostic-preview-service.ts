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
} from "@codex-switcher/shared-ipc";
import { createDiagnosticPreview, type DiagnosticPreview } from "@codex-switcher/diagnostics";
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

export interface DiagnosticPreviewActions {
  preview(): DiagnosticPreviewResponse;
  export(): Promise<ExportDiagnosticBundleResponse>;
}

export interface DesktopDiagnosticPreviewActionsOptions {
  readonly appVersion: string;
  readonly platform: NodeJS.Platform;
  readonly router: { readonly status: LoopbackServerStatus };
  readonly integrationCode: () => string;
  readonly logs: BoundedLogStore;
  readonly selectExportTarget: () => Promise<string | null>;
  readonly now?: () => Date;
  readonly compatibility?: {
    readonly mode: ProtocolCompatibilityMode;
    readonly features: ProtocolFeatureFlags;
  };
}

export class DesktopDiagnosticPreviewActions implements DiagnosticPreviewActions {
  public constructor(private readonly options: DesktopDiagnosticPreviewActionsOptions) {}

  private createPreview(): DiagnosticPreview {
    const compatibility = this.options.compatibility ?? {
      mode: "standard" as const,
      features: DEFAULT_PROTOCOL_FEATURE_FLAGS,
    };
    return createDiagnosticPreview({
      generatedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      applicationVersion: this.options.appVersion,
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
      storage: { databaseState: "ready", vaultState: "ready", schemaVersion: 1 },
      operations: { lastIntegrationVerificationCode: this.options.integrationCode() },
      compatibility: {
        profileVersion: PROTOCOL_FEATURE_PROFILE_VERSION,
        mode: compatibility.mode,
        features: compatibility.features,
        clients: [],
      },
      configuration: { state: "not-inspected", topLevelKeys: [], providerIds: [] },
      recentErrors: this.options.logs
        .search({ query: "", limit: 50 })
        .filter(({ level }) => level === "error")
        .map(({ timestamp, eventCode, message }) => ({
          occurredAt: timestamp,
          code: eventCode,
          message,
        })),
    });
  }

  public preview(): DiagnosticPreviewResponse {
    const preview = this.createPreview();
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
    await exportDiagnosticPreview(target, this.createPreview(), {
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
    this.endpoint.register(ipcChannels.getDiagnosticPreview, (request) => {
      diagnosticPreviewRequestSchema.parse(request);
      return diagnosticPreviewResponseSchema.parse(this.actions.preview());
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
