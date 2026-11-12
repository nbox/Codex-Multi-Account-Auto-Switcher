// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RendererApi } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../test/install-renderer-api.js";
import { NativeSwitchGuardBanner, NativeSwitchGuardStatus } from "./native-switch-guard-banner.js";

describe("NativeSwitchGuardBanner", () => {
  afterEach(cleanup);

  it("shows an announced loading reason while token updates finish", () => {
    const { container } = render(
      <NativeSwitchGuardBanner onRetry={vi.fn()} retrying={false} state="refresh-draining" />,
    );

    expect(screen.getByRole("status").textContent).toContain(
      "Waiting for token updates to finish before switching accounts",
    );
    expect(container.querySelector(".activity-indicator")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("announces account switching with a loader", () => {
    render(<NativeSwitchGuardBanner onRetry={vi.fn()} retrying={false} state="switching" />);

    expect(screen.getByRole("status").textContent).toContain(
      "Switching accounts and restarting Codex",
    );
  });

  it("keeps an ownership warning visible and offers a retry without a false loader", async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <NativeSwitchGuardBanner onRetry={onRetry} retrying={false} state="ownership-unverified" />,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "The safety of changing sign-in data could not be verified",
    );
    expect(container.querySelector(".activity-indicator")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("explains an unlinked interface account without claiming switching is disabled", () => {
    render(
      <NativeSwitchGuardBanner
        onRetry={vi.fn()}
        retrying={false}
        state="interface-account-unset"
      />,
    );

    const message = screen.getByRole("alert").textContent;
    expect(message).toContain("The Codex interface account is not linked");
    expect(message).toContain("switching accounts remains available");
  });

  it("shows the switching restriction without assuming Codex is open", () => {
    render(
      <NativeSwitchGuardBanner onRetry={vi.fn()} retrying={false} state="profile-unverified" />,
    );

    expect(screen.getByRole("alert").textContent).toContain("Account switching is paused");
    expect(screen.getByRole("link", { name: "Codex integration" }).getAttribute("href")).toBe(
      "#/integration",
    );
  });

  it("shows a read failure with a disabled retry button while rechecking", () => {
    render(<NativeSwitchGuardBanner onRetry={vi.fn()} retrying state="status-unavailable" />);

    expect(screen.getByRole("alert").textContent).toContain(
      "Could not check whether account switching is safe",
    );
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Check again" }).disabled).toBe(
      true,
    );
  });
});

describe("NativeSwitchGuardStatus", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("updates from main-process invalidations and unsubscribes on unmount", async () => {
    let listener: (() => void) | undefined;
    let state = "ready" as "ready" | "refresh-draining" | "switching";
    const unsubscribe = vi.fn();
    const getNativeSwitchGuardStatus = vi.fn<RendererApi["getNativeSwitchGuardStatus"]>(() =>
      Promise.resolve({ apiVersion: 1, state }),
    );
    installRendererApi({
      getNativeSwitchGuardStatus,
      onNativeSwitchGuardChanged: (nextListener) => {
        listener = nextListener;
        return unsubscribe;
      },
    });

    const { unmount } = render(<NativeSwitchGuardStatus />);
    await waitFor(() => expect(getNativeSwitchGuardStatus).toHaveBeenCalledOnce());
    expect(screen.queryByRole("status")).toBeNull();

    state = "refresh-draining";
    act(() => listener?.());
    expect((await screen.findByRole("status")).textContent).toContain(
      "Waiting for token updates to finish before switching accounts",
    );

    state = "switching";
    act(() => listener?.());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "Switching accounts and restarting Codex",
      ),
    );

    state = "ready";
    act(() => listener?.());
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("retries an unavailable status and ignores an older in-flight read", async () => {
    let resolveFirst!: (value: { apiVersion: 1; state: "ready" }) => void;
    const firstRead = new Promise<{ apiVersion: 1; state: "ready" }>((resolve) => {
      resolveFirst = resolve;
    });
    const getNativeSwitchGuardStatus = vi
      .fn<RendererApi["getNativeSwitchGuardStatus"]>()
      .mockReturnValueOnce(firstRead)
      .mockResolvedValueOnce({ apiVersion: 1, state: "ownership-unverified" })
      .mockResolvedValueOnce({ apiVersion: 1, state: "ready" });
    let listener: (() => void) | undefined;
    installRendererApi({
      getNativeSwitchGuardStatus,
      onNativeSwitchGuardChanged: (nextListener) => {
        listener = nextListener;
        return () => undefined;
      },
    });

    const user = userEvent.setup();
    render(<NativeSwitchGuardStatus />);
    await waitFor(() => expect(getNativeSwitchGuardStatus).toHaveBeenCalledOnce());
    act(() => listener?.());
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The safety of changing sign-in data could not be verified",
    );

    act(() => resolveFirst({ apiVersion: 1, state: "ready" }));
    expect(screen.getByRole("alert")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("polls while a transition is draining and stops once it is ready", async () => {
    let poll: (() => void) | undefined;
    const setInterval = vi.spyOn(window, "setInterval").mockImplementation((handler) => {
      poll = handler;
      return 123 as unknown as ReturnType<typeof setInterval>;
    });
    const clearInterval = vi.spyOn(window, "clearInterval").mockImplementation(() => undefined);
    const getNativeSwitchGuardStatus = vi
      .fn<RendererApi["getNativeSwitchGuardStatus"]>()
      .mockResolvedValueOnce({ apiVersion: 1, state: "refresh-draining" })
      .mockResolvedValueOnce({ apiVersion: 1, state: "ready" });
    installRendererApi({
      getNativeSwitchGuardStatus,
      onNativeSwitchGuardChanged: () => () => undefined,
    });

    render(<NativeSwitchGuardStatus />);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 1_000);
    act(() => poll?.());
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(clearInterval).toHaveBeenCalledWith(123);
  });
});
