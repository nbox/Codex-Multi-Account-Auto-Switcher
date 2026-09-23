import { Buffer } from "node:buffer";

export const CODEX_SWITCHER_PROVIDER_ID = "codex-switcher";
// Codex uses this exact display name to recognize ChatGPT backend capabilities.
// Authentication and quota selection belong to the local router in automatic
// mode, so Codex must not bind its composer to the native auth.json account.
export const CODEX_SWITCHER_PROVIDER_NAME = "OpenAI";
export const CODEX_SWITCHER_CLIENT_TOKEN_HEADER = "x-codex-switcher-client-token";

const MAX_CODEX_CONFIG_BYTES = 4 * 1024 * 1024;

export interface CodexConfigBindingOptions {
  readonly baseUrl: string;
  /** Local loopback capability; kept under the historical field name for API compatibility. */
  readonly bearerToken: string;
  readonly supportsWebSockets?: boolean;
}

export interface CodexConfigMutationPlan {
  readonly action: "none" | "write";
  readonly previousConfig: string;
  readonly nextConfig: string;
}

function lineEndingOf(value: string): "\n" | "\r\n" {
  return value.includes("\r\n") ? "\r\n" : "\n";
}

function splitLines(value: string): string[] {
  return value.length === 0 ? [] : value.split(/\r?\n/u);
}

function validateConfigInput(value: string): void {
  if (Buffer.byteLength(value, "utf8") > MAX_CODEX_CONFIG_BYTES) {
    throw new RangeError("Codex configuration exceeds its supported size");
  }
  if (/\r(?!\n)/u.test(value)) {
    throw new TypeError("Codex configuration contains an unsupported line ending");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new TypeError("Codex configuration contains an unsupported control character");
  }
}

function readTomlTableName(line: string): string | null {
  const match = /^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/u.exec(line);
  return match?.[1]?.trim() ?? null;
}

function ownedProviderTable(): string {
  return `model_providers.${CODEX_SWITCHER_PROVIDER_ID}`;
}

function isOwnedProviderAssignment(line: string): boolean {
  const match = /^\s*model_provider\s*=\s*"([^"]+)"\s*(?:#.*)?$/u.exec(line);
  return match?.[1] === CODEX_SWITCHER_PROVIDER_ID;
}

function modelProviderInlineComment(line: string): string {
  const match = /^\s*model_provider\s*=\s*"(?:\\.|[^"\\])*"(\s+#.*)?\s*$/u.exec(line);
  return match?.[1] ?? "";
}

function extractTopLevelModelProviderLine(config: string): string | null {
  for (const line of splitLines(config)) {
    if (readTomlTableName(line) !== null) return null;
    if (/^\s*model_provider\s*=/u.test(line)) return line;
  }
  return null;
}

function removeOwnedProviderTables(config: string): string {
  const ending = lineEndingOf(config);
  const providerTable = ownedProviderTable();
  const output: string[] = [];
  let skipping = false;

  for (const line of splitLines(config)) {
    const tableName = readTomlTableName(line);
    if (tableName === providerTable || tableName?.startsWith(`${providerTable}.`) === true) {
      skipping = true;
      continue;
    }
    if (skipping && tableName !== null) skipping = false;
    if (!skipping) output.push(line);
  }

  return output.join(ending);
}

function rewriteTopLevelModelProvider(config: string, providerId: string): string {
  const ending = lineEndingOf(config);
  const replacement = `model_provider = ${tomlStringLiteral(providerId)}`;
  const output: string[] = [];
  let replaced = false;

  for (const line of splitLines(config)) {
    if (!replaced && readTomlTableName(line) !== null) {
      output.push(`${replacement}${modelProviderInlineComment(line)}`);
      replaced = true;
    }
    if (!replaced && /^\s*model_provider\s*=/u.test(line)) {
      output.push(`${replacement}${modelProviderInlineComment(line)}`);
      replaced = true;
      continue;
    }
    output.push(line);
  }

  if (!replaced) output.push(replacement);
  return output.join(ending);
}

