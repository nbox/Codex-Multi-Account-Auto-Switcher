import {
  codexVersionsResponseSchema,
  ipcChannels,
  listCodexVersionsRequestSchema,
  openCodexVersionDownloadRequestSchema,
  openCodexVersionDownloadResponseSchema,
  type CodexVersionsResponse,
  type OpenCodexVersionDownloadResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface CodexVersionActionPort {
  list(forceRefresh?: boolean): Promise<CodexVersionsResponse>;
  openDownload(version: string): Promise<OpenCodexVersionDownloadResponse>;
}

export class IpcCodexVersionService implements LifecycleService {
  readonly name = "ipc-codex-versions";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: CodexVersionActionPort,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.listCodexVersions, async (input) => {
      const request = listCodexVersionsRequestSchema.parse(input);
      return codexVersionsResponseSchema.parse(await this.actions.list(request.forceRefresh));
    });
    this.endpoint.register(ipcChannels.openCodexVersionDownload, async (input) => {
      const request = openCodexVersionDownloadRequestSchema.parse(input);
      return openCodexVersionDownloadResponseSchema.parse(
        await this.actions.openDownload(request.version),
      );
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.listCodexVersions);
    this.endpoint.unregister(ipcChannels.openCodexVersionDownload);
  }
}
