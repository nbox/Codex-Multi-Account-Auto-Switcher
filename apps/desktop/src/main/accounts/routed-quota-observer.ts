import { parseQuotaHeaders } from "@codex-switcher/codex-integration";
import type { HeaderReader, QuotaSnapshotRepository } from "@codex-switcher/core";
import type { AccountResponseMetadata } from "@codex-switcher/router";

const UNCHANGED_REFRESH_INTERVAL_MS = 4 * 60_000;
const MAX_HEADER_VALUE_BYTES = 8_192;

interface ObservationState {
  readonly fingerprint: string;
  readonly savedAtMs: number;
}

function normalizedHeaders(
  headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(headers)
      .map(([name, value]) => [name.trim().toLowerCase(), value.trim()] as const)
      .filter(
        ([name, value]) =>
          name.startsWith("x-codex-") &&
          name !== "x-codex-turn-state" &&
          value.length > 0 &&
          Buffer.byteLength(value, "utf8") <= MAX_HEADER_VALUE_BYTES,
      ),
  );
}

function headerReader(headers: Readonly<Record<string, string>>): HeaderReader {
  return {
    get: (name) => headers[name.trim().toLowerCase()] ?? null,
    keys: () => Object.keys(headers),
  };
}

function fingerprint(headers: Readonly<Record<string, string>>): string {
  return Object.entries(headers)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name.length}:${name}:${value.length}:${value}`)
    .join("|");
}

/**
 * Persists quota headers already accepted by the router boundary. Repeated
 * values refresh staleness periodically without creating one database row per
 * request.
 */
export class RoutedQuotaObserver {
  readonly #state = new Map<string, ObservationState>();

  public constructor(private readonly snapshots: QuotaSnapshotRepository) {}

  public async observe(input: AccountResponseMetadata): Promise<boolean> {
    if (input.status < 200 || input.status >= 300) return false;
    const observedAt = new Date(input.observedAt);
    const observedAtMs = observedAt.getTime();
    if (!Number.isFinite(observedAtMs)) return false;

    const headers = normalizedHeaders(input.headers);
    const parsed = parseQuotaHeaders({
      accountId: input.accountId,
      headers: headerReader(headers),
      status: input.status,
      observedAt,
      modelFamily: input.model,
    });
    if (parsed === null || parsed.snapshot.windows.length === 0) return false;

    const stateKey = `${input.accountId}\u0000${input.model}`;
    const nextFingerprint = fingerprint(headers);
    const previous = this.#state.get(stateKey);
    if (
      previous?.fingerprint === nextFingerprint &&
      observedAtMs - previous.savedAtMs < UNCHANGED_REFRESH_INTERVAL_MS
    ) {
      return false;
    }

    const latest = await this.snapshots.latestForAccount(input.accountId);
    const latestCapturedAt =
      latest === null ? Number.NEGATIVE_INFINITY : Date.parse(latest.capturedAt);
    if (Number.isFinite(latestCapturedAt) && latestCapturedAt > observedAtMs) return false;

    this.#state.set(stateKey, { fingerprint: nextFingerprint, savedAtMs: observedAtMs });
    try {
      await this.snapshots.save({
        ...parsed.snapshot,
        ...(latest?.resetCredits === undefined ? {} : { resetCredits: latest.resetCredits }),
      });
      return true;
    } catch (error) {
      if (this.#state.get(stateKey)?.savedAtMs === observedAtMs) this.#state.delete(stateKey);
      throw error;
    }
  }
}
