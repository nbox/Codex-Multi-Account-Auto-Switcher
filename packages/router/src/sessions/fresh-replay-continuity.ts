import { isAccountScopedReference } from "../body/account-scoped-references.js";
import { createHash } from "node:crypto";

import type { AccountId } from "@codex-switcher/core";

const DEFAULT_TTL_MS = 20 * 60 * 1_000;
const DEFAULT_MAX_ENTRIES = 512;
const MAX_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_ENTRIES = 4_096;
const MAX_SESSION_KEY_LENGTH = 256;
const MAX_RESPONSE_ID_LENGTH = 512;
const MAX_CANONICAL_DEPTH = 64;
const MAX_CANONICAL_NODES = 100_000;

export type FreshReplayInputReason =
  | "eligible"
  | "input-unavailable"
  | "input-not-array"
  | "input-empty"
  | "invalid-json-value"
  | "tool-output-without-call"
  | "account-scoped-file";

export interface FreshReplayInputAnalysis {
  readonly eligible: boolean;
  readonly reason: FreshReplayInputReason;
  readonly inputFingerprints: readonly string[];
  readonly hasPriorResponseEvidence: boolean;
}

export interface FreshReplayPreparation {
  readonly responseId: string;
  readonly accountId: AccountId;
  readonly anchoredBody: Readonly<Record<string, unknown>>;
  readonly freshBody: Readonly<Record<string, unknown>>;
}

export interface FreshReplayContinuityRecord {
  readonly sessionKey: string;
  readonly accountId: AccountId;
  readonly responseId: string;
  readonly completeRequestBody: Readonly<Record<string, unknown>>;
  readonly responseOutput: readonly unknown[];
}

export interface FreshReplayContinuityPort {
  prepare(
    sessionKey: string | undefined,
    body: Readonly<Record<string, unknown>>,
  ): FreshReplayPreparation | null;
  record(input: FreshReplayContinuityRecord): boolean;
  forget(sessionKey: string | undefined): boolean;
}

interface ContinuityEntry {
  readonly responseId: string;
  readonly accountId: AccountId;
  readonly transcriptFingerprints: readonly string[];
  readonly expiresAt: number;
}

interface CanonicalBudget {
  nodes: number;
}

function canonicalJson(value: unknown, depth: number, budget: CanonicalBudget): string {
  budget.nodes += 1;
  if (depth > MAX_CANONICAL_DEPTH || budget.nodes > MAX_CANONICAL_NODES) {
    throw new RangeError("JSON value exceeds continuity fingerprint bounds");
  }
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("JSON number is not finite");
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry, depth + 1, budget)).join(",")}]`;
  }
  if (typeof value !== "object") throw new TypeError("Value is not JSON-compatible");
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key], depth + 1, budget)}`);
  return `{${entries.join(",")}}`;
}

function fingerprint(value: unknown): string | null {
  try {
    return createHash("sha256")
      .update(canonicalJson(value, 0, { nodes: 0 }))
      .digest("hex");
  } catch {
    return null;
  }
}

function validSessionKey(value: string | undefined): value is string {
  return (
    value !== undefined &&
    value.length > 0 &&
    value.length <= MAX_SESSION_KEY_LENGTH &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function validResponseId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_RESPONSE_ID_LENGTH &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function itemRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function stringField(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : null;
}

function toolCallId(record: Readonly<Record<string, unknown>>): string | null {
  const type = stringField(record, "type");
  if (
    type !== "function_call" &&
    type !== "custom_tool_call" &&
    type !== "local_shell_call" &&
    type !== "computer_call"
  ) {
    return null;
  }
  return stringField(record, "call_id") ?? stringField(record, "id");
}

function toolOutputCallId(record: Readonly<Record<string, unknown>>): string | null {
  const type = stringField(record, "type");
  if (
    type !== "function_call_output" &&
    type !== "custom_tool_call_output" &&
    type !== "local_shell_call_output" &&
    type !== "computer_call_output"
  ) {
    return null;
  }
  return stringField(record, "call_id");
}

function isToolOutput(record: Readonly<Record<string, unknown>>): boolean {
  const type = stringField(record, "type");
  return (
    type === "function_call_output" ||
    type === "custom_tool_call_output" ||
    type === "local_shell_call_output" ||
    type === "computer_call_output"
  );
}

export function containsAccountScopedFile(value: unknown, depth = 0): boolean {
  if (depth > MAX_CANONICAL_DEPTH) return true;
  if (Array.isArray(value)) {
    return value.some((entry) => containsAccountScopedFile(entry, depth + 1));
  }
  if (typeof value !== "object" || value === null) return false;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isAccountScopedReference(key, entry)) return true;
    if (containsAccountScopedFile(entry, depth + 1)) return true;
  }
  return false;
}

function priorResponseEvidence(input: readonly unknown[]): boolean {
  return input.some((item) => {
    const record = itemRecord(item);
    if (record === null) return false;
    if (record["role"] === "assistant") return true;
    const type = stringField(record, "type");
    return (type === "message" && record["role"] === "assistant") || toolCallId(record) !== null;
  });
}

