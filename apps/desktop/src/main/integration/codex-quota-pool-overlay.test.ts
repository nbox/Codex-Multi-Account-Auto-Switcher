// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { Script } from "node:vm";

import {
  buildCodexQuotaPoolInjectionScript,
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

describe("Codex quota-pool overlay", () => {
  it("accepts only the expected loopback DevTools websocket", () => {
    expect(isSafeCdpWebSocketUrl("ws://127.0.0.1:9333/devtools/page/abc", 9333)).toBe(true);
    expect(isSafeCdpWebSocketUrl("ws://localhost:9333/devtools/page/abc", 9333)).toBe(false);
    expect(isSafeCdpWebSocketUrl("ws://127.0.0.1:9334/devtools/page/abc", 9333)).toBe(false);
    expect(isSafeCdpWebSocketUrl("wss://127.0.0.1:9333/devtools/page/abc", 9333)).toBe(false);
    expect(isSafeCdpWebSocketUrl("ws://127.0.0.1:9333/other", 9333)).toBe(false);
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

  it("adds a separate pool row after a native expanded quota section", () => {
    document.body.innerHTML = `
      <div data-fixture="menu">
        <div data-fixture="quota">
          <button><span data-fixture="heading">Usage remaining 10%</span></button>
          <div>5h <span>10%</span></div>
          <div>Weekly <span>43%</span></div>
        </div>
        <button>Upgrade to Pro</button>
      </div>`;
    const dimensions: Record<string, number> = { menu: 500, quota: 140, heading: 20 };
    const geometry = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const height = dimensions[this.dataset["fixture"] ?? ""] ?? 36;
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
    const script = buildCodexQuotaPoolInjectionScript(projection, {
      pool: "Pool",
      short: "5h",
      weekly: "1W",
      tooltip: "Pool quota",
    });

    new Script(script).runInThisContext();

    const nativeQuota = document.querySelector('[data-fixture="quota"]');
    const injected = document.querySelector('[data-codex-switcher-quota-pool="true"]');
    expect(injected?.previousElementSibling).toBe(nativeQuota);
    expect(injected?.textContent).toContain("Pool · 3");
    expect(injected?.textContent).toContain("5h 196%");
    expect(injected?.textContent).toContain("1W 243%");
    expect(nativeQuota?.textContent).toContain("Usage remaining 10%");

    dimensions["quota"] = 300;
    new Script(script).runInThisContext();

    expect(injected?.previousElementSibling).toBe(nativeQuota);
    expect(injected?.parentElement).toBe(nativeQuota?.parentElement);

    window.close();
    geometry.mockRestore();
  });
});
