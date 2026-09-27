// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { Script } from "node:vm";

import {
  buildCodexQuotaPoolInjectionScript,
  didAttachCodexQuotaPoolOverlay,
  isCodexMainTarget,
  isSafeCdpWebSocketUrl,
} from "./codex-quota-pool-overlay.js";

const projection = {
  poolMode: "paid" as const,
  pinned: false,
  model: "gpt-6-astra",
  accountCount: 3,
  routableAccountCount: 2,
  freshAccountCount: 3,
  staleAccountCount: 0,
  short: {
    remainingPercent: 196,
    coveredAccountCount: 3,
    nextPartialResetAt: "2026-09-09T14:00:00.000Z",
  },
  weekly: {
    remainingPercent: 243,
    coveredAccountCount: 3,
    nextPartialResetAt: "2026-09-15T00:00:00.000Z",
  },
  generatedAt: "2026-09-09T12:00:00.000Z",
};

const labels = { pool: "Pool", short: "5h", weekly: "1W", tooltip: "Pool quota" };

function profileMenuFixture(expanded = false): string {
  return `
    <button aria-label="Open profile menu" aria-haspopup="menu" aria-expanded="true">Profile</button>
    <main><div data-fixture="transcript">Итого: 75%, осталось 25%.</div></main>
    <div role="menu" data-state="open">
      <div data-fixture="menu-stack">
        <div data-fixture="quota" data-state="${expanded ? "open" : "closed"}">
          <div role="menuitem"><div><span>Usage remaining</span></div></div>
          ${expanded ? "<div>5h <span>10%</span></div><div>Weekly <span>43%</span></div>" : ""}
        </div>
        <div role="menuitem">Settings</div>
        <div role="menuitem">Log out</div>
      </div>
    </div>`;
}

function mockVisibleGeometry(): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const height = this.dataset["fixture"] === "quota" ? 140 : 36;
    return {
      bottom: height,
      height,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  });
}

