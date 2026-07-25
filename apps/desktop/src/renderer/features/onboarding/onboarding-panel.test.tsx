import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { OnboardingPanel } from "./onboarding-panel.js";

describe("OnboardingPanel", () => {
  it("guides a first-run user through account, routing and integration links", () => {
    const markup = renderToStaticMarkup(<OnboardingPanel />);
    expect(markup).toContain("Set up local account routing");
    expect(markup).toContain("#/accounts");
    expect(markup).toContain("#/routing");
    expect(markup).toContain("#/integration");
    expect(markup).not.toContain("accessToken");
  });
});
