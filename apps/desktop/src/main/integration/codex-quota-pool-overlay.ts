import { WebSocket } from "undici";

import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import type {
  AutomaticPoolQuotaProjection,
  AutomaticPoolQuotaProjectionSource,
} from "../accounts/automatic-pool-quota.js";
import type { CodexCdpLaunchSession } from "./codex-cdp-launch-session.js";

const TARGET_QUERY_TIMEOUT_MS = 2_000;
const EVALUATION_TIMEOUT_MS = 2_000;
const INJECTION_INTERVAL_MS = 2_000;
const PROJECTION_REFRESH_INTERVAL_MS = 15_000;
const MAX_TARGET_RESPONSE_BYTES = 1024 * 1024;

interface CdpTarget {
  readonly type?: unknown;
  readonly url?: unknown;
  readonly webSocketDebuggerUrl?: unknown;
}

export interface CodexQuotaPoolOverlayLabels {
  readonly pool: string;
  readonly short: string;
  readonly weekly: string;
  readonly tooltip: string;
}

export type CodexQuotaPoolOverlayDiagnostic =
  | { readonly outcome: "attached"; readonly port: number; readonly targetCount: number }
  | { readonly outcome: "unavailable"; readonly port: number; readonly reason: string }
  | { readonly outcome: "projection-failed"; readonly reason: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

export function isSafeCdpWebSocketUrl(value: string, expectedPort: number): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "ws:" &&
      url.hostname === "127.0.0.1" &&
      Number(url.port) === expectedPort &&
      url.pathname.startsWith("/devtools/") &&
      url.username.length === 0 &&
      url.password.length === 0
    );
  } catch {
    return false;
  }
}

export function isCodexMainTarget(target: CdpTarget): target is CdpTarget & {
  readonly type: string;
  readonly url: string;
  readonly webSocketDebuggerUrl: string;
} {
  if (
    target.type !== "page" ||
    typeof target.url !== "string" ||
    typeof target.webSocketDebuggerUrl !== "string"
  ) {
    return false;
  }
  try {
    const url = new URL(target.url);
    return (
      url.protocol === "app:" &&
      url.hostname === "-" &&
      (url.pathname === "/index.html" || url.pathname === "/") &&
      !url.searchParams.has("initialRoute")
    );
  } catch {
    return false;
  }
}

async function queryTargets(port: number): Promise<readonly CdpTarget[]> {
  const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(TARGET_QUERY_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`CDP target query returned HTTP ${String(response.status)}`);
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_TARGET_RESPONSE_BYTES) {
    throw new Error("CDP target list exceeded the response limit");
  }
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error("CDP target list was not an array");
  return parsed.filter((value): value is CdpTarget => typeof value === "object" && value !== null);
}

export function didAttachCodexQuotaPoolOverlay(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const response = payload as { result?: unknown; error?: unknown };
  if (
    response.error !== undefined ||
    typeof response.result !== "object" ||
    response.result === null
  ) {
    return false;
  }
  const result = response.result as { result?: unknown; exceptionDetails?: unknown };
  if (
    result.exceptionDetails !== undefined ||
    typeof result.result !== "object" ||
    result.result === null
  ) {
    return false;
  }
  const value = (result.result as { value?: unknown }).value;
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { attached?: unknown }).attached === true
  );
}

async function evaluate(
  webSocketUrl: string,
  expression: string,
  canEvaluate?: () => boolean,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = new WebSocket(webSocketUrl);
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        socket.close();
      } catch {
        // A failed diagnostic channel must not affect Codex.
      }
      resolve(result);
    };
    const timeout = setTimeout(() => finish(false), EVALUATION_TIMEOUT_MS);
    socket.addEventListener("open", () => {
      try {
        if (canEvaluate?.() === false) {
          finish(false);
          return;
        }
        socket.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { expression, returnByValue: true, awaitPromise: false },
          }),
        );
      } catch {
        finish(false);
      }
    });
    socket.addEventListener("message", (event) => {
      try {
        const payload: unknown = JSON.parse(String(event.data));
        if (
          typeof payload === "object" &&
          payload !== null &&
          (payload as { id?: unknown }).id === 1
        ) {
          finish(didAttachCodexQuotaPoolOverlay(payload));
        }
      } catch {
        // Ignore unrelated or non-JSON protocol frames.
      }
    });
    socket.addEventListener("error", () => finish(false));
    socket.addEventListener("close", () => finish(false));
  });
}

function scriptData(
  projection: AutomaticPoolQuotaProjection,
  labels: CodexQuotaPoolOverlayLabels,
): string {
  return JSON.stringify({
    pool: labels.pool,
    shortLabel: labels.short,
    weeklyLabel: labels.weekly,
    tooltip: labels.tooltip,
    unavailable: "—",
    accountCount: projection.accountCount,
    shortPercent: projection.short?.remainingPercent ?? null,
    weeklyPercent: projection.weekly?.remainingPercent ?? null,
    shortCoverage: projection.short?.coveredAccountCount ?? 0,
    weeklyCoverage: projection.weekly?.coveredAccountCount ?? 0,
    generatedAt: projection.generatedAt,
  });
}

