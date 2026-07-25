import type { AccountRepository, AccountId, QuotaSnapshotRepository } from "@codex-switcher/core";
import {
  createLocalizationInstance,
  type LocalizationTranslator,
} from "@codex-switcher/localization";
import { Notification } from "electron";

import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

const DEFAULT_LEAD_TIME_MS = 30 * 60 * 1_000;
const DEFAULT_POLL_INTERVAL_MS = 60 * 1_000;

export interface ResetNotificationCandidate {
  readonly accountId: AccountId;
  readonly label: string;
  readonly windowKind: "short" | "weekly" | "monthly" | "other";
  readonly resetsAt: string;
}

export interface ResetNotificationSource {
  listResetCandidates(now: Date): Promise<readonly ResetNotificationCandidate[]>;
}

export interface ResetNotificationSink {
  show(input: { readonly title: string; readonly body: string }): void;
}

export interface ResetNotificationServiceOptions {
  readonly source: ResetNotificationSource;
  readonly sink: ResetNotificationSink;
  readonly now?: () => Date;
  readonly leadTimeMs?: number;
  readonly pollIntervalMs?: number;
  readonly quietMode?: boolean;
  readonly translate?: LocalizationTranslator;
}

const fallbackLocalization = createLocalizationInstance("en");
const fallbackTranslator: LocalizationTranslator = (key, options) =>
  options === undefined ? fallbackLocalization.t(key) : fallbackLocalization.t(key, options);

function boundedDuration(value: number | undefined, fallback: number, label: string): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < 1_000 || selected > 24 * 60 * 60 * 1_000) {
    throw new RangeError(`${label} must be between one second and one day`);
  }
  return selected;
}

function minutesUntil(resetsAt: string, now: Date): number {
  return Math.max(1, Math.ceil((Date.parse(resetsAt) - now.getTime()) / 60_000));
}

export class ResetNotificationService implements LifecycleService {
  readonly name = "reset-notifications";
  readonly #source: ResetNotificationSource;
  readonly #sink: ResetNotificationSink;
  readonly #now: () => Date;
  readonly #leadTimeMs: number;
  readonly #pollIntervalMs: number;
  readonly #notified = new Set<string>();
  readonly #translate: LocalizationTranslator;
  #quietMode: boolean;
  #timer: ReturnType<typeof setInterval> | undefined;

  public constructor(options: ResetNotificationServiceOptions) {
    this.#source = options.source;
    this.#sink = options.sink;
    this.#now = options.now ?? (() => new Date());
    this.#leadTimeMs = boundedDuration(options.leadTimeMs, DEFAULT_LEAD_TIME_MS, "Lead time");
    this.#pollIntervalMs = boundedDuration(
      options.pollIntervalMs,
      DEFAULT_POLL_INTERVAL_MS,
      "Poll interval",
    );
    this.#quietMode = options.quietMode ?? false;
    this.#translate = options.translate ?? fallbackTranslator;
  }

  public get quietMode(): boolean {
    return this.#quietMode;
  }

  public setQuietMode(enabled: boolean): void {
    this.#quietMode = enabled;
  }

  public start(): void {
    if (this.#timer !== undefined) throw new Error("Reset notifications are already running");
    void this.checkNow();
    this.#timer = setInterval(() => void this.checkNow(), this.#pollIntervalMs);
  }

  public stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  public async checkNow(): Promise<void> {
    const now = this.#now();
    let candidates: readonly ResetNotificationCandidate[];
    try {
      candidates = await this.#source.listResetCandidates(now);
    } catch {
      return;
    }
    const horizon = now.getTime() + this.#leadTimeMs;
    const activeKeys = new Set<string>();
    for (const candidate of candidates) {
      const resetTime = Date.parse(candidate.resetsAt);
      if (!Number.isFinite(resetTime) || resetTime <= now.getTime() || resetTime > horizon)
        continue;
      const key = `${candidate.accountId}:${candidate.windowKind}:${candidate.resetsAt}`;
      activeKeys.add(key);
      if (this.#quietMode) continue;
      if (this.#notified.has(key)) continue;
      this.#notified.add(key);
      this.#sink.show({
        title: this.#translate("main:notifications.quotaResetTitle"),
        body: this.#translate("main:notifications.quotaResetBody", {
          account: candidate.label,
          window: this.#translate(`main:notifications.window.${candidate.windowKind}`),
          count: minutesUntil(candidate.resetsAt, now),
        }),
      });
    }
    for (const key of this.#notified) {
      if (!activeKeys.has(key)) this.#notified.delete(key);
    }
  }
}

export class MetadataResetNotificationSource implements ResetNotificationSource {
  public constructor(
    private readonly accounts: Pick<AccountRepository, "list">,
    private readonly snapshots: Pick<QuotaSnapshotRepository, "latestForAccount">,
  ) {}

  public async listResetCandidates(now: Date): Promise<readonly ResetNotificationCandidate[]> {
    const candidates: ResetNotificationCandidate[] = [];
    for (const { entity } of await this.accounts.list()) {
      if (!entity.enabled) continue;
      const snapshot = await this.snapshots.latestForAccount(entity.id);
      for (const window of snapshot?.windows ?? []) {
        if (window.resetsAt === undefined) continue;
        if (!Number.isFinite(Date.parse(window.resetsAt))) continue;
        if (Date.parse(window.resetsAt) <= now.getTime()) continue;
        candidates.push({
          accountId: entity.id,
          label: entity.displayName ?? entity.email,
          windowKind: window.kind,
          resetsAt: window.resetsAt,
        });
      }
    }
    return candidates;
  }
}

export class ElectronResetNotificationSink implements ResetNotificationSink {
  public show(input: { readonly title: string; readonly body: string }): void {
    if (!Notification.isSupported()) return;
    new Notification({ title: input.title, body: input.body, silent: true }).show();
  }
}