export function analyzeFreshReplayInput(
  body: Readonly<Record<string, unknown>>,
): FreshReplayInputAnalysis {
  if (!Object.hasOwn(body, "input")) {
    return {
      eligible: false,
      reason: "input-unavailable",
      inputFingerprints: [],
      hasPriorResponseEvidence: false,
    };
  }
  const input = body["input"];
  if (!Array.isArray(input)) {
    return {
      eligible: false,
      reason: "input-not-array",
      inputFingerprints: [],
      hasPriorResponseEvidence: false,
    };
  }
  if (input.length === 0) {
    return {
      eligible: false,
      reason: "input-empty",
      inputFingerprints: [],
      hasPriorResponseEvidence: false,
    };
  }
  if (containsAccountScopedFile(input)) {
    return {
      eligible: false,
      reason: "account-scoped-file",
      inputFingerprints: [],
      hasPriorResponseEvidence: priorResponseEvidence(input),
    };
  }

  const observedCalls = new Set<string>();
  const inputFingerprints: string[] = [];
  for (const item of input) {
    const record = itemRecord(item);
    if (record !== null) {
      const callId = toolCallId(record);
      if (callId !== null) observedCalls.add(callId);
      if (isToolOutput(record)) {
        const outputCallId = toolOutputCallId(record);
        if (outputCallId === null || !observedCalls.has(outputCallId)) {
          return {
            eligible: false,
            reason: "tool-output-without-call",
            inputFingerprints: [],
            hasPriorResponseEvidence: priorResponseEvidence(input),
          };
        }
      }
    }
    const digest = fingerprint(item);
    if (digest === null) {
      return {
        eligible: false,
        reason: "invalid-json-value",
        inputFingerprints: [],
        hasPriorResponseEvidence: priorResponseEvidence(input),
      };
    }
    inputFingerprints.push(digest);
  }
  return {
    eligible: true,
    reason: "eligible",
    inputFingerprints,
    hasPriorResponseEvidence: priorResponseEvidence(input),
  };
}

function equalPrefix(values: readonly string[], prefix: readonly string[]): boolean {
  return values.length > prefix.length && prefix.every((value, index) => values[index] === value);
}

function boundedInteger(value: number, fallback: number, minimum: number, maximum: number): number {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : fallback;
}

/**
 * Retains hashes and ownership only. Prompt, response, tool and file contents
 * remain in the active request/stream and are never stored by this component.
 */
export class InMemoryFreshReplayContinuityStore implements FreshReplayContinuityPort {
  readonly #entries = new Map<string, ContinuityEntry>();
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #now: () => number;

  public constructor(
    options: {
      readonly ttlMs?: number;
      readonly maxEntries?: number;
      readonly now?: () => number;
    } = {},
  ) {
    this.#ttlMs = boundedInteger(
      options.ttlMs ?? DEFAULT_TTL_MS,
      DEFAULT_TTL_MS,
      1_000,
      MAX_TTL_MS,
    );
    this.#maxEntries = boundedInteger(
      options.maxEntries ?? DEFAULT_MAX_ENTRIES,
      DEFAULT_MAX_ENTRIES,
      1,
      MAX_ENTRIES,
    );
    this.#now = options.now ?? Date.now;
  }

  public prepare(
    sessionKey: string | undefined,
    body: Readonly<Record<string, unknown>>,
  ): FreshReplayPreparation | null {
    if (!validSessionKey(sessionKey) || Object.hasOwn(body, "previous_response_id")) return null;
    const entry = this.#entries.get(sessionKey);
    if (entry === undefined) return null;
    if (entry.expiresAt <= this.#now()) {
      this.#entries.delete(sessionKey);
      return null;
    }
    const analysis = analyzeFreshReplayInput(body);
    if (
      !analysis.eligible ||
      !equalPrefix(analysis.inputFingerprints, entry.transcriptFingerprints)
    ) {
      return null;
    }
    const input = body["input"] as readonly unknown[];
    const deltaInput = input.slice(entry.transcriptFingerprints.length);
    return {
      responseId: entry.responseId,
      accountId: entry.accountId,
      anchoredBody: {
        ...body,
        input: deltaInput,
        previous_response_id: entry.responseId,
      },
      freshBody: body,
    };
  }

  public record(input: FreshReplayContinuityRecord): boolean {
    if (!validSessionKey(input.sessionKey) || !validResponseId(input.responseId)) return false;
    const request = analyzeFreshReplayInput(input.completeRequestBody);
    if (!request.eligible) return false;
    const outputFingerprints: string[] = [];
    for (const item of input.responseOutput) {
      const digest = fingerprint(item);
      if (digest === null) return false;
      outputFingerprints.push(digest);
    }
    if (outputFingerprints.length === 0) return false;
    if (this.#entries.size >= this.#maxEntries && !this.#entries.has(input.sessionKey)) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.delete(input.sessionKey);
    this.#entries.set(input.sessionKey, {
      responseId: input.responseId,
      accountId: input.accountId,
      transcriptFingerprints: [...request.inputFingerprints, ...outputFingerprints],
      expiresAt: this.#now() + this.#ttlMs,
    });
    return true;
  }

  public forget(sessionKey: string | undefined): boolean {
    return validSessionKey(sessionKey) && this.#entries.delete(sessionKey);
  }
}
