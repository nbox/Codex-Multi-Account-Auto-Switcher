import type { RoutingEvent, RoutingHistoryRepository } from "@codex-switcher/core";
import {
  createLocalizationInstance,
  type LocalizationTranslator,
} from "@codex-switcher/localization";
import { Notification } from "electron";

import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

const MAX_EVENTS = 10_000;

export interface AccountSwitchNotificationCandidate {
  readonly requestId: string;
  readonly occurredAt: string;
}

export interface AccountSwitchNotificationSource {
  listAccountSwitches(): Promise<readonly AccountSwitchNotificationCandidate[]>;
}

export interface AccountSwitchNotificationSink {
  show(input: { readonly title: string; readonly body: string }): void;
}

export interface AccountSwitchNotificationServiceOptions {
  readonly source: AccountSwitchNotificationSource;
  readonly sink: AccountSwitchNotificationSink;
  readonly pollIntervalMs?: number;
  readonly quietMode?: boolean;
  readonly translate?: LocalizationTranslator;
}

const fallbackLocalization = createLocalizationInstance("en");
const fallbackTranslator: LocalizationTranslator = (key, options) =>
  options === undefined ? fallbackLocalization.t(key) : fallbackLocalization.t(key, options);

function pollInterval(value: number | undefined): number {
  const selected = value ?? 60_000;
  if (!Number.isSafeInteger(selected) || selected < 1_000 || selected > 24 * 60 * 60 * 1_000) {
    throw new RangeError("Account-switch notification poll interval is invalid");
  }
  return selected;
}

export class AccountSwitchNotificationService implements LifecycleService {
  readonly name = "account-switch-notifications";
  readonly #source: AccountSwitchNotificationSource;
  readonly #sink: AccountSwitchNotificationSink;
  readonly #pollIntervalMs: number;
  readonly #notified = new Set<string>();
  readonly #translate: LocalizationTranslator;
  #quietMode: boolean;
  #timer: ReturnType<typeof setInterval> | undefined;

  public constructor(options: AccountSwitchNotificationServiceOptions) {
    this.#source = options.source;
    this.#sink = options.sink;
    this.#pollIntervalMs = pollInterval(options.pollIntervalMs);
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
    if (this.#timer !== undefined) {
      throw new Error("Account-switch notifications are already running");
    }
    void this.checkNow();
    this.#timer = setInterval(() => void this.checkNow(), this.#pollIntervalMs);
  }

  public stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  public async checkNow(): Promise<void> {
    let candidates: readonly AccountSwitchNotificationCandidate[];
    try {
      candidates = await this.#source.listAccountSwitches();
    } catch {
      return;
    }
    const active = new Set(candidates.map(({ requestId }) => requestId));
    for (const candidate of candidates) {
      if (this.#notified.has(candidate.requestId)) continue;
      this.#notified.add(candidate.requestId);
      if (!this.#quietMode) {
        this.#sink.show({
          title: this.#translate("main:notifications.accountSwitchedTitle"),
          body: this.#translate("main:notifications.accountSwitchedBody"),
        });
      }
    }
    for (const requestId of this.#notified) {
      if (!active.has(requestId)) this.#notified.delete(requestId);
    }
  }
}

function isTerminal(kind: RoutingEvent["kind"]): boolean {
  return (
    kind === "request-completed" ||
    kind === "request-failed" ||
    kind === "request-cancelled" ||
    kind === "request-interrupted"
  );
}

export class RoutingHistoryAccountSwitchSource implements AccountSwitchNotificationSource {
  public constructor(private readonly history: RoutingHistoryRepository) {}

  public async listAccountSwitches(): Promise<readonly AccountSwitchNotificationCandidate[]> {
    const events = await this.history.listRecentEvents(MAX_EVENTS);
    const requests = new Map<
      string,
      { accounts: Set<string>; finalAccount: string | null; terminal: boolean; occurredAt: string }
    >();
    for (const event of events) {
      const request = requests.get(event.requestId) ?? {
        accounts: new Set<string>(),
        finalAccount: null,
        terminal: false,
        occurredAt: event.occurredAt,
      };
      if (event.accountId !== undefined) {
        request.accounts.add(event.accountId);
        request.finalAccount = event.accountId;
      }
      request.terminal ||= isTerminal(event.kind);
      request.occurredAt = event.occurredAt;
      requests.set(event.requestId, request);
    }
    const result: AccountSwitchNotificationCandidate[] = [];
    let previousAccount: string | null = null;
    for (const [requestId, request] of requests) {
      if (!request.terminal || request.finalAccount === null) continue;
      if (
        request.accounts.size > 1 ||
        (previousAccount !== null && previousAccount !== request.finalAccount)
      ) {
        result.push({ requestId, occurredAt: request.occurredAt });
      }
      previousAccount = request.finalAccount;
    }
    return result;
  }
}

export class ElectronAccountSwitchNotificationSink implements AccountSwitchNotificationSink {
  public show(input: { readonly title: string; readonly body: string }): void {
    if (!Notification.isSupported()) return;
    new Notification({ title: input.title, body: input.body, silent: true }).show();
  }
}
