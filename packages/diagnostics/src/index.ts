import { redactText } from "./redaction.js";

export const REDACTED = "[REDACTED]";
const TRUNCATED = "[TRUNCATED]";
const MAX_DEPTH = 6;
const MAX_COLLECTION_ITEMS = 50;

export type RedactedValue =
  | null
  | boolean
  | number
  | string
  | readonly RedactedValue[]
  | { readonly [key: string]: RedactedValue };

const sensitiveKeys = new Set([
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authorization",
  "apikey",
  "password",
  "clientsecret",
  "masterkey",
  "protectedmasterkey",
  "cookie",
  "setcookie",
  "credential",
  "credentials",
  "oauthcode",
  "oauthstate",
  "callbackcode",
  "pkceverifier",
  "codexswitcherclienttoken",
  "xcodexswitcherclienttoken",
]);

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    sensitiveKeys.has(normalized) ||
    normalized.endsWith("bearertoken") ||
    normalized.endsWith("routertoken")
  );
}

function sanitizeError(error: Error, seen: WeakSet<object>, depth: number): RedactedValue {
  const result: Record<string, RedactedValue> = {
    name: redactText(error.name),
    message: redactText(error.message),
  };
  if (typeof error.stack === "string") result["stack"] = redactText(error.stack);
  if (error.cause !== undefined) result["cause"] = sanitizeValue(error.cause, seen, depth + 1);
  if (error instanceof AggregateError) {
    result["errors"] = error.errors
      .slice(0, MAX_COLLECTION_ITEMS)
      .map((entry) => sanitizeValue(entry, seen, depth + 1));
  }
  const reserved = new Set(["name", "message", "stack", "cause", "errors"]);
  const properties = Object.getOwnPropertyNames(error)
    .filter((key) => !reserved.has(key))
    .slice(0, MAX_COLLECTION_ITEMS);
  for (const key of properties) {
    if (isSensitiveKey(key)) result[key] = REDACTED;
    else {
      try {
        result[key] = sanitizeValue(
          (error as unknown as Record<string, unknown>)[key],
          seen,
          depth + 1,
        );
      } catch {
        result[key] = "[UNREADABLE]";
      }
    }
  }
  return result;
}

function sanitizeValue(value: unknown, seen: WeakSet<object>, depth: number): RedactedValue {
  if (depth > MAX_DEPTH) return TRUNCATED;
  if (value === null) return null;
  if (typeof value === "string") return redactText(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "undefined") return "[UNDEFINED]";
  if (typeof value === "symbol" || typeof value === "function") return "[UNSUPPORTED]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (value instanceof Error) return sanitizeError(value, seen, depth);
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_COLLECTION_ITEMS)
      .map((item) => sanitizeValue(item, seen, depth + 1));
    return value.length > MAX_COLLECTION_ITEMS ? [...items, TRUNCATED] : items;
  }
  const objectValue = value as Record<string, unknown>;
  const result: Record<string, RedactedValue> = {};
  const keys = Object.keys(objectValue).slice(0, MAX_COLLECTION_ITEMS);
  for (const key of keys) {
    if (isSensitiveKey(key)) result[key] = REDACTED;
    else {
      try {
        result[key] = sanitizeValue(objectValue[key], seen, depth + 1);
      } catch {
        result[key] = "[UNREADABLE]";
      }
    }
  }
  if (Object.keys(objectValue).length > MAX_COLLECTION_ITEMS) result[TRUNCATED] = true;
  return result;
}

export function sanitizeLogValue(value: unknown): RedactedValue {
  return sanitizeValue(value, new WeakSet(), 0);
}

export function safeErrorMessage(error: unknown, fallback: string): string {
  return redactText(error instanceof Error ? error.message : fallback);
}

