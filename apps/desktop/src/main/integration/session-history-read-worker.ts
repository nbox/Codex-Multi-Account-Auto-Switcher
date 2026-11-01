import { parentPort, workerData } from "node:worker_threads";
import {
  CodexSessionRetagService,
  type CodexSessionRetagStatus,
} from "@codex-switcher/codex-integration";
import { historyStatusDto } from "./session-history-status-dto.js";
import type { SessionHistoryStatusResponse } from "@codex-switcher/shared-ipc";
import type { HistoryReadReply } from "./session-history-read-worker-client.js";

const port = parentPort;
if (port === null) throw new Error("History reader requires a worker");
const data = workerData as { readonly codexHome: string };
const service = new CodexSessionRetagService({
  codexHome: data.codexHome,
  platform: process.platform,
  leaseManager: {
    acquire: () => Promise.reject(new Error("History worker cannot mutate configuration")),
  },
});

let lastStatus: CodexSessionRetagStatus | undefined;
let lastReply: SessionHistoryStatusResponse | undefined;

port.on("message", () => {
  void service
    .status()
    .then(async (status) => {
      if (status === lastStatus && lastReply !== undefined) return lastReply;
      const recovery = status.repairRequired ? await service.recoveryAssessment() : null;
      const reply = historyStatusDto(status, recovery);
      lastStatus = status;
      lastReply = reply;
      return reply;
    })
    .then(
      (status) => port.postMessage({ status } satisfies HistoryReadReply),
      () => port.postMessage({ failed: true } satisfies HistoryReadReply),
    );
});
