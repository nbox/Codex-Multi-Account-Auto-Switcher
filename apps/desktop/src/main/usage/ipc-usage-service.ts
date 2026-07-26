import {
  ipcChannels,
  usageSummaryRequestSchema,
  usageSummaryResponseSchema,
  type UsageSummaryResponse,
  type UsageSummaryRequest,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface UsageActions {
  summary(request: UsageSummaryRequest): Promise<UsageSummaryResponse>;
}

export class IpcUsageService implements LifecycleService {
  readonly name = "ipc-usage";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: UsageActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getUsageSummary, async (request) => {
      const parsed = usageSummaryRequestSchema.parse(request);
      return usageSummaryResponseSchema.parse(await this.actions.summary(parsed));
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.getUsageSummary);
  }
}
