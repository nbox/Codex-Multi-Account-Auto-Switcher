import {
  findInPageRequestSchema,
  findInPageResponseSchema,
  findInPageResultEventSchema,
  IPC_API_VERSION,
  ipcChannels,
  stopFindInPageRequestSchema,
  type FindInPageResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface FindInPageActions {
  find(input: {
    readonly text: string;
    readonly forward: boolean;
    readonly findNext: boolean;
  }): FindInPageResponse;
  stop(): void;
}

export class IpcFindInPageService implements LifecycleService {
  readonly name = "ipc-find-in-page";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: FindInPageActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.findInPage, (request) => {
      const parsed = findInPageRequestSchema.parse(request);
      return findInPageResponseSchema.parse(
        this.actions.find({
          text: parsed.text,
          forward: parsed.forward,
          findNext: parsed.findNext,
        }),
      );
    });
    this.endpoint.register(ipcChannels.stopFindInPage, (request) => {
      stopFindInPageRequestSchema.parse(request);
      this.actions.stop();
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.findInPage);
    this.endpoint.unregister(ipcChannels.stopFindInPage);
  }
}

export function serializeFindInPageResult(input: {
  readonly requestId: number;
  readonly activeMatchOrdinal: number;
  readonly matches: number;
  readonly finalUpdate: boolean;
}) {
  return findInPageResultEventSchema.parse({
    apiVersion: IPC_API_VERSION,
    requestId: input.requestId,
    activeMatchOrdinal: input.activeMatchOrdinal,
    matches: input.matches,
    finalUpdate: input.finalUpdate,
  });
}