export function buildCodexQuotaPoolInjectionScript(
  projection: AutomaticPoolQuotaProjection,
  labels: CodexQuotaPoolOverlayLabels,
): string {
  const data = scriptData(projection, labels);
  return `(() => {
    const data = ${data};
    const root = window.__codexSwitcherQuotaPool || (window.__codexSwitcherQuotaPool = {});
    root.heartbeatAt = Date.now();
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const normalized = (value) => String(value || "").replace(/\\s+/g, " ").trim().toLocaleLowerCase();
    const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\\\"":"&quot;","'":"&#39;"}[character]));
    const hosts = Array.from(document.querySelectorAll("[data-codex-switcher-quota-pool]"));
    const detach = () => {
      for (const host of hosts) host.remove();
      return { attached: false };
    };
    // Never search the transcript for quota-like words or percentages. The
    // current Codex UI exposes a distinct, expanded profile-menu trigger and
    // an open menu portal; if either is ambiguous, leave Codex untouched.
    const triggers = Array.from(document.querySelectorAll('button[aria-haspopup="menu"][aria-expanded="true"]'))
      .filter(visible)
      .filter((element) => normalized(element.getAttribute("aria-label")) === "open profile menu");
    if (triggers.length !== 1) return detach();
    const menus = Array.from(document.querySelectorAll('[role="menu"][data-state="open"]')).filter(visible);
    if (menus.length !== 1) return detach();
    const menu = menus[0];
    const quotaHeadingPattern = /^(?:usage remaining|remaining usage|verbleibende.{0,12}(?:nutzung|kontingent)|uso restante|utilisation restante|остаток лимита|осталось лимита|лимит|剩余|残り|남은|शेष)(?:\\s*\\d+(?:[.,]\\d+)?\\s*%)?$/iu;
    const quotaItems = Array.from(menu.querySelectorAll('[role="menuitem"]'))
      .filter((item) => {
        const label = normalized(item.textContent);
        return label.length <= 80 && quotaHeadingPattern.test(label);
      });
    if (quotaItems.length !== 1) return detach();
    const anchor = quotaItems[0].parentElement;
    if (
      !anchor ||
      !["open", "closed"].includes(anchor.getAttribute("data-state")) ||
      anchor.parentElement?.parentElement !== menu
    ) return detach();
    let host = hosts[0];
    if (!host) {
      host = document.createElement("div");
      host.setAttribute("data-codex-switcher-quota-pool", "true");
    }
    for (const extra of hosts.slice(1)) extra.remove();
    if (host.parentElement !== anchor.parentElement || host.previousElementSibling !== anchor) {
      anchor.insertAdjacentElement("afterend", host);
    }
    const format = (value) => Number.isFinite(value) ? Math.round(value) + "%" : data.unavailable;
    const metrics = [];
    if (data.shortPercent !== null) metrics.push("<span>" + escapeHtml(data.shortLabel) + " <strong>" + format(data.shortPercent) + "</strong></span>");
    if (data.weeklyPercent !== null) metrics.push("<span>" + escapeHtml(data.weeklyLabel) + " <strong>" + format(data.weeklyPercent) + "</strong></span>");
    if (metrics.length === 0) metrics.push("<span>" + escapeHtml(data.unavailable) + "</span>");
    host.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:14px;padding:9px 12px;margin:2px 0;border-top:1px solid var(--color-token-border-subtle,rgba(127,127,127,.16));border-bottom:1px solid var(--color-token-border-subtle,rgba(127,127,127,.10));color:var(--color-token-text-secondary,#a3a3a3);font:inherit;font-size:12px;line-height:1.25;white-space:nowrap;";
    host.title = data.tooltip;
    host.setAttribute("aria-label", data.tooltip);
    host.innerHTML = "<span style='display:inline-flex;align-items:center;gap:6px;font-weight:500'><i style='width:6px;height:6px;border-radius:999px;background:#63d6ff;box-shadow:0 0 0 2px rgba(99,214,255,.14)'></i>" + escapeHtml(data.pool) + " · " + Math.max(0, Math.round(data.accountCount)) + "</span><span style='display:inline-flex;align-items:center;gap:10px'>" + metrics.join("<i style='opacity:.35'>·</i>") + "</span>";
    host.style.display = "flex";
    if (!root.watchdog) {
      root.watchdog = window.setInterval(() => {
        if (Date.now() - (root.heartbeatAt || 0) <= 8000) return;
        for (const staleHost of document.querySelectorAll("[data-codex-switcher-quota-pool]")) staleHost.remove();
        window.clearInterval(root.watchdog);
        delete window.__codexSwitcherQuotaPool;
      }, 1000);
    }
    return { attached: true };
  })()`;
}

const CLEANUP_SCRIPT = `(() => {
  for (const host of document.querySelectorAll("[data-codex-switcher-quota-pool]")) host.remove();
  const root = window.__codexSwitcherQuotaPool;
  if (root?.observer) root.observer.disconnect();
  if (root?.watchdog) window.clearInterval(root.watchdog);
  delete window.__codexSwitcherQuotaPool;
})()`;

