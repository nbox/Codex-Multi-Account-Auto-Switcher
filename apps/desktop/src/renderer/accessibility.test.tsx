import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { PrimaryNavigation } from "./app.js";

describe("renderer accessibility", () => {
  it("exposes every route as a keyboard-native link and identifies the current page", () => {
    const markup = renderToStaticMarkup(<PrimaryNavigation activeRoute="usage" />);

    expect(markup.match(/<a /gu)).toHaveLength(7);
    expect(markup).toContain('href="#/usage"');
    expect(markup).toContain('aria-current="page"');
    expect(markup.match(/aria-current="page"/gu)).toHaveLength(1);
    expect(markup).toContain('aria-label="Primary navigation"');
  });

  it("hides diagnostics navigation when the production preference is disabled", () => {
    const markup = renderToStaticMarkup(
      <PrimaryNavigation activeRoute="dashboard" diagnosticsVisible={false} />,
    );
    expect(markup).not.toContain("#/diagnostics");
    expect(markup).toContain("#/settings");
  });
});
