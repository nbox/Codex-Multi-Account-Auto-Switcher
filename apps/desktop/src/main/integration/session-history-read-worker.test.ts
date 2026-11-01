import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  status: vi.fn(),
  assessment: vi.fn(),
  post: vi.fn(),
  receive: undefined as (() => void) | undefined,
}));
vi.mock("node:worker_threads", () => ({
  workerData: { codexHome: "/fixture" },
  parentPort: {
    on: (_event: string, listener: () => void) => {
      state.receive = listener;
    },
    postMessage: state.post,
  },
}));
vi.mock("@codex-switcher/codex-integration", () => ({
  CodexSessionRetagService: class {
    status = state.status;
    recoveryAssessment = state.assessment;
  },
}));

describe("history worker snapshot reuse", () => {
  it("does not reassess unchanged repair history on every refresh", async () => {
    const forward = {
      sourceProvider: "openai",
      targetProvider: "codex-switcher",
      jsonlFilesScanned: 1,
      jsonlFilesMatched: 1,
      jsonlRecordsMatched: 1,
      sqliteDatabasesScanned: 0,
      sqliteDatabasesMatched: 0,
      sqliteRowsMatched: 0,
      methods: ["jsonl"],
    };
    const status = { forward, reverse: forward, repairRequired: true, backupAvailable: true };
    state.status.mockResolvedValue(status);
    state.assessment.mockResolvedValue({ repairRequired: true, adoptable: false });
    await import("./session-history-read-worker.js");
    state.receive?.();
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));
    state.receive?.();
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledTimes(2));
    expect(state.assessment).toHaveBeenCalledOnce();
    // Service returns a new object after TTL + changed stat fingerprint.
    state.status.mockResolvedValue({ ...status });
    state.receive?.();
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledTimes(3));
    expect(state.assessment).toHaveBeenCalledTimes(2);
  });
});
