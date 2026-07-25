import { IPC_API_VERSION, type NotificationPreferencesResponse } from "@codex-switcher/shared-ipc";

import type { AccountSwitchNotificationService } from "./account-switch-notification-service.js";
import type { ResetNotificationService } from "./reset-notification-service.js";
import type { NotificationPreferencesActions } from "./ipc-notification-service.js";
import type { NotificationPreferencesStore } from "./notification-preferences-store.js";

export class DesktopNotificationActions implements NotificationPreferencesActions {
  public constructor(
    private readonly resetNotifications: ResetNotificationService,
    private readonly accountSwitchNotifications: AccountSwitchNotificationService,
    private readonly store: NotificationPreferencesStore,
  ) {}

  public get(): NotificationPreferencesResponse {
    return { apiVersion: IPC_API_VERSION, quietMode: this.resetNotifications.quietMode };
  }

  public async setQuietMode(enabled: boolean): Promise<NotificationPreferencesResponse> {
    await this.store.writeQuietMode(enabled);
    this.resetNotifications.setQuietMode(enabled);
    this.accountSwitchNotifications.setQuietMode(enabled);
    return this.get();
  }
}
