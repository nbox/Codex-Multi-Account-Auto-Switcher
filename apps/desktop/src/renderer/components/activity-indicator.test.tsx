import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { ActivityIndicator, LoadingState } from "./activity-indicator.js";

describe("ActivityIndicator", () => {
  it("stays decorative when an adjacent label describes the operation", () => {
    const markup = renderToStaticMarkup(<ActivityIndicator />);

    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("activity-indicator--small");
  });

  it("announces a named loading state without exposing the decorative spinner", () => {
    const markup = renderToStaticMarkup(
      <LoadingState compact>Loading account status…</LoadingState>,
    );

    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain('role="status"');
    expect(markup).toContain("Loading account status…");
  });
});
