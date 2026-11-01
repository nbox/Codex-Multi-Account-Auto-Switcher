/**
 * Optional request-scoped admission handoff used while a pre-visible retry is
 * parked. The server owns the actual lease; the handler can only pause and
 * resume it. Implementations must keep parked requests bounded and abortable.
 */
export interface RecoveryAdmissionPort {
  /** Release the active work lease and reserve one bounded parked slot. */
  pause(): boolean;
  /** Reacquire a lease, honoring the caller's existing pre-visible deadline. */
  resume(signal?: AbortSignal): Promise<void>;
}
