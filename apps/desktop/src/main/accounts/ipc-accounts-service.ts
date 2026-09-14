import {
  accountMutationResponseSchema,
  accountInsightsRequestSchema,
  accountInsightsResponseSchema,
  authorizeAccountRequestSchema,
  authorizeAccountResponseSchema,
  authorizationStatusRequestSchema,
  authorizationStatusResponseSchema,
  cancelAuthorizationRequestSchema,
  cancelAuthorizationResponseSchema,
  copyAuthorizationUrlRequestSchema,
  copyAuthorizationUrlResponseSchema,
  copyAccountEmailRequestSchema,
  copyAccountEmailResponseSchema,
  consumeQuotaResetRequestSchema,
  consumeQuotaResetResponseSchema,
  ipcChannels,
  importCredentialFileRequestSchema,
  importCredentialFileResponseSchema,
  listAccountsRequestSchema,
  listAccountsResponseSchema,
  removeAccountRequestSchema,
  removeAccountResponseSchema,
  refreshQuotaRequestSchema,
  refreshQuotaResponseSchema,
  refreshAllQuotasRequestSchema,
  refreshAllQuotasResponseSchema,
  startAuthorizationResponseSchema,
  setAccountEnabledRequestSchema,
  setAccountRoutingPriorityRequestSchema,
  testAccountRequestSchema,
  testAccountResponseSchema,
  rotateAccountTokensRequestSchema,
  rotateAccountTokensResponseSchema,
  type AccountMutationResponse,
  type AccountRoutingPriority,
  type AccountInsightsResponse,
  type AuthorizeAccountResponse,
  type AuthorizationStatusResponse,
  type CancelAuthorizationResponse,
  type CopyAuthorizationUrlResponse,
  type CopyAccountEmailResponse,
  type ConsumeQuotaResetResponse,
  type ListAccountsResponse,
  type RemoveAccountResponse,
  type RefreshQuotaResponse,
  type RefreshAllQuotasResponse,
  type StartAuthorizationResponse,
  type TestAccountResponse,
  type ImportCredentialFileResponse,
  type RotateAccountTokensResponse,
} from "@codex-switcher/shared-ipc";
import type { QuotaRefreshTrigger } from "@codex-switcher/auth";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface AccountActions {
  list(): Promise<ListAccountsResponse>;
  importCredentialFile(): Promise<ImportCredentialFileResponse>;
  rotateAccountTokens(accountId: string): Promise<RotateAccountTokensResponse>;
  insights(accountId: string): Promise<AccountInsightsResponse>;
  authorize(targetAccountId?: string): Promise<AuthorizeAccountResponse>;
  startAuthorization(targetAccountId?: string): Promise<StartAuthorizationResponse>;
  authorizationStatus(flowId: string): AuthorizationStatusResponse;
  cancelAuthorization(flowId: string): CancelAuthorizationResponse;
  copyAuthorizationUrl(flowId: string): CopyAuthorizationUrlResponse;
  copyAccountEmail(accountId: string): Promise<CopyAccountEmailResponse>;
  setEnabled(accountId: string, enabled: boolean): Promise<AccountMutationResponse>;
  setRoutingPriority(
    accountId: string,
    routingPriority: AccountRoutingPriority,
  ): Promise<AccountMutationResponse>;
  test(accountId: string): Promise<TestAccountResponse>;
  refreshQuota(accountId: string, trigger?: QuotaRefreshTrigger): Promise<RefreshQuotaResponse>;
  refreshAllQuotas(): Promise<RefreshAllQuotasResponse>;
  consumeQuotaReset(accountId: string): Promise<ConsumeQuotaResetResponse>;
  remove(accountId: string): Promise<RemoveAccountResponse>;
}

