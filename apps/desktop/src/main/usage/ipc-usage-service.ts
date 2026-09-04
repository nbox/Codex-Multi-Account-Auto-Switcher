import {
  accountTokenUsageRequestSchema,
  accountTokenUsageResponseSchema,
  clearUsageHistoryRequestSchema,
  clearUsageHistoryResponseSchema,
  ipcChannels,
  setUsageHistoryBudgetRequestSchema,
  setUsageHistoryBudgetResponseSchema,
  usageHistoryStatusRequestSchema,
  usageHistoryStatusResponseSchema,
  usageSummaryRequestSchema,
  usageSummaryResponseSchema,
  type ClearUsageHistoryResponse,
  type AccountTokenUsageRequest,
  type AccountTokenUsageResponse,
  type SetUsageHistoryBudgetResponse,
  type UsageSummaryResponse,
  type UsageSummaryRequest,
  type UsageHistoryStatusResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface UsageActions {
  summary(request: UsageSummaryRequest): Promise<UsageSummaryResponse>;
  accountTokenUsage(request: AccountTokenUsageRequest): Promise<AccountTokenUsageResponse>;
  historyStatus(): Promise<UsageHistoryStatusResponse>;
  setHistoryBudget(budgetBytes: number): Promise<SetUsageHistoryBudgetResponse>;
  clearHistory(): Promise<ClearUsageHistoryResponse>;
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
    this.endpoint.register(ipcChannels.getAccountTokenUsage, async (request) => {
      const parsed = accountTokenUsageRequestSchema.parse(request);
      return accountTokenUsageResponseSchema.parse(await this.actions.accountTokenUsage(parsed));
    });
    this.endpoint.register(ipcChannels.getUsageHistoryStatus, async (request) => {
      usageHistoryStatusRequestSchema.parse(request);
      return usageHistoryStatusResponseSchema.parse(await this.actions.historyStatus());
    });
    this.endpoint.register(ipcChannels.setUsageHistoryBudget, async (request) => {
      const parsed = setUsageHistoryBudgetRequestSchema.parse(request);
      return setUsageHistoryBudgetResponseSchema.parse(
        await this.actions.setHistoryBudget(parsed.budgetBytes),
      );
    });
    this.endpoint.register(ipcChannels.clearUsageHistory, async (request) => {
      clearUsageHistoryRequestSchema.parse(request);
      return clearUsageHistoryResponseSchema.parse(await this.actions.clearHistory());
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.getUsageSummary);
    this.endpoint.unregister(ipcChannels.getAccountTokenUsage);
    this.endpoint.unregister(ipcChannels.getUsageHistoryStatus);
    this.endpoint.unregister(ipcChannels.setUsageHistoryBudget);
    this.endpoint.unregister(ipcChannels.clearUsageHistory);
  }
}