function restoreTopLevelModelProvider(currentConfig: string, originalConfig: string): string {
  const ending = lineEndingOf(currentConfig);
  const originalLine = extractTopLevelModelProviderLine(originalConfig);
  const output: string[] = [];
  let removedOwnedAssignment = false;

  for (const line of splitLines(currentConfig)) {
    if (!removedOwnedAssignment && isOwnedProviderAssignment(line)) {
      if (originalLine !== null) output.push(originalLine);
      removedOwnedAssignment = true;
      continue;
    }
    output.push(line);
  }

  if (originalLine !== null && extractTopLevelModelProviderLine(output.join(ending)) === null) {
    const firstTable = output.findIndex((line) => readTomlTableName(line) !== null);
    if (firstTable === -1) output.push(originalLine);
    else output.splice(firstTable, 0, originalLine);
  }

  return output.join(ending);
}

function trimTrailingLineEndings(value: string): string {
  return value.replace(/[\r\n]*$/u, "");
}

function withOneTrailingLineEnding(value: string, ending: "\n" | "\r\n"): string {
  return `${trimTrailingLineEndings(value)}${ending}`;
}

function validateBindingOptions(options: CodexConfigBindingOptions): void {
  if (options.baseUrl.length === 0 || options.baseUrl.length > 2_048) {
    throw new RangeError("Codex binding base URL must be non-empty and bounded");
  }
  let parsed: URL;
  try {
    parsed = new URL(options.baseUrl);
  } catch {
    throw new TypeError("Codex binding base URL must be an absolute URL");
  }
  const loopbackHost =
    parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]" || parsed.hostname === "::1";
  if (
    parsed.protocol !== "http:" ||
    !loopbackHost ||
    parsed.port.length === 0 ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new TypeError("Codex binding base URL must be an uncredentialed loopback HTTP URL");
  }
  if (options.bearerToken.length === 0 || options.bearerToken.length > 4_096) {
    throw new RangeError("Codex binding client token must be non-empty and bounded");
  }
  if (options.supportsWebSockets !== undefined && typeof options.supportsWebSockets !== "boolean") {
    throw new TypeError("Codex WebSocket support flag must be boolean");
  }
}

function providerBlock(options: CodexConfigBindingOptions, ending: "\n" | "\r\n"): string {
  return [
    `[${ownedProviderTable()}]`,
    `name = ${tomlStringLiteral(CODEX_SWITCHER_PROVIDER_NAME)}`,
    `base_url = ${tomlStringLiteral(options.baseUrl)}`,
    'wire_api = "responses"',
    // Do not let Codex apply the native account's usage gate before a request
    // reaches the router. The router supplies account-scoped auth and failover.
    "requires_openai_auth = false",
    `supports_websockets = ${String(options.supportsWebSockets ?? true)}`,
    "supports_standalone_web_search = true",
    // Unary Codex operations include non-idempotent image generation. The
    // switcher owns explicit account failover for confirmed rejections, while
    // replaying after an ambiguous transport failure could duplicate work.
    "request_max_retries = 0",
    "stream_max_retries = 50",
    "stream_idle_timeout_ms = 600000",
    "",
    `[${ownedProviderTable()}.http_headers]`,
    `${CODEX_SWITCHER_CLIENT_TOKEN_HEADER} = ${tomlStringLiteral(options.bearerToken)}`,
  ].join(ending);
}

export function tomlStringLiteral(value: string): string {
  return `"${value.replace(/[\u0000-\u001f\u007f\\"]/gu, (character) => {
    switch (character) {
      case "\b":
        return "\\b";
      case "\t":
        return "\\t";
      case "\n":
        return "\\n";
      case "\f":
        return "\\f";
      case "\r":
        return "\\r";
      case '"':
        return '\\"';
      case "\\":
        return "\\\\";
      default:
        return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}`;
    }
  })}"`;
}

export function createBoundCodexConfig(
  rawConfig: string,
  options: CodexConfigBindingOptions,
): string {
  validateConfigInput(rawConfig);
  validateBindingOptions(options);
  const ending = lineEndingOf(rawConfig);
  const withoutOwnedProvider = trimTrailingLineEndings(removeOwnedProviderTables(rawConfig));
  const withProvider = trimTrailingLineEndings(
    rewriteTopLevelModelProvider(withoutOwnedProvider, CODEX_SWITCHER_PROVIDER_ID),
  );
  return `${withProvider}${ending}${ending}${providerBlock(options, ending)}${ending}`;
}

