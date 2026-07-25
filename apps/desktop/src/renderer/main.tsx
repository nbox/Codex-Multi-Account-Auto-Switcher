import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app.js";
import { DevelopmentProfiler } from "./development-profiler.js";
import { RendererLocalizationProvider } from "./localization.js";
import "./styles.css";

const rootElement = document.querySelector<HTMLDivElement>("#root");

if (!rootElement) {
  throw new Error("Renderer root element is missing");
}

const application = (
  <StrictMode>
    <RendererLocalizationProvider>
      <App />
    </RendererLocalizationProvider>
  </StrictMode>
);

createRoot(rootElement).render(
  import.meta.env["CODEX_SWITCHER_RENDERER_PROFILING"] ? (
    <DevelopmentProfiler>{application}</DevelopmentProfiler>
  ) : (
    application
  ),
);
