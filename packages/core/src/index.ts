export { classifyAccountPlan, type AccountPlanClass } from "./domain/account-plan.js";
export {
  modelAccessStates,
  modelCapabilitySources,
  type AccountModelCapability,
  type ModelAccessState,
  type ModelCapabilitySource,
} from "./domain/model-capability.js";
export {
  createAsyncMutex,
  MutexAcquisitionAbortedError,
  MutexClosedError,
  type AsyncMutex,
} from "./concurrency/async-mutex.js";
export {
  accountAvailabilityStates,
  accountIssueCodes,
  accountIssueSources,
  accountCredentialSources,
  accountRoutingPriorities,
  DEFAULT_ACCOUNT_ROUTING_PRIORITY,
  normalizeAccountEmail,
  withAccountAvailability,
  type AccountAvailability,
  type AccountIssue,
  type AccountIssueCode,
  type AccountIssueSource,
  type AccountCredentialSource,
  type AccountRoutingPriority,
  type ManagedAccount,
} from "./domain/account.js";
export {
  withAccountAvailabilityObservation,
  type AccountAvailabilityEvidence,
} from "./state/account-availability-observation.js";
export {
  accountId,
  requestId,
  runtimeSessionId,
  type AccountId,
  type RequestId,
  type RuntimeSessionId,
} from "./domain/ids.js";
export {
  areAbsoluteQuotasComparable,
  selectNextQuotaResetCredit,
  validateQuotaResetCredits,
  validateQuotaWindow,
  type AbsoluteQuota,
  type AccountQuotaSnapshot,
  type QuotaConfidence,
  type QuotaResetCredit,
  type QuotaResetCredits,
  type QuotaResetCreditStatus,
  type QuotaResetType,
  type QuotaSource,
  type QuotaWindow,
  type QuotaWindowKind,
} from "./domain/quota.js";
export {
  parseRetryAfterBodyMs,
  parseRetryAfterHeaderMs,
  type HeaderReader,
} from "./quota/retry-after.js";
export {
  effectiveQuotaRemainingPercent,
  type QuotaRemainingWindow,
} from "./quota/effective-remaining.js";
export {
  applySecondaryQuotaConstraint,
  type SecondaryConstraintReason,
  type SecondaryConstraintResult,
} from "./quota/secondary-constraint.js";
export {
  planQuotaCapacity,
  presentQuotaWindow,
  type QuotaCapacityAvailability,
  type QuotaCapacityPlan,
  type QuotaCapacityReason,
  type QuotaWindowPresentation,
  type QuotaWindowPresentationState,
} from "./quota/capacity-plan.js";
export {
  assessQuotaSnapshot,
  type AssessQuotaSnapshotOptions,
  type QuotaSnapshotAssessment,
  type QuotaSnapshotAssessmentState,
} from "./quota/snapshot-assessment.js";
export {
  QuotaResetScheduler,
  type QuotaResetEvent,
  type QuotaResetScheduleEntry,
  type QuotaResetScheduleInput,
  type QuotaResetScheduleResult,
  type QuotaResetScheduleSkip,
  type QuotaResetScheduleSkipReason,
  type QuotaResetSchedulerOptions,
} from "./quota/reset-scheduler.js";
export {
  DEFAULT_HEALTH_SCORE_CONFIG,
  HealthScoreTracker,
  type AccountHealthScore,
  type HealthScoreConfig,
  type HealthScoreEvent,
  type HealthScoreReason,
} from "./health/health-score.js";
export {
  replayBarrierKinds,
  automaticAccountPoolModes,
  type AutomaticAccountPoolMode,
  type AutomaticRoutingPolicy,
  type AutomaticRoutingStrategy,
  type ReplayBarrier,
  type RoutingDecision,
  type RoutingEvent,
  type RoutingOperationKind,
  type RoutingStrategy,
  type RuntimeSession,
} from "./domain/routing.js";
export {
  type ResponseTokenUsage,
  type TokenUsageAccountAggregate,
  type TokenUsageAggregate,
  type TokenUsageDayAggregate,
  type TokenUsageModelAggregate,
  type TokenUsageTotals,
} from "./domain/token-usage.js";
export {
  type RoutingUsageAccountAggregate,
  type RoutingUsageAggregate,
  type RoutingUsageDayAggregate,
  type RoutingUsageTotals,
} from "./domain/routing-usage.js";
export {
  selectManualAccount,
  type ManualAccountPin,
  type ManualAccountPins,
  type ManualAccountSelection,
  type ManualPinScope,
  type ManualPinUnavailableReason,
  type ManualSelectionCandidate,
  type PrioritizedSelectionCandidate,
} from "./routing/selector.js";
export {
  selectQuotaAwareAccount,
  type AutomaticAccountSelection,
  type AutomaticQuotaCandidate,
  type AutomaticSelectionSkip,
  type AutomaticSelectionSkipReason,
} from "./routing/quota-selector.js";
export {
  selectActiveFirstAccount,
  selectRoundRobinAccount,
  type StrategySelection,
} from "./routing/strategy-selector.js";
export {
  AccountCircuitBreaker,
  DEFAULT_CIRCUIT_BREAKER_CONFIG,
  type CircuitAttemptDecision,
  type CircuitBreakerConfig,
  type CircuitFailureReason,
  type CircuitOpenReason,
  type CircuitSnapshot,
  type CircuitState,
  type RecordCircuitFailureOptions,
} from "./routing/circuit-breaker.js";
export {
  buildStreamFailoverCandidateOrder,
  capStreamFailoverMax,
  computeOutboundRequestAttemptBudget,
  MAX_STREAM_FAILOVER_CANDIDATES,
  MAX_STREAM_FAILOVERS,
  MAX_TOTAL_OUTBOUND_REQUEST_ATTEMPTS,
} from "./routing/attempt-budget.js";
export {
  classifyHttpFailure,
  classifyUpstreamFailure,
  classifyTransportFailure,
  isProviderRetryAfterDiagnosticOnly,
  evaluateHttpFailover,
  type HttpFailure,
  type HttpFailureKind,
  type HttpFailoverDecision,
} from "./routing/failure-policy.js";
export {
  DEFAULT_MAX_RETRY_ATTEMPTS,
  MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  DEFAULT_RECOVERY_TIMEOUT_MS,
  MIN_RECOVERY_TIMEOUT_MS,
  MAX_RECOVERY_TIMEOUT_MS,
  DEFAULT_RETRY_INTERVAL_MS,
  MIN_RETRY_INTERVAL_MS,
  MAX_RETRY_INTERVAL_MS,
  DEFAULT_POOL_RETRY_INTERVAL_MS,
  MIN_POOL_RETRY_INTERVAL_MS,
  MAX_POOL_RETRY_INTERVAL_MS,
  MAX_PROVIDER_RETRY_AFTER_MS,
  MAX_LONG_RECOVERY_RETRY_AFTER_MS,
  boundedRetrySetting,
  boundedRecoveryTimeout,
  boundedRetryInterval,
  boundedPoolRetryInterval,
} from "./routing/retry-policy.js";
export {
  evaluateReplaySafety,
  observeReplay,
  resolveContinuityOwner,
  type ContinuityOwnerResult,
  type ContinuityOwnerSource,
  type ReplayObservation,
  type ReplaySafetyDecision,
  type ReplaySafetyState,
} from "./routing/replay-safety.js";
export {
  classifyWebSocketApplicationFailure,
  classifyWebSocketClose,
  classifyWebSocketTransportFailure,
  classifyWebSocketUpgradeFailure,
  evaluateWebSocketFallback,
  type WebSocketFailure,
  type WebSocketFailureKind,
  type WebSocketFallbackDecision,
} from "./routing/websocket-failure-policy.js";
export {
  createPoolExhaustedResult,
  PoolExhaustedError,
  type PoolExhaustedResult,
  type PoolResetHint,
  type PoolSkip,
} from "./routing/pool-exhausted.js";
export {
  AccountAlreadyExistsError,
  DomainError,
  EntityNotFoundError,
  InvalidStateTransitionError,
  RevisionConflictError,
  type DomainErrorCode,
} from "./errors/domain-error.js";
export {
  type AccountModelCapabilityRepository,
  type AccountRepository,
  type AutomaticRoutingPolicyRepository,
  type ManualPinRepository,
  type MetadataStore,
  type MetadataTransaction,
  type QuotaSnapshotRepository,
  type RoutingHistoryRepository,
  type RuntimeSessionRepository,
  type TokenUsageRepository,
  type RoutingUsageRepository,
  type VersionedEntity,
} from "./ports/repositories.js";
export {
  canTransitionAccountAvailability,
  transitionAccountAvailability,
} from "./state/account-availability.js";
export {
  addReplayBarrier,
  canTransitionRequestLifecycle,
  isAutomaticReplayEligible,
  requestLifecycleStates,
  transitionRequestLifecycle,
  type RequestLifecycle,
} from "./state/request-lifecycle.js";
export type { Clock } from "./time/clock.js";
export {
  createAbortableSleep,
  OperationAbortedError,
  type SleepTimer,
} from "./time/abortable-sleep.js";
export { CODEX_SWITCHER_ONE_RUN_HEADER } from "./routing/one-run-pin.js";
export { compareSemVer, isSemVerAtLeast, parsePlainSemVer, type SemVer } from "./version/semver.js";