export interface DiagnosticSnapshotInput {
  readonly generatedAt: string;
  readonly applicationVersion: string;
  readonly homeDirectory?: string;
  readonly system: {
    readonly platform: string;
    readonly architecture: string;
    readonly release?: string;
  };
  readonly router: { readonly state: string; readonly port?: number };
  readonly storage: {
    readonly databaseState: string;
    readonly vaultState: string;
    readonly databaseSchemaVersion?: number;
    readonly vaultSchemaVersion?: number;
  };
  readonly operations?: {
    readonly lastTokenRefreshCode?: string;
    readonly lastQuotaProbeCode?: string;
    readonly lastIntegrationVerificationCode?: string;
    readonly lastIntegrationMutationCode?: string;
    readonly integrationMode?: string;
  };
  readonly compatibility?: {
    readonly profileVersion?: string;
    readonly mode?: "standard" | "compatibility";
    readonly features?: {
      readonly quotaProbes: boolean;
      readonly webSocketResponses: boolean;
    };
    readonly clients?: readonly {
      readonly kind: string;
      readonly version: string;
      readonly status: string;
    }[];
  };
  readonly configuration?: {
    readonly state: string;
    readonly topLevelKeys?: readonly string[];
    readonly providerIds?: readonly string[];
  };
  readonly recentErrors?: readonly {
    readonly occurredAt: string;
    readonly code: string;
    readonly message: string;
    readonly details?: unknown;
  }[];
  readonly requests?: {
    readonly completedCount: number;
    readonly failedCount: number;
    readonly incompleteCount: number;
    readonly aggregates: readonly DiagnosticRequestAggregate[];
  };
  readonly routingTrace?: readonly { readonly occurredAt: string; readonly details: unknown }[];
}

export interface DiagnosticRequestAggregate {
  readonly outcome: string;
  readonly count: number;
  readonly transport?: string;
  readonly requestKind?: string;
  readonly attempts?: number;
  readonly fallbackCount?: number;
  readonly replayCount?: number;
  readonly failurePhase?: string;
  readonly failureCode?: string;
  readonly upstream?: readonly {
    readonly status?: number;
    readonly errorCode?: string;
    readonly count: number;
  }[];
  readonly protocolEvents?: readonly {
    readonly type: string;
    readonly count: number;
    readonly firstSequence?: number;
    readonly lastSequence?: number;
  }[];
}

export interface DiagnosticBundle {
  readonly formatVersion: 1;
  readonly generatedAt: string;
  readonly application: { readonly version: string };
  readonly system: {
    readonly platform: string;
    readonly architecture: string;
    readonly release?: string;
  };
  readonly router: { readonly state: string; readonly port?: number };
  readonly storage: {
    readonly databaseState: string;
    readonly vaultState: string;
    readonly databaseSchemaVersion?: number;
    readonly vaultSchemaVersion?: number;
  };
  readonly operations: {
    readonly lastTokenRefreshCode?: string;
    readonly lastQuotaProbeCode?: string;
    readonly lastIntegrationVerificationCode?: string;
    readonly lastIntegrationMutationCode?: string;
    readonly integrationMode?: string;
  };
  readonly compatibility: {
    readonly profileVersion?: string;
    readonly mode?: "standard" | "compatibility";
    readonly features?: {
      readonly quotaProbes: boolean;
      readonly webSocketResponses: boolean;
    };
    readonly clients: readonly {
      readonly kind: string;
      readonly version: string;
      readonly status: string;
    }[];
  };
  readonly configuration: {
    readonly state: string;
    readonly topLevelKeys: readonly string[];
    readonly providerIds: readonly string[];
  };
  readonly recentErrors: readonly {
    readonly occurredAt: string;
    readonly code: string;
    readonly message: string;
    readonly details?: RedactedValue;
  }[];
  readonly requests: {
    readonly completedCount: number;
    readonly failedCount: number;
    readonly incompleteCount: number;
    readonly aggregates: readonly DiagnosticRequestAggregate[];
  };
  readonly routingTrace?: readonly {
    readonly occurredAt: string;
    readonly details: RedactedValue;
  }[];
}

export interface DiagnosticPreview {
  readonly bundle: DiagnosticBundle;
  readonly json: string;
  readonly byteLength: number;
}

function maskHome(value: string, homeDirectory: string | undefined): string {
  if (homeDirectory === undefined || homeDirectory.trim().length < 3) return value;
  return value
    .replaceAll(homeDirectory, "<home>")
    .replaceAll(homeDirectory.replaceAll("\\", "/"), "<home>")
    .replaceAll(homeDirectory.replaceAll("/", "\\"), "<home>");
}