export function createCodexConfigBindingPlan(
  rawConfig: string,
  options: CodexConfigBindingOptions,
): CodexConfigMutationPlan {
  const nextConfig = createBoundCodexConfig(rawConfig, options);
  return {
    action: nextConfig === rawConfig ? "none" : "write",
    previousConfig: rawConfig,
    nextConfig,
  };
}

export function restoreCodexConfig(currentConfig: string, originalConfig: string): string {
  validateConfigInput(currentConfig);
  validateConfigInput(originalConfig);
  const ending = lineEndingOf(currentConfig);
  const withoutOwnedProvider = removeOwnedProviderTables(currentConfig);
  const restored = restoreTopLevelModelProvider(withoutOwnedProvider, originalConfig);
  if (trimTrailingLineEndings(restored) === trimTrailingLineEndings(originalConfig)) {
    return originalConfig;
  }
  return withOneTrailingLineEnding(restored, ending);
}

export function recoverCodexConfigWithoutBackup(
  currentConfig: string,
  defaultProvider = "openai",
): string {
  validateConfigInput(currentConfig);
  if (defaultProvider.length === 0 || defaultProvider.length > 256) {
    throw new RangeError("Default Codex provider must be non-empty and bounded");
  }
  const ending = lineEndingOf(currentConfig);
  const withoutOwnedProvider = removeOwnedProviderTables(currentConfig);
  const currentProvider = extractTopLevelModelProviderLine(withoutOwnedProvider);
  const restored =
    currentProvider === null || isOwnedProviderAssignment(currentProvider)
      ? rewriteTopLevelModelProvider(withoutOwnedProvider, defaultProvider)
      : withoutOwnedProvider;
  return withOneTrailingLineEnding(restored, ending);
}

export function hasCodexSwitcherBinding(rawConfig: string): boolean {
  const providerTable = ownedProviderTable();
  let inTopLevel = true;
  for (const line of splitLines(rawConfig)) {
    const tableName = readTomlTableName(line);
    if (tableName !== null) {
      if (tableName === providerTable || tableName.startsWith(`${providerTable}.`)) return true;
      inTopLevel = false;
      continue;
    }
    if (inTopLevel && isOwnedProviderAssignment(line)) return true;
  }
  return false;
}

/**
 * Returns only the configuration material owned by Codex Switcher.
 *
 * Codex may legitimately update unrelated root keys or tables while it is
 * running. Those edits must not invalidate the managed binding, while any
 * change to the selected provider or an owned provider table must.
 */
export function codexSwitcherBindingMaterial(rawConfig: string): string | null {
  validateConfigInput(rawConfig);
  const providerTable = ownedProviderTable();
  const root: string[] = [];
  const tables = new Map<string, string[]>();
  let inTopLevel = true;
  let activeOwnedTable: string | null = null;

  for (const line of splitLines(rawConfig)) {
    const tableName = readTomlTableName(line);
    if (tableName !== null) {
      inTopLevel = false;
      activeOwnedTable =
        tableName === providerTable || tableName.startsWith(`${providerTable}.`) ? tableName : null;
      if (activeOwnedTable !== null && !tables.has(activeOwnedTable)) {
        tables.set(activeOwnedTable, []);
      }
      continue;
    }
    if (inTopLevel && isOwnedProviderAssignment(line)) {
      root.push(`model_provider=${CODEX_SWITCHER_PROVIDER_ID}`);
      continue;
    }
    if (activeOwnedTable === null) continue;
    const trimmed = line.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) {
      tables.get(activeOwnedTable)?.push(trimmed);
    }
  }

  if (root.length === 0 && tables.size === 0) return null;
  const material = [...root];
  for (const [tableName, assignments] of [...tables.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    material.push(`[${tableName}]`, ...assignments.sort());
  }
  return material.join("\n");
}