afterEach(() => {
  const state = (window as unknown as { __codexSwitcherQuotaPool?: { watchdog?: number } })
    .__codexSwitcherQuotaPool;
  if (state?.watchdog !== undefined) window.clearInterval(state.watchdog);
  delete (window as unknown as { __codexSwitcherQuotaPool?: unknown }).__codexSwitcherQuotaPool;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Codex quota-pool overlay", () => {
  it("accepts only the expected loopback DevTools websocket", () => {
    expect(isSafeCdpWebSocketUrl("ws://127.0.0.1:9333/devtools/page/abc", 9333)).toBe(true);
    expect(isSafeCdpWebSocketUrl("ws://localhost:9333/devtools/page/abc", 9333)).toBe(false);
    expect(isSafeCdpWebSocketUrl("ws://127.0.0.1:9334/devtools/page/abc", 9333)).toBe(false);
    expect(isSafeCdpWebSocketUrl("wss://127.0.0.1:9333/devtools/page/abc", 9333)).toBe(false);
    expect(isSafeCdpWebSocketUrl("ws://127.0.0.1:9333/other", 9333)).toBe(false);
  });

  it("targets only the main Codex page, not auxiliary pages or webviews", () => {
    const target = {
      type: "page",
      url: "app://-/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/page/abc",
    };
    expect(isCodexMainTarget(target)).toBe(true);
    expect(isCodexMainTarget({ ...target, url: "app://-/index.html#chat" })).toBe(true);
    expect(isCodexMainTarget({ ...target, type: "webview" })).toBe(false);
    expect(
      isCodexMainTarget({ ...target, url: "app://-/index.html?initialRoute=%2Favatar-overlay" }),
    ).toBe(false);
    expect(isCodexMainTarget({ ...target, url: "app://-/detached-window.html" })).toBe(false);
  });

  it("counts a CDP evaluation as attached only when the script confirms placement", () => {
    expect(
      didAttachCodexQuotaPoolOverlay({ result: { result: { value: { attached: true } } } }),
    ).toBe(true);
    expect(
      didAttachCodexQuotaPoolOverlay({ result: { result: { value: { attached: false } } } }),
    ).toBe(false);
    expect(
      didAttachCodexQuotaPoolOverlay({
        result: { exceptionDetails: {}, result: { value: { attached: true } } },
      }),
    ).toBe(false);
    expect(didAttachCodexQuotaPoolOverlay({ error: { message: "failed" } })).toBe(false);
  });

  it("builds a separate labelled pool row without replacing native quota data", () => {
    const script = buildCodexQuotaPoolInjectionScript(projection, {
      pool: "Pool",
      short: "5h",
      weekly: "1W",
      tooltip: "Pool quota",
    });

    expect(script).toContain("data-codex-switcher-quota-pool");
    expect(() => new Script(script)).not.toThrow();
    expect(script).toContain('"accountCount":3');
    expect(script).toContain('"shortPercent":196');
    expect(script).toContain('"weeklyPercent":243');
    expect(script).toContain("insertAdjacentElement");
    expect(script).not.toContain("textContent = data.shortPercent");
    expect(script).not.toContain("app.asar");
  });

  it("serializes labels as JSON instead of executable source", () => {
    const script = buildCodexQuotaPoolInjectionScript(projection, {
      pool: "</span><script>window.compromised=true</script>",
      short: "5h",
      weekly: "1W",
      tooltip: 'quoted " text',
    });

    expect(script).toContain("<script>window.compromised=true</script>");
    expect(script).toContain("const data = {");
    expect(script).toContain("host.innerHTML");
    expect(script).toContain("escapeHtml(data.pool)");
    expect(script).not.toContain("const data = </span>");
  });

  it.each([false, true])(
    "adds the pool after the native quota section when expanded=%s",
    (expanded) => {
      document.body.innerHTML = profileMenuFixture(expanded);
      mockVisibleGeometry();
      const script = buildCodexQuotaPoolInjectionScript(projection, labels);
      expect(new Script(script).runInThisContext()).toEqual({ attached: true });
      const nativeQuota = document.querySelector('[data-fixture="quota"]');
      const injected = document.querySelector('[data-codex-switcher-quota-pool="true"]');
      expect(injected?.previousElementSibling).toBe(nativeQuota);
      expect(injected?.closest('[role="menu"]')).toBe(document.querySelector('[role="menu"]'));
      expect(injected?.textContent).toContain("Pool · 3");
      expect(injected?.textContent).toContain("5h 196%");
      expect(injected?.textContent).toContain("1W 243%");
      expect(nativeQuota?.textContent).toContain("Usage remaining");
      expect(document.querySelector('[data-fixture="transcript"]')?.textContent).not.toContain(
        "Pool",
      );
    },
  );

  it("never attaches to quota-like text in a chat when the profile menu is closed", () => {
    document.body.innerHTML = profileMenuFixture();
    document
      .querySelector('button[aria-label="Open profile menu"]')
      ?.setAttribute("aria-expanded", "false");
    mockVisibleGeometry();
    const script = buildCodexQuotaPoolInjectionScript(projection, labels);

    expect(new Script(script).runInThisContext()).toEqual({ attached: false });
    expect(document.querySelector("[data-codex-switcher-quota-pool]")).toBeNull();
  });

  it("removes stale transcript placement and reattaches only to a confirmed menu", () => {
    document.body.innerHTML = profileMenuFixture();
    document
      .querySelector('[data-fixture="transcript"]')
      ?.insertAdjacentHTML("afterend", '<div data-codex-switcher-quota-pool="true">stale</div>');
    mockVisibleGeometry();
    const script = buildCodexQuotaPoolInjectionScript(projection, labels);

    expect(new Script(script).runInThisContext()).toEqual({ attached: true });
    expect(document.querySelectorAll("[data-codex-switcher-quota-pool]")).toHaveLength(1);
    expect(document.querySelector("[data-codex-switcher-quota-pool]")?.previousElementSibling).toBe(
      document.querySelector('[data-fixture="quota"]'),
    );

    document
      .querySelector('button[aria-label="Open profile menu"]')
      ?.setAttribute("aria-expanded", "false");
    expect(new Script(script).runInThisContext()).toEqual({ attached: false });
    expect(document.querySelector("[data-codex-switcher-quota-pool]")).toBeNull();

    document
      .querySelector('button[aria-label="Open profile menu"]')
      ?.setAttribute("aria-expanded", "true");
    const oldMenu = document.querySelector('[role="menu"]');
    const replacement = oldMenu?.cloneNode(true);
    oldMenu?.remove();
    if (replacement) document.body.append(replacement);
    expect(new Script(script).runInThisContext()).toEqual({ attached: true });
    expect(
      document.querySelector("[data-codex-switcher-quota-pool]")?.closest('[role="menu"]'),
    ).toBe(replacement);
  });

  it("fails closed when the profile menu layout is unknown or ambiguous", () => {
    document.body.innerHTML = profileMenuFixture();
    mockVisibleGeometry();
    const script = buildCodexQuotaPoolInjectionScript(projection, labels);
    document.querySelector('[data-fixture="quota"]')?.removeAttribute("data-state");
    expect(new Script(script).runInThisContext()).toEqual({ attached: false });
    expect(document.querySelector("[data-codex-switcher-quota-pool]")).toBeNull();

    document.querySelector('[data-fixture="quota"]')?.setAttribute("data-state", "closed");
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div role="menu" data-state="open">another menu</div>',
    );
    expect(new Script(script).runInThisContext()).toEqual({ attached: false });
    expect(document.querySelector("[data-codex-switcher-quota-pool]")).toBeNull();
  });
});