function text(value: string, homeDirectory: string | undefined): string {
  const sanitized = redactText(maskHome(value, homeDirectory));
  return sanitized.length <= 512 ? sanitized : `${sanitized.slice(0, 512)}…[TRUNCATED]`;
}

function optionalText(
  value: string | undefined,
  homeDirectory: string | undefined,
): string | undefined {
  return value === undefined ? undefined : text(value, homeDirectory);
}

function optionalInteger(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function optionalPort(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 65_535
    ? value
    : undefined;
}

function maskDiagnosticValue(
  value: RedactedValue,
  homeDirectory: string | undefined,
  depth = 0,
): RedactedValue {
  if (depth > MAX_DEPTH) return TRUNCATED;
  if (typeof value === "string") return text(value, homeDirectory);
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) {
    const entries = value as readonly RedactedValue[];
    return entries
      .slice(0, MAX_COLLECTION_ITEMS)
      .map((entry) => maskDiagnosticValue(entry, homeDirectory, depth + 1));
  }
  const result: Record<string, RedactedValue> = {};
  for (const [key, entry] of Object.entries(value).slice(0, MAX_COLLECTION_ITEMS)) {
    result[text(key, homeDirectory)] = maskDiagnosticValue(entry, homeDirectory, depth + 1);
  }
  return result;
}

function diagnosticDetails(value: unknown, homeDirectory: string | undefined): RedactedValue {
  return maskDiagnosticValue(sanitizeLogValue(value), homeDirectory);
}

