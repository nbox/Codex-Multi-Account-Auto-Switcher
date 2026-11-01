import type {
  CodexSessionRetagStatus,
  CodexSessionRecoveryAssessment,
} from "@codex-switcher/codex-integration";
import { IPC_API_VERSION, type SessionHistoryStatusResponse } from "@codex-switcher/shared-ipc";

export function historyStatusDto(
  status: CodexSessionRetagStatus,
  recovery: CodexSessionRecoveryAssessment | null,
): SessionHistoryStatusResponse {
  return {
    apiVersion: IPC_API_VERSION,
    forward: { ...status.forward, methods: [...status.forward.methods] },
    reverse: { ...status.reverse, methods: [...status.reverse.methods] },
    repairRequired: status.repairRequired,
    backupAvailable: status.backupAvailable,
    recovery,
  };
}
