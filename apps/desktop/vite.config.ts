import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rendererProfiling = process.env["CODEX_SWITCHER_RENDERER_PROFILING"] === "1";
const rendererDevelopment = process.env["CODEX_SWITCHER_RENDERER_DEVELOPMENT"] === "1";

export default defineConfig({
  base: "./",
  plugins: [react()],
  define: {
    "import.meta.env.CODEX_SWITCHER_RENDERER_DEVELOPMENT": JSON.stringify(rendererDevelopment),
    "import.meta.env.CODEX_SWITCHER_RENDERER_PROFILING": JSON.stringify(rendererProfiling),
  },
  ...(rendererProfiling
    ? {
        resolve: {
          alias: {
            "react-dom/client": "react-dom/profiling",
          },
        },
      }
    : {}),
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  build: {
    emptyOutDir: true,
    outDir: "dist/renderer",
    // The pinned Electron renderer already supports modulepreload.
    modulePreload: { polyfill: false },
  },
});
