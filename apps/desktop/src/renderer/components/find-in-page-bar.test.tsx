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
    const input = screen.getByRole<HTMLInputElement>("searchbox");
    fireEvent.change(input, { target: { value: "alice" } });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", true, true));

    resultListener?.({
      apiVersion: 1,
      requestId: 9,
      activeMatchOrdinal: 2,
      // Chromium also counts the query value in the search input itself.
      matches: 5,
      finalUpdate: true,
    });
    expect(await screen.findByText("2 of 4")).toBeTruthy();

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", true, false));
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", false, false));
  });

  it("does not report the search input as a page match", async () => {
    const findInPage = vi
      .fn<RendererApi["findInPage"]>()
      .mockResolvedValue({ apiVersion: 1, requestId: 9 });
    const stopFindInPage = vi.fn<RendererApi["stopFindInPage"]>().mockResolvedValue(undefined);
    let resultListener: ((result: FindInPageResultEvent) => void) | undefined;
    installRendererApi({
      findInPage,
      stopFindInPage,
      onFindInPageResult: (listener) => {
        resultListener = listener;
        return () => undefined;
      },
    });

    render(<FindInPageBar onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "alice" } });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", true, true));

    resultListener?.({
      apiVersion: 1,
      requestId: 9,
      activeMatchOrdinal: 1,
      matches: 1,
      finalUpdate: true,
    });

    expect(await screen.findByText("No matches")).toBeTruthy();
    expect(stopFindInPage).toHaveBeenCalled();
  });

  it("skips the input match when a page match exists and keeps the caret focused", async () => {
    const findInPage = vi
      .fn<RendererApi["findInPage"]>()
      .mockResolvedValueOnce({ apiVersion: 1, requestId: 9 })
      .mockResolvedValueOnce({ apiVersion: 1, requestId: 10 });
    const stopFindInPage = vi.fn<RendererApi["stopFindInPage"]>().mockResolvedValue(undefined);
    let resultListener: ((result: FindInPageResultEvent) => void) | undefined;
    installRendererApi({
      findInPage,
      stopFindInPage,
      onFindInPageResult: (listener) => {
        resultListener = listener;
        return () => undefined;
      },
    });

    render(<FindInPageBar onClose={vi.fn()} />);
    const input = screen.getByRole<HTMLInputElement>("searchbox");
    fireEvent.change(input, { target: { value: "alice" } });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", true, true));
    input.focus();
    Object.defineProperties(input, {
      selectionStart: { configurable: true, value: 3 },
      selectionEnd: { configurable: true, value: 3 },
    });
    fireEvent.select(input);

    resultListener?.({
      apiVersion: 1,
      requestId: 9,
      activeMatchOrdinal: 2,
      matches: 2,
      finalUpdate: true,
    });

    await waitFor(() => expect(findInPage).toHaveBeenCalledWith("alice", true, true));
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);
  });

  it("restores focus and the caret after deleting a character", async () => {
    const findInPage = vi
      .fn<RendererApi["findInPage"]>()
      .mockResolvedValue({ apiVersion: 1, requestId: 9 });
    installRendererApi({
      findInPage,
      stopFindInPage: vi.fn<RendererApi["stopFindInPage"]>().mockResolvedValue(undefined),
      onFindInPageResult: () => () => undefined,
    });

    render(<FindInPageBar onClose={vi.fn()} />);
    const input = screen.getByRole<HTMLInputElement>("searchbox");
    fireEvent.change(input, { target: { value: "alice" } });
    input.focus();
    Object.defineProperties(input, {
      selectionStart: { configurable: true, value: 4 },
      selectionEnd: { configurable: true, value: 4 },
    });
    fireEvent.change(input, { target: { value: "alic" } });

    await waitFor(() => {
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(4);
      expect(input.selectionEnd).toBe(4);
    });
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
