// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NativeCredentialConflictBanner } from "./native-credential-conflict-banner.js";

vi.mock("../localization.js", () => ({
  useAppLocalization: () => ({ t: (key: string) => key }),
}));

const conflict = {
  accountId: "00000000-0000-4000-8000-000000000081",
  displayName: "Ayla Bell",
  email: "ayla@example.com",
  observedAuthSha256: "a".repeat(64),
  savedCredentialSha256: "b".repeat(64),
};

afterEach(cleanup);

describe("NativeCredentialConflictBanner", () => {
  it("offers both explicit choices without exposing credential data", () => {
    const onResolve = vi.fn();
    const { container } = render(
      <NativeCredentialConflictBanner
        conflict={conflict}
        disabled={false}
        pending={null}
        onResolve={onResolve}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "renderer:integration.mode.useCodexSignIn" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "renderer:integration.mode.restoreSavedSignIn" }),
    );
    expect(onResolve.mock.calls).toEqual([["codex"], ["saved"]]);
    expect(container.textContent).not.toContain(conflict.observedAuthSha256);
  });

  it("prevents a second choice while resolution is pending", () => {
    render(
      <NativeCredentialConflictBanner
        conflict={conflict}
        disabled={false}
        pending="saved"
        onResolve={vi.fn()}
      />,
    );
    expect(
      screen
        .getByRole("button", {
          name: "renderer:integration.mode.useCodexSignIn",
        })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", {
          name: "renderer:integration.mode.restoreSavedSignIn",
        })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});
