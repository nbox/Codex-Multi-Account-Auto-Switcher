import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";

export type InvokeHandler = (request: unknown) => unknown;

export interface IpcInvocationObserver {
  completed(input: {
    readonly channel: string;
    readonly durationMs: number;
    readonly outcome: "success" | "error";
    readonly resultCode?: string;
  }): void;
}

export interface IpcEndpoint {
  register(channel: string, handler: InvokeHandler): void;
  unregister(channel: string): void;
}

export function isTrustedIpcSender(
  event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">,
  trustedWebContents: WebContents | undefined,
): boolean {
  return (
    trustedWebContents !== undefined &&
    !trustedWebContents.isDestroyed() &&
    event.sender === trustedWebContents &&
    event.senderFrame === trustedWebContents.mainFrame
  );
}

function boundedResultCode(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 96 &&
    /^[A-Za-z0-9._:-]+$/u.test(value)
    ? value
    : undefined;
}

export function observeIpcResult(result: unknown): {
  readonly outcome: "success" | "error";
  readonly resultCode?: string;
} {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return { outcome: "success" };
  }
  const record = result as Record<string, unknown>;
  if (
    typeof record["changed"] === "boolean" &&
    typeof record["status"] === "object" &&
    record["status"] !== null &&
    Object.hasOwn(record, "errorCode")
  ) {
    const errorCode = boundedResultCode(record["errorCode"]);
    return errorCode === undefined
      ? { outcome: "success", resultCode: "ok" }
      : { outcome: "error", resultCode: errorCode };
  }
  const restartOutcome = boundedResultCode(record["outcome"]);
  const historyOutcome = boundedResultCode(record["historyOutcome"]);
  if (restartOutcome !== undefined && historyOutcome !== undefined) {
    const successfulRestart = restartOutcome === "restarted" || restartOutcome === "started";
    const successfulHistory =
      historyOutcome === "not-requested" ||
      historyOutcome === "migrated" ||
      historyOutcome === "restored" ||
      historyOutcome === "no-backup" ||
      historyOutcome === "unchanged";
    return {
      outcome: successfulRestart && successfulHistory ? "success" : "error",
      resultCode: `${restartOutcome}:${historyOutcome}`,
    };
  }
  return { outcome: "success" };
}

export function createElectronIpcEndpoint(
  ipcMain: IpcMain,
  getTrustedWebContents: () => WebContents | undefined,
  observer?: IpcInvocationObserver,
): IpcEndpoint {
  return {
    register(channel, handler) {
      ipcMain.handle(channel, async (event, request: unknown) => {
        if (!isTrustedIpcSender(event, getTrustedWebContents())) {
          throw new Error("IPC sender is not authorized");
        }
        const startedAt = performance.now();
        try {
          const result = await handler(request);
          const observation = observeIpcResult(result);
          observer?.completed({
            channel,
            durationMs: Math.max(0, performance.now() - startedAt),
            ...observation,
          });
          return result;
        } catch (error) {
          observer?.completed({
            channel,
            durationMs: Math.max(0, performance.now() - startedAt),
            outcome: "error",
          });
          throw error;
        }
      });
    },
    unregister(channel) {
      ipcMain.removeHandler(channel);
    },
  };
}
