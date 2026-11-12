import {
  IPC_API_VERSION,
  ipcChannels,
  searchLogsRequestSchema,
  searchLogsResponseSchema,
  type SearchLogsResponse,
} from "@codex-switcher/shared-ipc";
import { sanitizeLogValue } from "@codex-switcher/diagnostics";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import type { BoundedLogStore } from "./bounded-log-store.js";

export interface LogActions {
  search(input: { readonly query: string; readonly limit: number }): SearchLogsResponse;
}

export class DesktopLogActions implements LogActions {
  public constructor(private readonly store: BoundedLogStore) {}

  public search(input: { readonly query: string; readonly limit: number }): SearchLogsResponse {
    return {
      apiVersion: IPC_API_VERSION,
      entries: this.store
        .search({ ...input, excludeSensitive: true })
        .map(({ timestamp, level, eventCode, message, details, repeatCount }) => ({
          timestamp,
          level,
          eventCode,
          message,
          ...(details === undefined ? {} : { details: sanitizeLogValue(details) }),
          ...(repeatCount === undefined ? {} : { repeatCount }),
        })),
    };
  }
}

export class IpcLogService implements LifecycleService {
  readonly name = "ipc-log-search";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: LogActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.searchLogs, (request) => {
      const parsed = searchLogsRequestSchema.parse(request);
      return searchLogsResponseSchema.parse(
        this.actions.search({ query: parsed.query, limit: parsed.limit }),
      );
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.searchLogs);
  }
}
