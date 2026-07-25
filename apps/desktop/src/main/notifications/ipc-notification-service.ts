import {
  ipcChannels,
  notificationPreferencesRequestSchema,
  notificationPreferencesResponseSchema,
  setNotificationQuietModeRequestSchema,
  type NotificationPreferencesResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface NotificationPreferencesActions {
  get(): NotificationPreferencesResponse;
  setQuietMode(enabled: boolean): Promise<NotificationPreferencesResponse>;
}

export class IpcNotificationService implements LifecycleService {
  readonly name = "ipc-notifications";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: NotificationPreferencesActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getNotificationPreferences, (request) => {
      notificationPreferencesRequestSchema.parse(request);
      return notificationPreferencesResponseSchema.parse(this.actions.get());
    });
    this.endpoint.register(ipcChannels.setNotificationQuietMode, async (request) => {
      const parsed = setNotificationQuietModeRequestSchema.parse(request);
      return notificationPreferencesResponseSchema.parse(
        await this.actions.setQuietMode(parsed.quietMode),
      );
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.getNotificationPreferences);
    this.endpoint.unregister(ipcChannels.setNotificationQuietMode);
  }
}
