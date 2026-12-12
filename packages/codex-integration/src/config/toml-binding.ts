import { Buffer } from "node:buffer";

export const CODEX_SWITCHER_PROVIDER_ID = "codex-switcher";
// Codex uses this exact display name to recognize ChatGPT backend capabilities.
// Upstream account selection still belongs to the local router.
export const CODEX_SWITCHER_PROVIDER_NAME = "OpenAI";
export const CODEX_SWITCHER_CLIENT_TOKEN_HEADER = "x-codex-switcher-client-token";

const MAX_CODEX_CONFIG_BYTES = 4 * 1024 * 1024;

export interface CodexConfigBindingOptions {
  readonly baseUrl: string;
  /** Local loopback capability; kept under the historical field name for API compatibility. */
  readonly bearerToken: string;
  readonly supportsWebSockets?: boolean;
  /** Diagnostic only: retains Codex's built-in provider and its native retries. */
  readonly nativeProviderDiagnostic?: boolean;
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

function rootLine(config: string, key: "model_provider" | "openai_base_url"): string | null {
  const assignment = rootAssignment(key);
  for (const line of splitLines(config)) {
    if (readTomlTableName(line) !== null) break;
    if (assignment.test(line)) return line;
  }
  return null;
}

function rootAssignment(key: "model_provider" | "openai_base_url"): RegExp {
  return new RegExp(`^\\s*(?:${key}|"${key}"|'${key}')\\s*=`, "u");
}

function replaceRootLine(
  config: string,
  key: "model_provider" | "openai_base_url",
  replacement: string | null,
): string {
  const lines = splitLines(config);
  const firstTable = lines.findIndex((line) => readTomlTableName(line) !== null);
  const rootEnd = firstTable === -1 ? lines.length : firstTable;
  const assignment = rootAssignment(key);
  const index = lines.findIndex((line, position) => position < rootEnd && assignment.test(line));
  if (index !== -1) lines.splice(index, 1, ...(replacement === null ? [] : [replacement]));
  else if (replacement !== null) lines.splice(rootEnd, 0, replacement);
  return lines.join(lineEndingOf(config));
}

function hasNativeDiagnosticBinding(config: string): boolean {
  return (
    /^\s*model_provider\s*=\s*"openai"\s*(?:#.*)?$/u.test(
      rootLine(config, "model_provider") ?? "",
    ) && hasCodexSwitcherBinding(config)
  );
}

export function standardHistoryProvider(config: string): "openai" | "codex-switcher" | undefined {
  const root = splitLines(config);
  const firstTable = root.findIndex((line) => readTomlTableName(line) !== null);
  const assignments = root
    .slice(0, firstTable < 0 ? root.length : firstTable)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  const providerKey = /^(?:model_provider|"model_provider"|'model_provider')\s*=/u;
  const providers = assignments.filter((line) => providerKey.test(line));
  if (
    providers.length > 1 ||
    assignments.some(
      (line) =>
        /^["'][^=]*\\/u.test(line) ||
        /^(?:profile|"profile"|'profile')\s*=/u.test(line) ||
        /(?:"""|''')/u.test(line),
    )
  )
    return undefined;
  const value = providers[0]?.replace(providerKey, "").trim();
  if (value === undefined || /^(?:"openai"|'openai')\s*(?:#.*)?$/u.test(value)) return "openai";
  if (/^(?:"codex-switcher"|'codex-switcher')\s*(?:#.*)?$/u.test(value))
    return CODEX_SWITCHER_PROVIDER_ID;
  return undefined;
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

function nativeLegacyProviderLines(config: string): readonly string[] | null {
  if (standardHistoryProvider(config) !== "openai") return null;
  const nativeUrl = rootLine(config, "openai_base_url");
  // Mirror the user's inference endpoint, not chatgpt_base_url (account/voice services).
  const value = /^\s*("(?:\\.|[^"\\])*"|'[^']*')\s*(?:#.*)?$/u.exec(
    (nativeUrl ?? "").replace(rootAssignment("openai_base_url"), ""),
  )?.[1];
  if (nativeUrl !== null && value === undefined) return null;
  return [
    `[${ownedProviderTable()}]`,
    "# Codex Switcher legacy chat compatibility (native route)",
    `name = ${tomlStringLiteral(CODEX_SWITCHER_PROVIDER_NAME)}`,
    'wire_api = "responses"',
    "requires_openai_auth = true",
    ...(value === undefined ? [] : [`base_url = ${value}`]),
  ];
}

function hasNativeLegacyProvider(config: string): boolean {
  const block = nativeLegacyProviderLines(config);
  if (block === null) return false;
  const lines = splitLines(config);
  const owned = lines.flatMap((line, index) => {
    const table = readTomlTableName(line);
    return table === ownedProviderTable() || table?.startsWith(`${ownedProviderTable()}.`)
      ? [index]
      : [];
  });
  if (owned.length !== 1) return false;
  const start = owned[0]!;
  const end = lines.findIndex((line, i) => i > start && readTomlTableName(line) !== null);
  return (
    trimTrailingLineEndings(lines.slice(start, end === -1 ? undefined : end).join("\n")) ===
    block.join("\n")
  );
}

export function withNativeLegacyProvider(config: string): string | null {
  if (hasNativeLegacyProvider(config)) return config;
  const block = nativeLegacyProviderLines(config);
  if (block === null || hasCodexSwitcherBinding(config)) return null;
  const ending = lineEndingOf(config);
  return (
    [trimTrailingLineEndings(config), block.join(ending)].filter(Boolean).join(ending + ending) +
    ending
  );
}

export function withoutNativeLegacyProvider(config: string): string {
  if (!hasNativeLegacyProvider(config)) return config;
  const remaining = trimTrailingLineEndings(removeOwnedProviderTables(config));
  return remaining === "" ? "" : remaining + lineEndingOf(config);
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
  if (
    options.nativeProviderDiagnostic !== undefined &&
    typeof options.nativeProviderDiagnostic !== "boolean"
  ) {
    throw new TypeError("Codex native provider diagnostic flag must be boolean");
  }
}

function providerBlock(options: CodexConfigBindingOptions, ending: "\n" | "\r\n"): string {
  return [
    `[${ownedProviderTable()}]`,
    `name = ${tomlStringLiteral(CODEX_SWITCHER_PROVIDER_NAME)}`,
    `base_url = ${tomlStringLiteral(options.baseUrl)}`,
    'wire_api = "responses"',
    // Native authentication keeps Codex dictation and account-dependent UI
    // available. Switcher installs a real low-use interface account first.
    "requires_openai_auth = true",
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
  let withProvider =
    options.nativeProviderDiagnostic === true
      ? replaceRootLine(withoutOwnedProvider, "model_provider", 'model_provider = "openai"')
      : rewriteTopLevelModelProvider(withoutOwnedProvider, CODEX_SWITCHER_PROVIDER_ID);
  if (options.nativeProviderDiagnostic === true) {
    withProvider = replaceRootLine(
      withProvider,
      "openai_base_url",
      `openai_base_url = ${tomlStringLiteral(options.baseUrl)}`,
    );
  }
  withProvider = trimTrailingLineEndings(withProvider);
  // Keep the existing owned table as the binding marker/control-plane capability.
  // It is inactive with the built-in provider; its retry settings do NOT apply there.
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
  const restored = hasNativeDiagnosticBinding(currentConfig)
    ? replaceRootLine(
        replaceRootLine(
          withoutOwnedProvider,
          "model_provider",
          rootLine(originalConfig, "model_provider"),
        ),
        "openai_base_url",
        rootLine(originalConfig, "openai_base_url"),
      )
    : restoreTopLevelModelProvider(withoutOwnedProvider, originalConfig);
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
  const withoutOwnedProvider = hasNativeDiagnosticBinding(currentConfig)
    ? replaceRootLine(removeOwnedProviderTables(currentConfig), "openai_base_url", null)
    : removeOwnedProviderTables(currentConfig);
  const currentProvider = extractTopLevelModelProviderLine(withoutOwnedProvider);
  const restored =
    currentProvider === null || isOwnedProviderAssignment(currentProvider)
      ? rewriteTopLevelModelProvider(withoutOwnedProvider, defaultProvider)
      : withoutOwnedProvider;
  return withOneTrailingLineEnding(restored, ending);
}

/**
 * Remove only a binding we can reproduce byte-for-byte. This deliberately
 * refuses ambiguous TOML rather than extending the line-based binding parser.
 */
export function planEmergencyCodexDetach(current: string, baseUrl: string): string | null {
  if (current.includes('"""') || current.includes("'''")) return null;
  for (const line of splitLines(current)) {
    if (readTomlTableName(line) !== null) break;
    if (/^\s*["']/u.test(line)) return null;
  }
  const provider = rootLine(current, "model_provider");
  const url = rootLine(current, "openai_base_url");
  const nativeProviderDiagnostic = provider === 'model_provider = "openai"';
  if (
    nativeProviderDiagnostic
      ? url !== `openai_base_url = ${tomlStringLiteral(baseUrl)}`
      : !isOwnedProviderAssignment(provider ?? "") || url !== null
  )
    return null;

  const bearerToken = /^x-codex-switcher-client-token = "([A-Za-z0-9_-]{43})"\r?$/mu.exec(
    current,
  )?.[1];
  if (bearerToken === undefined) return null;
  const next = recoverCodexConfigWithoutBackup(current);
  if (hasCodexSwitcherBinding(next) || rootLine(next, "openai_base_url") !== null) return null;
  return [true, false].some(
    (supportsWebSockets) =>
      createBoundCodexConfig(next, {
        baseUrl,
        bearerToken,
        nativeProviderDiagnostic,
        supportsWebSockets,
      }) === current,
  )
    ? next
    : null;
}

export function hasCodexSwitcherBinding(rawConfig: string): boolean {
  if (hasNativeLegacyProvider(rawConfig)) return false;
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
  if (hasNativeLegacyProvider(rawConfig)) return null;
  const providerTable = ownedProviderTable();
  const nativeDiagnostic = hasNativeDiagnosticBinding(rawConfig);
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
    if (
      inTopLevel &&
      nativeDiagnostic &&
      /^\s*(?:model_provider|openai_base_url)\s*=/u.test(line)
    ) {
      root.push(line.trim());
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
