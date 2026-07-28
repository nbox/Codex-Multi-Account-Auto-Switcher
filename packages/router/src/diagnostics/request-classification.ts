import { isReplayableJsonBody } from "../body/replayable-json-body.js";
import type { ProxyRequestBody } from "../server/loopback-proxy-server.js";
import type { RouterTraceRequestKind } from "./protocol-trace.js";
import type { RoutingOperationKind } from "@codex-switcher/core";

const COMPACT_BODY_BYTES = 64 * 1024;

export function classifyRequestTraceKind(body: ProxyRequestBody): RouterTraceRequestKind {
  const anchor = isReplayableJsonBody(body)
    ? typeof body.metadata.previousResponseId === "string"
    : typeof body["previous_response_id"] === "string";
  if (isReplayableJsonBody(body)) {
    return anchor && body.byteLength <= COMPACT_BODY_BYTES
      ? "compact-anchored-continuation"
      : "ordinary-generation";
  }
  const background = body["background"] === true;
  if (background && anchor) return "anchored-background-continuation";
  if (background) return "background-generation";
  const input = body["input"];
  const compactInput =
    typeof input === "string" ||
    (Array.isArray(input) && input.length <= 4) ||
    (typeof input === "object" && input !== null && !Array.isArray(input));
  return anchor && compactInput ? "compact-anchored-continuation" : "ordinary-generation";
}

export function classifyWebSocketRequestTraceKind(input: {
  readonly body: ProxyRequestBody;
  readonly background: boolean;
}): RouterTraceRequestKind {
  const anchor = isReplayableJsonBody(input.body)
    ? typeof input.body.metadata.previousResponseId === "string"
    : typeof input.body["previous_response_id"] === "string";
  if (input.background && anchor) return "anchored-background-continuation";
  if (input.background) return "background-generation";
  return classifyRequestTraceKind(input.body);
}

export function routingOperationKind(requestKind: RouterTraceRequestKind): RoutingOperationKind {
  if (requestKind === "compact-anchored-continuation") return "service-compact";
  if (requestKind === "prewarm") return "service-prewarm";
  if (requestKind === "unknown") return "unknown";
  return "user-generation";
}
