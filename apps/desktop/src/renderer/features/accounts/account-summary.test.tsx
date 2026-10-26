// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import type { AccountDto, QuotaWindowDto } from "@codex-switcher/shared-ipc";

import { AccountSelectionSummary, compactQuotaWindows } from "./account-summary.js";

const NOW = new Date("2026-10-26T03:00:00.000Z");
const ACCOUNT: AccountDto = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "owner@example.com",
  displayName: "Owner",
  enabled: true,
  plan: "plus",
  status: "ready",
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
};
const FIVE_HOUR: QuotaWindowDto = {
  absolute: null,
  confidence: "exact",
  durationSeconds: 18_000,
  kind: "short",
  observedAt: NOW.toISOString(),
  remainingPercent: 0,
  usedPercent: 100,
  resetsAt: "2026-10-26T04:30:00.000Z",
  source: "upstream",
  state: "exhausted",
};
const WEEKLY: QuotaWindowDto = {
  ...FIVE_HOUR,
  durationSeconds: 604_800,
  kind: "weekly",
  remainingPercent: 69,
  usedPercent: 31,
  state: "available",
  resetsAt: "2026-10-27T03:00:00.000Z",
};

describe("shared account selection summary", () => {
  afterEach(cleanup);

  it("shows plan, status, both quota windows, reset times and stale data without collapsing them", () => {
    render(
      <AccountSelectionSummary
        account={{
          ...ACCOUNT,
          subscriptionActiveUntil: "2026-10-28T03:00:00.000Z",
          quota: {
            assessment: "stale",
            availability: "exhausted",
            capturedAt: NOW.toISOString(),
            staleAfter: NOW.toISOString(),
            windows: [FIVE_HOUR, WEEKLY],
          },
        }}
        now={NOW}
      />,
    );
    expect(screen.getByText("Plus")).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.getByText("owner@example.com")).toBeTruthy();
    expect(screen.getByText("2d 0h left")).toBeTruthy();
    expect(screen.getByText("5 hours")).toBeTruthy();
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.getByText("Week")).toBeTruthy();
    expect(screen.getByText("69%")).toBeTruthy();
    expect(screen.getByText("Resets in 1 hr 30 min")).toBeTruthy();
    expect(screen.getByText("Resets in 24 hr")).toBeTruthy();
    expect(screen.getByText("Stale")).toBeTruthy();
    expect(screen.getAllByRole("img")).toHaveLength(2);
  });

  it("distinguishes Free, unknown quota and account health without inventing zero or subscription data", () => {
    render(
      <AccountSelectionSummary
        account={{ ...ACCOUNT, plan: "free", status: "reauth-required" }}
        now={NOW}
      />,
    );
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.getByText("Re-authentication required")).toBeTruthy();
    expect(screen.getByText("Subscription date unavailable")).toBeTruthy();
    expect(screen.getByText("No data")).toBeTruthy();
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("does not duplicate an email-like name, imply an unknown plan is paid, or hide disabled state", () => {
    render(
      <AccountSelectionSummary
        account={{
          ...ACCOUNT,
          displayName: "OWNER@example.com",
          plan: undefined,
          enabled: false,
        }}
        now={NOW}
      />,
    );
    expect(screen.getAllByText("owner@example.com")).toHaveLength(1);
    expect(screen.getByText("Plan: Unknown")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
  });

  it("keeps unidentified windows unidentified and uses the existing fallback for monthly-only accounts", () => {
    const unidentified: QuotaWindowDto = { ...FIVE_HOUR, durationSeconds: null };
    expect(
      compactQuotaWindows({
        ...ACCOUNT,
        quota: {
          assessment: "fresh",
          availability: "available",
          capturedAt: NOW.toISOString(),
          staleAfter: NOW.toISOString(),
          windows: [unidentified],
        },
      }),
    ).toEqual([unidentified]);
    render(
      <AccountSelectionSummary
        account={{
          ...ACCOUNT,
          quota: {
            assessment: "fresh",
            availability: "unknown",
            capturedAt: NOW.toISOString(),
            staleAfter: NOW.toISOString(),
            windows: [
              {
                ...FIVE_HOUR,
                kind: "monthly",
                durationSeconds: null,
                remainingPercent: null,
                usedPercent: null,
                resetsAt: null,
                state: "unknown",
              },
            ],
          },
        }}
        now={NOW}
      />,
    );
    expect(screen.getByText("Month")).toBeTruthy();
    expect(screen.getByText("Reset time unknown")).toBeTruthy();
    expect(screen.queryByText("5 hours")).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
  });
});
