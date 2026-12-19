// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FindInPageResultEvent, RendererApi } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../test/install-renderer-api.js";
import { FindInPageBar } from "./find-in-page-bar.js";

afterEach(cleanup);

describe("FindInPageBar", () => {
  it("searches as the query changes and navigates between matches", async () => {
    const findInPage = vi
      .fn<RendererApi["findInPage"]>()
      .mockResolvedValue({ apiVersion: 1, requestId: 9 });
    const stopFindInPage = vi.fn<RendererApi["stopFindInPage"]>().mockResolvedValue(undefined);
    let resultListener: ((result: FindInPageResultEvent) => void) | undefined;
    const onFindInPageResult = vi.fn<RendererApi["onFindInPageResult"]>((listener) => {
      resultListener = listener;
      return () => undefined;
    });
    installRendererApi({
      findInPage,
      stopFindInPage,
      onFindInPageResult,
    });

    render(<FindInPageBar onClose={vi.fn()} />);
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "alice" } });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", true, true));

    resultListener?.({
      apiVersion: 1,
      requestId: 9,
      activeMatchOrdinal: 2,
      matches: 4,
      finalUpdate: true,
    });
    expect(await screen.findByText("2 of 4")).toBeTruthy();

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", true, false));
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", false, false));
  });

  it("closes on Escape and clears the native selection", () => {
    const onClose = vi.fn();
    const stopFindInPage = vi.fn<RendererApi["stopFindInPage"]>().mockResolvedValue(undefined);
    installRendererApi({ stopFindInPage });
    render(<FindInPageBar onClose={onClose} />);

    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(stopFindInPage).toHaveBeenCalled();
  });
});
