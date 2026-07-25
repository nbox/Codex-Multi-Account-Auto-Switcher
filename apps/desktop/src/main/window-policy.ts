export interface ExternalUrlRule {
  readonly origin: string;
  readonly path: string;
}

export function isTrustedExternalUrl(
  rawUrl: string,
  allowedRules: readonly ExternalUrlRule[],
): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.protocol === "https:" &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      allowedRules.some((rule) => url.origin === rule.origin && url.pathname === rule.path)
    );
  } catch {
    return false;
  }
}

export interface WindowCloseState {
  readonly closeToTray: boolean;
  readonly quitRequested: boolean;
}

export function shouldHideWindowOnClose(state: WindowCloseState): boolean {
  return state.closeToTray && !state.quitRequested;
}
