// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { markSetupGuideSeen, readSetupGuideFirstLaunch, SetupGuide } from "./setup-guide.js";

function ControlledGuide({
  initiallyExpanded,
  onShowAccounts,
}: {
  readonly initiallyExpanded: boolean;
  readonly onShowAccounts: () => void;
}) {
  const [expanded, setExpanded] = React.useState(initiallyExpanded);
  return (
    <SetupGuide
      expanded={expanded}
      onExpandedChange={setExpanded}
      onShowAccounts={onShowAccounts}
    />
  );
}

describe("SetupGuide interactions", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("uses one accordion trigger to collapse and reopen the guide", async () => {
    const user = userEvent.setup();
    const onShowAccounts = vi.fn();
    render(<ControlledGuide initiallyExpanded onShowAccounts={onShowAccounts} />);

    const trigger = screen.getByRole("button", { name: /First setup/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("Add accounts")).toBeInstanceOf(HTMLElement);
    expect(screen.queryByText("Choose whether to show existing chats")).toBeNull();
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Go to accounts" }));
    expect(onShowAccounts).toHaveBeenCalledOnce();
    expect(document.querySelector(".setup-guide__close")).toBeNull();
  });

  it("opens only for a new installation and treats the legacy preference as already seen", () => {
    expect(readSetupGuideFirstLaunch()).toBe(true);
    markSetupGuideSeen();
    expect(readSetupGuideFirstLaunch()).toBe(false);

    window.localStorage.clear();
    window.localStorage.setItem("codex-switcher:setup-guide-collapsed:v1", "false");
    expect(readSetupGuideFirstLaunch()).toBe(false);
  });
});