export class IpcAccountsService implements LifecycleService {
  readonly name = "ipc-accounts";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: AccountActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.listAccounts, async (request) => {
      listAccountsRequestSchema.parse(request);
      return listAccountsResponseSchema.parse(await this.actions.list());
    });
    this.endpoint.register(ipcChannels.importCredentialFile, async (request) => {
      importCredentialFileRequestSchema.parse(request);
      return importCredentialFileResponseSchema.parse(await this.actions.importCredentialFile());
    });
    this.endpoint.register(ipcChannels.rotateAccountTokens, async (request) => {
      const parsed = rotateAccountTokensRequestSchema.parse(request);
      return rotateAccountTokensResponseSchema.parse(
        await this.actions.rotateAccountTokens(parsed.accountId),
      );
    });
    this.endpoint.register(ipcChannels.getAccountInsights, async (request) => {
      const parsed = accountInsightsRequestSchema.parse(request);
      return accountInsightsResponseSchema.parse(await this.actions.insights(parsed.accountId));
    });
    this.endpoint.register(ipcChannels.authorizeAccount, async (request) => {
      const parsed = authorizeAccountRequestSchema.parse(request);
      return authorizeAccountResponseSchema.parse(
        await this.actions.authorize(parsed.targetAccountId),
      );
    });
    this.endpoint.register(ipcChannels.startAuthorization, async (request) => {
      const parsed = authorizeAccountRequestSchema.parse(request);
      return startAuthorizationResponseSchema.parse(
        await this.actions.startAuthorization(parsed.targetAccountId),
      );
    });
    this.endpoint.register(ipcChannels.getAuthorizationStatus, (request) => {
      const parsed = authorizationStatusRequestSchema.parse(request);
      return authorizationStatusResponseSchema.parse(
        this.actions.authorizationStatus(parsed.flowId),
      );
    });
    this.endpoint.register(ipcChannels.cancelAuthorization, (request) => {
      const parsed = cancelAuthorizationRequestSchema.parse(request);
      return cancelAuthorizationResponseSchema.parse(
        this.actions.cancelAuthorization(parsed.flowId),
      );
    });
    this.endpoint.register(ipcChannels.copyAuthorizationUrl, (request) => {
      const parsed = copyAuthorizationUrlRequestSchema.parse(request);
      return copyAuthorizationUrlResponseSchema.parse(
        this.actions.copyAuthorizationUrl(parsed.flowId),
      );
    });
    this.endpoint.register(ipcChannels.copyAccountEmail, async (request) => {
      const parsed = copyAccountEmailRequestSchema.parse(request);
      return copyAccountEmailResponseSchema.parse(
        await this.actions.copyAccountEmail(parsed.accountId),
      );
    });
    this.endpoint.register(ipcChannels.setAccountEnabled, async (request) => {
      const parsed = setAccountEnabledRequestSchema.parse(request);
      return accountMutationResponseSchema.parse(
        await this.actions.setEnabled(parsed.accountId, parsed.enabled),
      );
    });
    this.endpoint.register(ipcChannels.setAccountRoutingPriority, async (request) => {
      const parsed = setAccountRoutingPriorityRequestSchema.parse(request);
      return accountMutationResponseSchema.parse(
        await this.actions.setRoutingPriority(parsed.accountId, parsed.routingPriority),
      );
    });
    this.endpoint.register(ipcChannels.testAccount, async (request) => {
      const parsed = testAccountRequestSchema.parse(request);
      return testAccountResponseSchema.parse(await this.actions.test(parsed.accountId));
    });
    this.endpoint.register(ipcChannels.refreshQuota, async (request) => {
      const parsed = refreshQuotaRequestSchema.parse(request);
      return refreshQuotaResponseSchema.parse(
        await this.actions.refreshQuota(parsed.accountId, parsed.trigger),
      );
    });
    this.endpoint.register(ipcChannels.refreshAllQuotas, async (request) => {
      refreshAllQuotasRequestSchema.parse(request);
      return refreshAllQuotasResponseSchema.parse(await this.actions.refreshAllQuotas());
    });
    this.endpoint.register(ipcChannels.consumeQuotaReset, async (request) => {
      const parsed = consumeQuotaResetRequestSchema.parse(request);
      return consumeQuotaResetResponseSchema.parse(
        await this.actions.consumeQuotaReset(parsed.accountId),
      );
    });
    this.endpoint.register(ipcChannels.removeAccount, async (request) => {
      const parsed = removeAccountRequestSchema.parse(request);
      return removeAccountResponseSchema.parse(await this.actions.remove(parsed.accountId));
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.rotateAccountTokens);
    this.endpoint.unregister(ipcChannels.importCredentialFile);
    this.endpoint.unregister(ipcChannels.removeAccount);
    this.endpoint.unregister(ipcChannels.consumeQuotaReset);
    this.endpoint.unregister(ipcChannels.refreshAllQuotas);
    this.endpoint.unregister(ipcChannels.refreshQuota);
    this.endpoint.unregister(ipcChannels.testAccount);
    this.endpoint.unregister(ipcChannels.setAccountEnabled);
    this.endpoint.unregister(ipcChannels.setAccountRoutingPriority);
    this.endpoint.unregister(ipcChannels.authorizeAccount);
    this.endpoint.unregister(ipcChannels.cancelAuthorization);
    this.endpoint.unregister(ipcChannels.getAuthorizationStatus);
    this.endpoint.unregister(ipcChannels.copyAuthorizationUrl);
    this.endpoint.unregister(ipcChannels.copyAccountEmail);
    this.endpoint.unregister(ipcChannels.startAuthorization);
    this.endpoint.unregister(ipcChannels.listAccounts);
    this.endpoint.unregister(ipcChannels.getAccountInsights);
  }
}
