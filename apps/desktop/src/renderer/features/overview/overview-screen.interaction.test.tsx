// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RendererApi } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../../test/install-renderer-api.js";
import { OverviewScreen } from "./overview-screen.js";

const FLOW_ID = "11111111-1111-4111-8111-111111111111";

describe("OverviewScreen interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("starts, copies, and cancels a browser authorization without trapping the UI", async () => {
    const listAccounts = vi
      .fn<RendererApi["listAccounts"]>()
      .mockResolvedValue({ apiVersion: 1, accounts: [] });
    const startAuthorization = vi.fn<RendererApi["startAuthorization"]>().mockResolvedValue({
      apiVersion: 1,
      authorizationUrl: "https://auth.openai.com/authorize?fixture=1",
      browser: "opened",
      flowId: FLOW_ID,
    });
    const getAuthorizationStatus = vi
      .fn<RendererApi["getAuthorizationStatus"]>()
      .mockResolvedValue({ apiVersion: 1, flowId: FLOW_ID, state: "pending" });
    const copyAuthorizationUrl = vi
      .fn<RendererApi["copyAuthorizationUrl"]>()
      .mockResolvedValue({ apiVersion: 1, copied: true, flowId: FLOW_ID });
    const cancelAuthorization = vi
      .fn<RendererApi["cancelAuthorization"]>()
      .mockResolvedValue({ apiVersion: 1, cancelled: true, flowId: FLOW_ID });

    installRendererApi({
      cancelAuthorization,
      copyAuthorizationUrl,
      getAuthorizationStatus,
      getIntegrationMode: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        available: true,
        errorCode: null,
        mode: "automatic-router",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts,
      startAuthorization,
    });

    const user = userEvent.setup();
    const { container } = render(<OverviewScreen setupGuideFirstLaunch />);
    const overview = container.querySelector(".overview-panel");
    expect(overview?.firstElementChild?.classList.contains("setup-guide")).toBe(true);
    expect(screen.getByRole("button", { name: /First setup/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );

    await user.click(await screen.findByRole("button", { name: "Add account" }));

    expect(startAuthorization).toHaveBeenCalledWith(undefined);
    expect(
      await screen.findByDisplayValue("https://auth.openai.com/authorize?fixture=1"),
    ).toBeInstanceOf(HTMLInputElement);

    await user.click(screen.getByRole("button", { name: "Copy authorization link" }));
    await waitFor(() => expect(copyAuthorizationUrl).toHaveBeenCalledWith(FLOW_ID));
    expect(await screen.findByText("Authorization link copied.")).toBeInstanceOf(HTMLElement);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancelAuthorization).toHaveBeenCalledWith(FLOW_ID));
    expect(screen.queryByDisplayValue("https://auth.openai.com/authorize?fixture=1")).toBeNull();
    expect(screen.getByText("Authorization cancelled.")).toBeInstanceOf(HTMLElement);
  });

  it("places the collapsed guide after the accounts on later launches", async () => {
    installRendererApi({
      getIntegrationMode: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        available: true,
        errorCode: null,
        mode: "automatic-router",
      }),
      getIntegrationStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        bound: false,
        cli: "found",
        code: "not-connected",
        configExists: false,
        managed: false,
        restartRequired: false,
        router: "not-checked",
      }),
      getRoutingStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        activeAccountId: null,
        automaticStrategy: "active-first",
        globalPinAccountId: null,
        mode: "automatic",
      }),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    const { container } = render(<OverviewScreen />);
    await screen.findByRole("button", { name: "Add account" });
    const overview = container.querySelector(".overview-panel");
    expect(overview?.lastElementChild?.classList.contains("setup-guide")).toBe(true);
    expect(screen.getByRole("button", { name: /First setup/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });
});
