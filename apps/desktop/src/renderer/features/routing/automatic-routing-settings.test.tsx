import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { AutomaticRoutingSettings } from "./automatic-routing-settings.js";

describe("AutomaticRoutingSettings", () => {
  it("distinguishes a saved preference from operational routing", () => {
    const markup = renderToStaticMarkup(
      <AutomaticRoutingSettings
        accounts={[]}
        connected={false}
        busy={false}
        onPreferences={() => undefined}
        onStrategy={() => undefined}
        saving={false}
        routing={{
          apiVersion: 1,
          mode: "automatic",
          globalPinAccountId: null,
          automaticStrategy: "active-first",
          activeAccountId: null,
          accountPoolMode: "compatible",
          customAccountIds: [],
          requireModelCompatibility: true,
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxRetryAttempts: 20,
          maxRetryAttemptsPerAccount: 3,
        }}
      />,
    );

    expect(markup).toContain("Saved, not running");
    expect(markup).toContain("Connect Codex before this setting can route requests");
    expect(markup).toContain("Use until unavailable");
    expect(markup).toContain("Recommended");
    expect(markup).toContain("Maximum attempts per request");
    expect(markup).toContain("Maximum attempts per account");
    expect(markup).toContain("Recovery time limit");
    expect(markup).toContain("Base delay between retries");
    expect(markup).toContain("Wait before trying the same account again.");
    expect(markup).toContain("Delay between pool rounds");
    expect(markup).toContain("Wait before checking the full account pool again.");
    expect(markup).toContain(
      "OpenAI suggestion is kept in diagnostics; automatic retries use your selected delay.",
    );
    expect(markup).toContain('value="200"');
    expect(markup).toContain('value="5000"');
    expect(markup).toContain('value="10000"');
    expect(markup).toContain('value="28800000"');
    expect(markup).toContain('value="43200000">12h');
    expect(markup).toContain('value="600000"');
    expect(markup).toContain('value="15000"');
    expect(markup).toContain('value="20000"');
    expect(markup).toMatch(/<fieldset[^>]*disabled=""/u);
  });

  it("shows an explicit paused state when one account is locked", () => {
    const markup = renderToStaticMarkup(
      <AutomaticRoutingSettings
        accounts={[]}
        connected
        busy={false}
        onPreferences={() => undefined}
        onStrategy={() => undefined}
        saving={false}
        routing={{
          apiVersion: 1,
          mode: "manual",
          globalPinAccountId: "00000000-0000-4000-8000-000000000081",
          automaticStrategy: "quota-aware",
          activeAccountId: "00000000-0000-4000-8000-000000000082",
          accountPoolMode: "compatible",
          customAccountIds: [],
          requireModelCompatibility: true,
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxRetryAttempts: 20,
          maxRetryAttemptsPerAccount: 3,
        }}
      />,
    );

    expect(markup).toContain("Paused by account lock");
    expect(markup).toContain("Manage in Dashboard");
    expect(markup).toContain("Use the largest verified balance");
    expect(markup).toContain("Other distribution options");
    expect(markup).not.toMatch(/<fieldset[^>]*disabled=""/u);
  });
});
