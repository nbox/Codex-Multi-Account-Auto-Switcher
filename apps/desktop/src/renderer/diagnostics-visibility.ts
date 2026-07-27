const STORAGE_KEY = "codex-switcher:diagnostics-visible:v1";

export const DIAGNOSTICS_VISIBILITY_CHANGED_EVENT = "codex-switcher:diagnostics-visibility-changed";
export const DIAGNOSTICS_VISIBILITY_FORCED =
  import.meta.env.DEV || import.meta.env.CODEX_SWITCHER_RENDERER_DEVELOPMENT === true;

export function resolveDiagnosticsVisibility(
  development: boolean,
  storedValue: string | null,
): boolean {
  return development || storedValue === "true";
}

export function readDiagnosticsVisibility(): boolean {
  if (DIAGNOSTICS_VISIBILITY_FORCED) return true;
  try {
    return resolveDiagnosticsVisibility(false, window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
}

export function writeDiagnosticsVisibility(visible: boolean): void {
  if (DIAGNOSTICS_VISIBILITY_FORCED) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(visible));
  } catch {
    // Visibility remains a renderer-only convenience if storage is unavailable.
  }
  window.dispatchEvent(
    new CustomEvent<boolean>(DIAGNOSTICS_VISIBILITY_CHANGED_EVENT, { detail: visible }),
  );
}
