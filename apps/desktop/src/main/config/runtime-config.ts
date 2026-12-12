import path from "node:path";

export type RuntimeMode = "development" | "production";

export type RendererSource =
  { readonly kind: "file" } | { readonly kind: "url"; readonly url: string };

export interface RuntimeConfig {
  readonly closeToTray: boolean;
  readonly developmentTraceEnabled: boolean;
  readonly devToolsEnabled: boolean;
  readonly mode: RuntimeMode;
  readonly nativeProviderDiagnostic?: true;
  readonly dataDirectoryOverride?: string;
  readonly renderer: RendererSource;
  readonly router: {
    readonly host: "127.0.0.1";
    readonly port: number;
  };
}

export interface RuntimeConfigInput {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly mode: RuntimeMode;
}

export interface RuntimeModeInput {
  readonly developmentMarkerPresent: boolean;
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
}

export const DEFAULT_ROUTER_PORT = 1456;

export function isDevelopmentRuntimeMarker(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const marker = value as Readonly<Record<string, unknown>>;
  return marker["schemaVersion"] === 1 && marker["runtimeMode"] === "development";
}

export function resolveRuntimeMode(input: RuntimeModeInput): RuntimeMode {
  if (!input.isPackaged) return "development";
  return input.platform === "darwin" && input.developmentMarkerPresent
    ? "development"
    : "production";
}

function parseDevelopmentRendererUrl(value: string | undefined): RendererSource {
  if (!value) return { kind: "file" };
  const url = new URL(value);
  const loopbackNames = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
  if (
    url.protocol !== "http:" ||
    !loopbackNames.has(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new Error("DESKTOP_RENDERER_URL must be an unauthenticated loopback HTTP URL");
  }
  return { kind: "url", url: url.toString() };
}

function parseDevelopmentPort(value: string | undefined): number {
  if (!value) return DEFAULT_ROUTER_PORT;
  if (!/^\d+$/.test(value)) {
    throw new Error("CODEX_SWITCHER_ROUTER_PORT must contain only decimal digits");
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("CODEX_SWITCHER_ROUTER_PORT must be between 0 and 65535");
  }
  return port;
}

function parseDevelopmentDataDirectory(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  if (value.includes("\0") || !path.isAbsolute(value)) {
    throw new Error("CODEX_SWITCHER_DATA_DIRECTORY must be an absolute path");
  }
  return path.normalize(value);
}

export function loadRuntimeConfig(input: RuntimeConfigInput): RuntimeConfig {
  if (input.mode === "production") {
    return {
      closeToTray: true,
      developmentTraceEnabled: false,
      devToolsEnabled: false,
      mode: "production",
      nativeProviderDiagnostic: true,
      renderer: { kind: "file" },
      router: { host: "127.0.0.1", port: DEFAULT_ROUTER_PORT },
    };
  }

  const dataDirectoryOverride = parseDevelopmentDataDirectory(
    input.environment["CODEX_SWITCHER_DATA_DIRECTORY"],
  );
  return {
    closeToTray: true,
    developmentTraceEnabled:
      input.environment["CODEX_SWITCHER_DEV_TRACE"] !== "0" &&
      input.environment["CODEX_SWITCHER_DEV_TRACE"] !== "false",
    devToolsEnabled: true,
    mode: "development",
    nativeProviderDiagnostic: true,
    ...(dataDirectoryOverride === undefined ? {} : { dataDirectoryOverride }),
    renderer: parseDevelopmentRendererUrl(input.environment["DESKTOP_RENDERER_URL"]),
    router: {
      host: "127.0.0.1",
      port: parseDevelopmentPort(input.environment["CODEX_SWITCHER_ROUTER_PORT"]),
    },
  };
}
