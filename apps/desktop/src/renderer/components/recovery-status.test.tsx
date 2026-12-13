// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import type { AppStatusResponse } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../test/install-renderer-api.js";
import { RecoveryStatus } from "./recovery-status.js";

afterEach(cleanup);
const baseStatus = {
  apiVersion: 1,
  appVersion: "0.1.0",
  platform: "darwin",
  closeToTray: true,
  router: { state: "running", host: "127.0.0.1", port: 1456, errorCode: null },
} as const satisfies AppStatusResponse;

describe("RecoveryStatus", () => {
  it("keeps timing and attempt details out of the collapsed live summary", async () => {
    const now = Date.now();
    const status: AppStatusResponse = {
      ...baseStatus,
      recoveries: [
        {
          requestId: "12345678-abcd",
          startedAt: now - 11 * 60000,
          attempt: 11,
          maxAttempts: 20,
          phase: "waiting",
          reason: "server",
          nextRetryAt: now - 1000,
          deadlineAt: now + 600000,
        },
      ],
    };
    installRendererApi({ getAppStatus: vi.fn().mockResolvedValue(status) });
    render(<RecoveryStatus />);
    const summary = await screen.findByRole("status");
    expect(summary.textContent).toContain("Temporary server error");
    expect(summary.textContent).toContain("Requests: 1");
    expect(summary.textContent).not.toContain("12345678");
    expect(summary.textContent).not.toContain("Elapsed");
    const details = screen.getByText("Details").closest("details");
    expect(details?.open).toBe(false);
    fireEvent.click(screen.getByText("Details"));
    expect(details?.open).toBe(true);
    expect(details?.textContent).toContain("Attempt 11 of 20");
    expect(details?.textContent).toContain("Waiting to retry");
    expect(details?.textContent).not.toContain("Next attempt in 0 s");
  });

  it("shows overload separately from other server errors and only counts actual account switches", async () => {
    const now = Date.now();
    const status: AppStatusResponse = {
      ...baseStatus,
      recoveries: [
        {
          requestId: "12345678-overload",
          startedAt: now,
          attempt: 3,
          maxAttempts: 20,
          phase: "response",
          reason: "overload",
          accountSwitches: 1,
          nextRetryAt: null,
          deadlineAt: null,
        },
        {
          requestId: "87654321-server",
          startedAt: now,
          attempt: 2,
          maxAttempts: 20,
          phase: "waiting",
          reason: "server",
          nextRetryAt: now + 15_000,
          deadlineAt: null,
        },
      ],
    };
    installRendererApi({ getAppStatus: vi.fn().mockResolvedValue(status) });
    render(<RecoveryStatus />);

    const summary = await screen.findByRole("status");
    expect(summary.textContent).toContain("Requests: 2");
    expect(summary.textContent).not.toContain("Account switches");
    const disclosure = screen.getByText("Details");
    fireEvent.click(disclosure);
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("OpenAI servers are overloaded");
    expect(rows[0]?.textContent).toContain("Account switches: 1");
    expect(rows[1]?.textContent).toContain("Temporary server error");
    expect(rows[1]?.textContent).toContain("Next attempt in");
    expect(rows[1]?.textContent).not.toContain("Account switches");
  });

  it.each([
    ["attempts", "capacity", "All retry attempts were used"],
    ["bound-quota", "quota", "This request must stay on the original account"],
  ] as const)(
    "shows the stop action for %s without more activity",
    async (stopReason, reason, message) => {
      const status: AppStatusResponse = {
        ...baseStatus,
        lastRecoveryStop: {
          requestId: "12345678-abcd",
          stoppedAt: Date.now(),
          stopReason,
          reason,
          attempt: 2,
          maxAttempts: 2,
          elapsedMs: 60_000,
          remainingMs: 8 * 60 * 60_000,
        },
      };
      installRendererApi({ getAppStatus: vi.fn().mockResolvedValue(status) });
      render(<RecoveryStatus />);
      const summary = await screen.findByRole("status");
      expect(summary.textContent).toContain(message);
      expect(summary.textContent).not.toContain("Retrying automatically");
      expect(summary.textContent).not.toContain("12345678");
    },
  );

  it("stays absent for older status payloads and on a failed status read", async () => {
    const getAppStatus = vi.fn().mockRejectedValue(new Error("offline"));
    installRendererApi({ getAppStatus });
    const { container } = render(<RecoveryStatus />);
    await waitFor(() => expect(getAppStatus).toHaveBeenCalledOnce());
    expect(container.textContent).toBe("");
  });
});
