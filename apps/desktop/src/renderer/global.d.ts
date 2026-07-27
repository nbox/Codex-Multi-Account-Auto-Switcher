import type { RendererApi } from "@codex-switcher/shared-ipc";

declare global {
  interface ImportMetaEnv {
    readonly CODEX_SWITCHER_RENDERER_DEVELOPMENT?: boolean;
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