export class CodexQuotaPoolOverlay implements LifecycleService {
  readonly name = "codex-quota-pool-overlay";
  readonly #source: AutomaticPoolQuotaProjectionSource;
  readonly #launchSession: Pick<CodexCdpLaunchSession, "currentPort">;
  readonly #isAutomaticMode: () => boolean;
  readonly #isEnabled: () => boolean;
  readonly #labels: (projection: AutomaticPoolQuotaProjection) => CodexQuotaPoolOverlayLabels;
  readonly #onDiagnostic: ((diagnostic: CodexQuotaPoolOverlayDiagnostic) => void) | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #projection: AutomaticPoolQuotaProjection | null = null;
  #projectionReadAt = 0;
  #activeTick: Promise<void> | null = null;
  #attachedPort: number | null = null;
  #lastUnavailableDiagnosticAt = 0;

  public constructor(options: {
    readonly source: AutomaticPoolQuotaProjectionSource;
    readonly launchSession: Pick<CodexCdpLaunchSession, "currentPort">;
    readonly isAutomaticMode: () => boolean;
    readonly isEnabled?: () => boolean;
    readonly labels: (projection: AutomaticPoolQuotaProjection) => CodexQuotaPoolOverlayLabels;
    readonly onDiagnostic?: (diagnostic: CodexQuotaPoolOverlayDiagnostic) => void;
  }) {
    this.#source = options.source;
    this.#launchSession = options.launchSession;
    this.#isAutomaticMode = options.isAutomaticMode;
    this.#isEnabled = options.isEnabled ?? (() => true);
    this.#labels = options.labels;
    this.#onDiagnostic = options.onDiagnostic;
  }

  public start(): void {
    if (this.#timer !== undefined) return;
    void this.#scheduleTick();
    this.#timer = setInterval(() => void this.#scheduleTick(), INJECTION_INTERVAL_MS);
  }

  public async stop(): Promise<void> {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#activeTick;
    await this.#cleanup();
  }

  /** Apply a saved preference without restarting ChatGPT or pretending to close its listener. */
  public async refreshPreference(): Promise<void> {
    await this.#activeTick;
    if (!this.#isEnabled()) await this.#cleanup();
    else if (this.#timer !== undefined) await this.#scheduleTick();
  }

  async #cleanup(): Promise<void> {
    const port = this.#launchSession.currentPort();
    if (port !== null) await this.#evaluateAll(port, CLEANUP_SCRIPT).catch(() => undefined);
    this.#projection = null;
    this.#attachedPort = null;
  }

  async #scheduleTick(): Promise<void> {
    if (this.#activeTick !== null) return this.#activeTick;
    const operation = this.#tick().finally(() => {
      if (this.#activeTick === operation) this.#activeTick = null;
    });
    this.#activeTick = operation;
    return operation;
  }

  async #tick(): Promise<void> {
    if (!this.#isAutomaticMode() || !this.#isEnabled()) return;
    const port = this.#launchSession.currentPort();
    if (port === null) return;
    const canInject = () =>
      this.#isAutomaticMode() && this.#isEnabled() && this.#launchSession.currentPort() === port;
    const now = Date.now();
    if (
      this.#projection === null ||
      now - this.#projectionReadAt >= PROJECTION_REFRESH_INTERVAL_MS
    ) {
      try {
        const projection = await this.#source.read();
        if (!canInject()) return;
        this.#projection = projection;
        this.#projectionReadAt = now;
      } catch (error) {
        this.#diagnostic({ outcome: "projection-failed", reason: message(error) });
      }
    }
    if (this.#projection === null || !canInject()) return;
    try {
      const attached = await this.#evaluateAll(
        port,
        buildCodexQuotaPoolInjectionScript(this.#projection, this.#labels(this.#projection)),
        canInject,
      );
      if (attached > 0 && this.#attachedPort !== port) {
        this.#attachedPort = port;
        this.#diagnostic({ outcome: "attached", port, targetCount: attached });
      }
    } catch (error) {
      if (now - this.#lastUnavailableDiagnosticAt >= 60_000) {
        this.#lastUnavailableDiagnosticAt = now;
        this.#diagnostic({ outcome: "unavailable", port, reason: message(error) });
      }
    }
  }

  async #evaluateAll(port: number, script: string, canEvaluate?: () => boolean): Promise<number> {
    if (canEvaluate?.() === false) return 0;
    const targets = (await queryTargets(port))
      .filter(isCodexMainTarget)
      .filter((target) => isSafeCdpWebSocketUrl(target.webSocketDebuggerUrl, port));
    if (canEvaluate?.() === false) return 0;
    const results = await Promise.all(
      targets.map((target) => evaluate(target.webSocketDebuggerUrl, script, canEvaluate)),
    );
    return results.filter(Boolean).length;
  }

  #diagnostic(diagnostic: CodexQuotaPoolOverlayDiagnostic): void {
    try {
      this.#onDiagnostic?.(diagnostic);
    } catch {
      // Diagnostics never alter routing or the Codex process.
    }
  }
}
