// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SetupGuide } from "./setup-guide.js";

describe("SetupGuide interactions", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("persists a collapsed guide while keeping its header available to reopen it", async () => {
    const user = userEvent.setup();
    const onShowAccounts = vi.fn();
    const first = render(<SetupGuide onShowAccounts={onShowAccounts} />);

    expect(screen.getByRole("button", { name: "Collapse first setup" })).toBeInstanceOf(
      HTMLButtonElement,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("Add accounts")).toBeInstanceOf(HTMLElement);
    expect(screen.queryByText("Choose whether to show existing chats")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Collapse first setup" }));
    expect(screen.getByRole("button", { name: /First setup/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );

    first.unmount();
    render(<SetupGuide onShowAccounts={onShowAccounts} />);
    const trigger = screen.getByRole("button", { name: /First setup/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Go to accounts" }));
    expect(onShowAccounts).toHaveBeenCalledOnce();
  });
});