export function createDiagnosticBundle(input: DiagnosticSnapshotInput): DiagnosticBundle {
  const home = input.homeDirectory;
  const release = optionalText(input.system.release, home);
  const databaseSchemaVersion = optionalInteger(input.storage.databaseSchemaVersion);
  const vaultSchemaVersion = optionalInteger(input.storage.vaultSchemaVersion);
  const port = optionalPort(input.router.port);
  const profileVersion = optionalText(input.compatibility?.profileVersion, home);
  const compatibilityMode =
    input.compatibility?.mode === "standard" || input.compatibility?.mode === "compatibility"
      ? input.compatibility.mode
      : undefined;
  const compatibilityFeatures = input.compatibility?.features;
  const features =
    typeof compatibilityFeatures?.quotaProbes === "boolean" &&
    typeof compatibilityFeatures.webSocketResponses === "boolean"
      ? {
          quotaProbes: compatibilityFeatures.quotaProbes,
          webSocketResponses: compatibilityFeatures.webSocketResponses,
        }
      : undefined;
  return {
    formatVersion: 1,
    generatedAt: text(input.generatedAt, home),
    application: { version: text(input.applicationVersion, home) },
    system: {
      platform: text(input.system.platform, home),
      architecture: text(input.system.architecture, home),
      ...(release === undefined ? {} : { release }),
    },
    router: { state: text(input.router.state, home), ...(port === undefined ? {} : { port }) },
    storage: {
      databaseState: text(input.storage.databaseState, home),
      vaultState: text(input.storage.vaultState, home),
      ...(databaseSchemaVersion === undefined ? {} : { databaseSchemaVersion }),
      ...(vaultSchemaVersion === undefined ? {} : { vaultSchemaVersion }),
    },
    operations: {
      ...(input.operations?.lastTokenRefreshCode === undefined
        ? {}
        : { lastTokenRefreshCode: text(input.operations.lastTokenRefreshCode, home) }),
      ...(input.operations?.lastQuotaProbeCode === undefined
        ? {}
        : { lastQuotaProbeCode: text(input.operations.lastQuotaProbeCode, home) }),
      ...(input.operations?.lastIntegrationVerificationCode === undefined
        ? {}
        : {
            lastIntegrationVerificationCode: text(
              input.operations.lastIntegrationVerificationCode,
              home,
            ),
          }),
      ...(input.operations?.lastIntegrationMutationCode === undefined
        ? {}
        : {
            lastIntegrationMutationCode: text(input.operations.lastIntegrationMutationCode, home),
          }),
      ...(input.operations?.integrationMode === undefined
        ? {}
        : { integrationMode: text(input.operations.integrationMode, home) }),
    },
    compatibility: {
      ...(profileVersion === undefined ? {} : { profileVersion }),
      ...(compatibilityMode === undefined ? {} : { mode: compatibilityMode }),
      ...(features === undefined ? {} : { features }),
      clients: (input.compatibility?.clients ?? []).slice(0, 10).map((client) => ({
        kind: text(client.kind, home),
        version: text(client.version, home),
        status: text(client.status, home),
      })),
    },
    configuration: {
      state: text(input.configuration?.state ?? "not-inspected", home),
      topLevelKeys: (input.configuration?.topLevelKeys ?? [])
        .slice(0, 20)
        .map((key) => text(key, home)),
      providerIds: (input.configuration?.providerIds ?? [])
        .slice(0, 20)
        .map((providerId) => text(providerId, home)),
    },
    recentErrors: (input.recentErrors ?? []).slice(0, 20).map((error) => ({
      occurredAt: text(error.occurredAt, home),
      code: text(error.code, home),
      message: text(error.message, home),
      ...(error.details === undefined ? {} : { details: diagnosticDetails(error.details, home) }),
    })),
    ...(input.routingTrace === undefined
      ? {}
      : {
          routingTrace: input.routingTrace.slice(-120).map(({ occurredAt, details }) => ({
            occurredAt: text(occurredAt, home),
            details: diagnosticDetails(details, home),
          })),
        }),
    requests: {
      completedCount: optionalInteger(input.requests?.completedCount) ?? 0,
      failedCount: optionalInteger(input.requests?.failedCount) ?? 0,
      incompleteCount: optionalInteger(input.requests?.incompleteCount) ?? 0,
      aggregates: (input.requests?.aggregates ?? []).slice(0, 12).map((aggregate) => ({
        outcome: text(aggregate.outcome, home),
        count: optionalInteger(aggregate.count) ?? 0,
        ...(aggregate.transport === undefined
          ? {}
          : { transport: text(aggregate.transport, home) }),
        ...(aggregate.requestKind === undefined
          ? {}
          : { requestKind: text(aggregate.requestKind, home) }),
        ...(optionalInteger(aggregate.attempts) === undefined
          ? {}
          : { attempts: optionalInteger(aggregate.attempts)! }),
        ...(optionalInteger(aggregate.fallbackCount) === undefined
          ? {}
          : { fallbackCount: optionalInteger(aggregate.fallbackCount)! }),
        ...(optionalInteger(aggregate.replayCount) === undefined
          ? {}
          : { replayCount: optionalInteger(aggregate.replayCount)! }),
        ...(aggregate.failurePhase === undefined
          ? {}
          : { failurePhase: text(aggregate.failurePhase, home) }),
        ...(aggregate.failureCode === undefined
          ? {}
          : { failureCode: text(aggregate.failureCode, home) }),
        upstream: (aggregate.upstream ?? []).slice(0, 8).map((entry) => ({
          ...(optionalInteger(entry.status) === undefined
            ? {}
            : { status: optionalInteger(entry.status)! }),
          ...(entry.errorCode === undefined ? {} : { errorCode: text(entry.errorCode, home) }),
          count: optionalInteger(entry.count) ?? 0,
        })),
        protocolEvents: (aggregate.protocolEvents ?? []).slice(0, 12).map((event) => ({
          type: text(event.type, home),
          count: optionalInteger(event.count) ?? 0,
          ...(optionalInteger(event.firstSequence) === undefined
            ? {}
            : { firstSequence: optionalInteger(event.firstSequence)! }),
          ...(optionalInteger(event.lastSequence) === undefined
            ? {}
            : { lastSequence: optionalInteger(event.lastSequence)! }),
        })),
      })),
    },
  };
}

export function createDiagnosticPreview(input: DiagnosticSnapshotInput): DiagnosticPreview {
  const bundle = createDiagnosticBundle(input);
  const json = `${JSON.stringify(bundle, null, 2)}\n`;
  return { bundle, json, byteLength: new TextEncoder().encode(json).byteLength };
}

export { redactText } from "./redaction.js";
