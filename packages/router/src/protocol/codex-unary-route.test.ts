import { describe, expect, it } from "vitest";

import {
  CODEX_BACKEND_BASE_PATH,
  codexUnaryRouteById,
  codexStreamingRouteForLocalPath,
  codexUnsupportedRouteForLocalPath,
  codexUnaryRouteForLocalPath,
} from "./codex-unary-route.js";

describe("Codex local route registry", () => {
  it("recognizes canonical and legacy streaming routes", () => {
    expect(codexStreamingRouteForLocalPath(`${CODEX_BACKEND_BASE_PATH}/responses`)).toBe(
      "responses",
    );
    expect(codexStreamingRouteForLocalPath("/v1/guardian-classifier")).toBe("guardian-classifier");
    expect(codexStreamingRouteForLocalPath("/v1/files")).toBeNull();
  });

  it("recognizes only fixed unary routes", () => {
    const routes = [
      ["responses/compact", "responses-compact"],
      ["images/generations", "images-generations"],
      ["images/edits", "images-edits"],
      ["memories/trace_summarize", "memories-trace-summarize"],
      ["alpha/search", "alpha-search"],
    ] as const;
    for (const [path, id] of routes) {
      expect(codexUnaryRouteForLocalPath(`${CODEX_BACKEND_BASE_PATH}/${path}`)?.id).toBe(id);
      expect(codexUnaryRouteForLocalPath(`/v1/${path}`)?.id).toBe(id);
    }
    expect(codexUnaryRouteForLocalPath("/v1/anything/else")).toBeNull();
  });

  it("classifies realtime as explicitly unsupported instead of an unknown 404", () => {
    expect(codexUnsupportedRouteForLocalPath(`${CODEX_BACKEND_BASE_PATH}/realtime/calls`)).toBe(
      "realtime-calls",
    );
  });

  it("keeps image replay conservative without disabling safe unary recovery", () => {
    expect(codexUnaryRouteById("images-generations").replayPolicy).toBe("confirmed-rejection-only");
    expect(codexUnaryRouteById("responses-compact").replayPolicy).toBe("bounded-transient");
    expect(codexUnaryRouteById("alpha-search").replayPolicy).toBe("bounded-transient");
  });
});
