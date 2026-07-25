import {
  appStatusRequestSchema,
  appStatusResponseSchema,
  ipcChannels,
  type AppStatusResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "./ipc-endpoint.js";
import type { LifecycleService } from "./service-lifecycle.js";

export type AppStatusProvider = () => AppStatusResponse;

export class IpcStatusService implements LifecycleService {
  readonly name = "ipc-status";
  readonly #endpoint: IpcEndpoint;
  readonly #getStatus: AppStatusProvider;

  constructor(endpoint: IpcEndpoint, getStatus: AppStatusProvider) {
    this.#endpoint = endpoint;
    this.#getStatus = getStatus;
  }

  start(): void {
    this.#endpoint.register(ipcChannels.getAppStatus, (request) => {
      appStatusRequestSchema.parse(request);
      return appStatusResponseSchema.parse(this.#getStatus());
    });
  }

  stop(): void {
    this.#endpoint.unregister(ipcChannels.getAppStatus);
  }
}
