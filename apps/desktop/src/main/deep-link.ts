export const CODEX_SWITCHER_PROTOCOL = "codex-switcher:";

/**
 * Deep links are intentionally limited to a single command. OAuth secrets and
 * callback values never travel through the custom scheme.
 */
export function isTrustedDeepLink(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === CODEX_SWITCHER_PROTOCOL &&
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
