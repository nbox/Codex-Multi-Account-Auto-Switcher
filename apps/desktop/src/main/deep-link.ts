export const CODEX_SWITCHER_PROTOCOL = "codex-switcher:";
export const CODEX_SWITCHER_DEV_PROTOCOL = "codex-switcher-dev:";

export type CodexSwitcherProtocol = "codex-switcher" | "codex-switcher-dev";

/**
 * Deep links are intentionally limited to a single command. OAuth secrets and
 * callback values never travel through the custom scheme.
 */
export function isTrustedDeepLink(
  value: string,
  protocol: CodexSwitcherProtocol = "codex-switcher",
): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === `${protocol}:` &&
      url.hostname === "open" &&
      url.username === "" &&
      url.password === "" &&
      (url.pathname === "" || url.pathname === "/") &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}
