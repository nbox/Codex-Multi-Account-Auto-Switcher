import { shell } from "electron";

import type { OAuthBrowserPort } from "@codex-switcher/auth";

export interface ElectronShellPort {
  openExternal(url: string): Promise<void>;
}

export function createElectronOAuthBrowser(shellPort: ElectronShellPort = shell): OAuthBrowserPort {
  return {
    open(url) {
      return shellPort.openExternal(url);
    },
  };
}
