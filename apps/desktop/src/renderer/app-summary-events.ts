export const APP_SUMMARY_CHANGED_EVENT = "codex-switcher:app-summary-changed";

export function notifyAppSummaryChanged(): void {
  window.dispatchEvent(new Event(APP_SUMMARY_CHANGED_EVENT));
}
