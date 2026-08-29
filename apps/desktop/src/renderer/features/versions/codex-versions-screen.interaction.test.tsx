// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CodexVersionsResponse, RendererApi } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../../test/install-renderer-api.js";
import { CodexVersionsScreen } from "./codex-versions-screen.js";

const SNAPSHOT: CodexVersionsResponse = {
  apiVersion: 1,
  platform: "darwin",
  architecture: "arm64",
  installedVersion: "26.825.32147",
  latestVersion: "26.825.41651",
  checkedAt: "2026-08-29T04:00:00.000Z",
  fromCache: false,
  historyAvailable: true,
  releases: [
    {
      version: "26.825.41651",
      publishedAt: "2026-08-29T03:36:39.000Z",
      sizeBytes: 595_252_422,
      latest: true,
      downloadAvailable: true,
    },
    {
      version: "26.825.32147",
      publishedAt: "2026-08-28T06:56:03.000Z",
      sizeBytes: 594_222_100,
      latest: false,
      downloadAvailable: true,
    },
  ],
};

describe("CodexVersionsScreen interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("loads official releases and opens the selected version", async () => {
    const listCodexVersions = vi.fn<RendererApi["listCodexVersions"]>().mockResolvedValue(SNAPSHOT);
    const openCodexVersionDownload = vi
      .fn<RendererApi["openCodexVersionDownload"]>()
      .mockResolvedValue({ apiVersion: 1, opened: true });
    installRendererApi({ listCodexVersions, openCodexVersionDownload });

    const user = userEvent.setup();
    render(<CodexVersionsScreen />);

    expect(await screen.findAllByText("26.825.41651")).toHaveLength(2);
    expect(screen.getAllByText("26.825.32147")).toHaveLength(2);
    expect(listCodexVersions).toHaveBeenCalledWith(true);

    await user.click(screen.getAllByRole("button", { name: "Open download" })[1]!);
    await waitFor(() => expect(openCodexVersionDownload).toHaveBeenCalledWith("26.825.32147"));
  });

  it("shows the last successful result notice when the source falls back to cache", async () => {
    installRendererApi({
      listCodexVersions: vi.fn().mockResolvedValue({ ...SNAPSHOT, fromCache: true }),
    });

    render(<CodexVersionsScreen />);

    expect(
      await screen.findByText(
        "The official channel is temporarily unavailable. Showing the last successful result.",
      ),
    ).toBeTruthy();
  });
});
