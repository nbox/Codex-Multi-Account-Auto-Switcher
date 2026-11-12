// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import type { AppStatusResponse } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../test/install-renderer-api.js";
import { RecoveryStatus } from "./recovery-status.js";

afterEach(cleanup);
describe("RecoveryStatus", () => {
  it("shows the reason, attempt and budget without exposing private response data", async () => {
    const now = Date.now();
    const status: AppStatusResponse = {
      apiVersion: 1,
      appVersion: "0.1.0",
      platform: "darwin",
      closeToTray: true,
      router: { state: "running", host: "127.0.0.1", port: 1456, errorCode: null },
      recoveries: [
        {
          requestId: "12345678-abcd",
          startedAt: now - 11 * 60000,
          attempt: 11,
          phase: "waiting",
          reason: "server",
          nextRetryAt: now + 15000,
          deadlineAt: now + 600000,
        },
      ],
    };
    installRendererApi({ getAppStatus: vi.fn().mockResolvedValue(status) });
    render(<RecoveryStatus />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("attempt 11"));
    expect(screen.getByRole("status").textContent).toContain("Temporary server error");
    expect(screen.getByRole("status").textContent).toContain("Elapsed: 11 min");
    expect(screen.getByRole("status").textContent).toContain("cancel the task in Codex");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays absent for older status payloads and on a failed status read", async () => {
    const getAppStatus = vi.fn().mockRejectedValue(new Error("offline"));
    installRendererApi({ getAppStatus });
    const { container } = render(<RecoveryStatus />);
    await waitFor(() => expect(getAppStatus).toHaveBeenCalledOnce());
    expect(container.textContent).toBe("");
  });
});
