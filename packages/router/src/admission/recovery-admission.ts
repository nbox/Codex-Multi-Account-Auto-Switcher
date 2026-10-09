/**
 * Optional request-scoped admission handoff used while a pre-visible retry is
 * parked. The server owns the actual lease; the handler can only pause and
 * resume it. Implementations must keep parked requests bounded and abortable.
 */
export interface RecoveryAdmissionPort {
  /** Release the active work lease and reserve one bounded parked slot. */
  pause(): boolean;
  /** Reacquire an active work lease immediately before the next attempt. */
  resume(): Promise<void>;
}
