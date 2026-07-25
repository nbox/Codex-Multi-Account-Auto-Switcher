import type { RendererApi } from "@codex-switcher/shared-ipc";

declare global {
  interface ImportMetaEnv {
    DEV: boolean;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }

  interface Window {
    readonly codexSwitcher: RendererApi;
  }
}

export {};
