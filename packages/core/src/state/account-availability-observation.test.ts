import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import type { AccountIssue, ManagedAccount } from "../domain/account.js";
import { withAccountAvailabilityObservation } from "./account-availability-observation.js";

const NOW = "2026-10-14T00:00:00.000Z";
const ACCOUNT: ManagedAccount = {
  id: accountId("11111111-1111-4111-8111-111111111111"),
  email: "fixture@example.test",
  normalizedEmail: "fixture@example.test",
  status: "ready",
  enabled: true,
  manuallyPinned: false,
  routingPriority: 3,
  createdAt: NOW,
  updatedAt: NOW,
};
const issue: AccountIssue = {
  code: "refresh-rejected",
  source: "credential-refresh",
  observedAt: NOW,
  httpStatus: 400,
  providerCode: "refresh_token_invalidated",
};

describe("availability observation evidence", () => {
  it("keeps exhausted quota after unrelated success and transient probe failures", () => {
    const account = { ...ACCOUNT, status: "quota-exhausted" } as const;
    for (const evidence of ["credential-refresh", "account-check"] as const) {
      expect(withAccountAvailabilityObservation(account, "ready", evidence)).toBe(account);
    }
    expect(withAccountAvailabilityObservation(account, "cooldown", "failure")).toBe(account);
    expect(withAccountAvailabilityObservation(account, "cooldown", "quota-refresh")).toBe(account);
    expect(withAccountAvailabilityObservation(account, "ready", "quota-refresh").status).toBe(
      "ready",
    );
    expect(
      withAccountAvailabilityObservation(account, "reauth-required", "failure", issue).status,
    ).toBe("reauth-required");
  });

  it.each(["reauth-required", "error"] as const)(
    "preserves %s and its exact original cause across every inconclusive observation",
    (status) => {
      const account = { ...ACCOUNT, status, issue };
      for (const target of ["cooldown", "error", "reauth-required", "quota-exhausted"] as const) {
        expect(
          withAccountAvailabilityObservation(account, target, "failure", {
            code: "service-unavailable",
            source: "quota-refresh",
            observedAt: NOW,
          }),
        ).toBe(account);
      }
      expect(withAccountAvailabilityObservation(account, "ready", "quota-refresh")).toBe(account);
      expect(withAccountAvailabilityObservation(account, "ready", "account-check")).toBe(account);
      const repaired = withAccountAvailabilityObservation(account, "ready", "credential-refresh");
      expect(repaired.status).toBe("ready");
      expect(repaired).not.toHaveProperty("issue");
    },
  );

  it.each(["quota-refresh", "account-check", "credential-refresh"] as const)(
    "clears an attention cause only with matching %s success",
    (source) => {
      const account = {
        ...ACCOUNT,
        status: "error" as const,
        issue: { code: "response-invalid" as const, source, observedAt: NOW },
      };
      for (const evidence of ["quota-refresh", "account-check", "credential-refresh"] as const) {
        const updated = withAccountAvailabilityObservation(account, "ready", evidence);
        if (source === evidence) {
          expect(updated.status).toBe("ready");
          expect(updated).not.toHaveProperty("issue");
        } else expect(updated).toBe(account);
      }
    },
  );

  it("does not heal an unexplained error or mutate disabled accounts", () => {
    const error = { ...ACCOUNT, status: "error" as const };
    for (const evidence of ["quota-refresh", "account-check", "credential-refresh"] as const) {
      expect(withAccountAvailabilityObservation(error, "ready", evidence)).toBe(error);
    }
    const disabled = { ...ACCOUNT, enabled: false, status: "disabled" as const, issue };
    expect(withAccountAvailabilityObservation(disabled, "ready", "credential-refresh")).toBe(
      disabled,
    );
  });

  it("requires genuine credential repair for a legacy reauth row and retains invalid transitions", () => {
    const legacy = { ...ACCOUNT, status: "reauth-required" as const };
    expect(withAccountAvailabilityObservation(legacy, "ready", "quota-refresh")).toBe(legacy);
    expect(withAccountAvailabilityObservation(legacy, "ready", "account-check")).toBe(legacy);
    expect(withAccountAvailabilityObservation(legacy, "ready", "credential-refresh").status).toBe(
      "ready",
    );
    const blocked = { ...legacy, issue };
    expect(withAccountAvailabilityObservation(blocked, "unknown", "credential-refresh")).toBe(
      blocked,
    );
  });

  it.each(["refresh-rejected", "credential-missing"] as const)(
    "retains a newly proven %s refresh-chain blocker ahead of a generic quota error",
    (code) => {
      const original = {
        ...ACCOUNT,
        status: "error" as const,
        issue: {
          code: "response-invalid" as const,
          source: "quota-refresh" as const,
          observedAt: NOW,
        },
      };
      const incoming = { ...issue, code };
      const rejected = withAccountAvailabilityObservation(
        original,
        "reauth-required",
        "failure",
        incoming,
      );
      expect(rejected).toMatchObject({ status: "reauth-required", issue: incoming });
      expect(withAccountAvailabilityObservation(rejected, "ready", "quota-refresh")).toBe(rejected);
    },
  );

  it("retains an existing rejected chain ahead of a later missing refresh token", () => {
    const original = { ...ACCOUNT, status: "reauth-required" as const, issue };
    expect(
      withAccountAvailabilityObservation(original, "reauth-required", "failure", {
        code: "credential-missing",
        source: "credential-refresh",
        observedAt: "2026-10-14T00:01:00.000Z",
      }),
    ).toBe(original);
  });
});
