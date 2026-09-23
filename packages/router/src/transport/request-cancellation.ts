export type RequestAbortCode =
  | "downstream-http-request-aborted"
  | "downstream-http-connection-closed"
  | "downstream-websocket-close"
  | "downstream-websocket-transport-closed"
  | "downstream-websocket-transport-error"
  | "router-websocket-close"
  | "router-websocket-output-overflow"
  | "router-websocket-shutdown";

export class RequestAbortError extends Error {
  public constructor(readonly code: RequestAbortCode) {
    super(code);
    this.name = "RequestAbortError";
  }
}

export function requestAbortReason(code: RequestAbortCode): RequestAbortError {
  return new RequestAbortError(code);
}

/** Returns only a bounded local reason; arbitrary AbortSignal reasons stay opaque. */
export function requestCancellationReason(signal: AbortSignal): string {
  return signal.reason instanceof RequestAbortError ? signal.reason.code : "request-cancelled";
}
