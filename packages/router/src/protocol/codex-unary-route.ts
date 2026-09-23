import type { RouterTraceRequestKind } from "../diagnostics/protocol-trace.js";

export const CODEX_BACKEND_BASE_PATH = "/backend-api/codex";

export const CODEX_STREAMING_ROUTES = [
  { id: "responses", upstreamPath: "responses" },
  { id: "guardian", upstreamPath: "guardian" },
  { id: "guardian-classifier", upstreamPath: "guardian-classifier" },
] as const;

/** Exact surfaces that need a call/sideband lifecycle and are intentionally not proxied yet. */
export const CODEX_UNSUPPORTED_ROUTES = [
  { id: "realtime-calls", upstreamPath: "realtime/calls" },
] as const;

export type CodexUnsupportedRouteId = (typeof CODEX_UNSUPPORTED_ROUTES)[number]["id"];

export type CodexStreamingRouteId = (typeof CODEX_STREAMING_ROUTES)[number]["id"];

const STREAMING_ROUTE_BY_ID = new Map(
  CODEX_STREAMING_ROUTES.map((route) => [route.id, route] as const),
);

export function codexStreamingRouteForLocalPath(pathname: string): CodexStreamingRouteId | null {
  for (const route of CODEX_STREAMING_ROUTES) {
    if (
      pathname === `/v1/${route.upstreamPath}` ||
      pathname === `${CODEX_BACKEND_BASE_PATH}/${route.upstreamPath}`
    ) {
      return route.id;
    }
  }
  return null;
}

export function codexUnsupportedRouteForLocalPath(
  pathname: string,
): CodexUnsupportedRouteId | null {
  return CODEX_UNSUPPORTED_ROUTES.some(
    (route) =>
      pathname === `/v1/${route.upstreamPath}` ||
      pathname === `${CODEX_BACKEND_BASE_PATH}/${route.upstreamPath}`,
  )
    ? "realtime-calls"
    : null;
}

export function codexStreamingRouteById(routeId: CodexStreamingRouteId) {
  const route = STREAMING_ROUTE_BY_ID.get(routeId);
  if (route === undefined) throw new TypeError("Unsupported Codex streaming route");
  return route;
}

export const CODEX_UNARY_ROUTES = [
  {
    id: "responses-compact",
    localPath: "/v1/responses/compact",
    upstreamPath: "responses/compact",
    requestKind: "remote-compaction",
    replayPolicy: "bounded-transient",
  },
  {
    id: "images-generations",
    localPath: "/v1/images/generations",
    upstreamPath: "images/generations",
    requestKind: "image-generation",
    replayPolicy: "confirmed-rejection-only",
  },
  {
    id: "images-edits",
    localPath: "/v1/images/edits",
    upstreamPath: "images/edits",
    requestKind: "image-edit",
    replayPolicy: "confirmed-rejection-only",
  },
  {
    id: "memories-trace-summarize",
    localPath: "/v1/memories/trace_summarize",
    upstreamPath: "memories/trace_summarize",
    requestKind: "memory-summarize",
    replayPolicy: "bounded-transient",
  },
  {
    id: "alpha-search",
    localPath: "/v1/alpha/search",
    upstreamPath: "alpha/search",
    requestKind: "standalone-search",
    replayPolicy: "bounded-transient",
  },
] as const satisfies readonly {
  readonly id: string;
  readonly localPath: string;
  readonly upstreamPath: string;
  readonly requestKind: RouterTraceRequestKind;
  readonly replayPolicy: "confirmed-rejection-only" | "bounded-transient";
}[];

export type CodexUnaryRoute = (typeof CODEX_UNARY_ROUTES)[number];
export type CodexUnaryRouteId = CodexUnaryRoute["id"];

const ROUTES_BY_LOCAL_PATH = new Map<string, CodexUnaryRoute>(
  CODEX_UNARY_ROUTES.map((route) => [route.localPath, route]),
);
const ROUTES_BY_ID = new Map<CodexUnaryRouteId, CodexUnaryRoute>(
  CODEX_UNARY_ROUTES.map((route) => [route.id, route]),
);

export function codexUnaryRouteForLocalPath(pathname: string): CodexUnaryRoute | null {
  const legacy = ROUTES_BY_LOCAL_PATH.get(pathname);
  if (legacy !== undefined) return legacy;
  for (const route of CODEX_UNARY_ROUTES) {
    if (pathname === `${CODEX_BACKEND_BASE_PATH}/${route.upstreamPath}`) return route;
  }
  return null;
}

export function codexUnaryRouteById(routeId: CodexUnaryRouteId): CodexUnaryRoute {
  const route = ROUTES_BY_ID.get(routeId);
  if (route === undefined) throw new TypeError("Unsupported Codex unary route");
  return route;
}
