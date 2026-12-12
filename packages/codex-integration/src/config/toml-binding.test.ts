import { describe, expect, it } from "vitest";

import {
  CODEX_SWITCHER_CLIENT_TOKEN_HEADER,
  CODEX_SWITCHER_PROVIDER_ID,
  codexSwitcherBindingMaterial,
  createBoundCodexConfig,
  createCodexConfigBindingPlan,
  hasCodexSwitcherBinding,
  recoverCodexConfigWithoutBackup,
  restoreCodexConfig,
  standardHistoryProvider,
  tomlStringLiteral,
  withNativeLegacyProvider,
} from "./toml-binding.js";

const options = {
  baseUrl: "http://127.0.0.1:32123/backend-api/codex",
  bearerToken: "local-client-token",
} as const;

describe("Codex config TOML binding", () => {
  it("exempts only the exact passive compatibility section from ownership checks", () => {
    const compatible = withNativeLegacyProvider('model_provider = "openai"\n')!;
    expect(compatible).not.toContain("base_url");
    expect(hasCodexSwitcherBinding(compatible)).toBe(false);
    expect(codexSwitcherBindingMaterial(compatible)).toBeNull();
    expect(withNativeLegacyProvider(compatible)).toBe(compatible);
    for (const edited of [
      `${compatible}base_url = "http://127.0.0.1:32123"\n`,
      `${compatible}[model_providers.codex-switcher.http_headers]\nfoo = "bar"\n`,
      compatible.replace('model_provider = "openai"', 'model_provider = "codex-switcher"'),
    ]) {
      expect(hasCodexSwitcherBinding(edited)).toBe(true);
      expect(withNativeLegacyProvider(edited)).toBeNull();
    }
  });
  it.each([
    ["", "openai"],
    ['model_provider = "openai" # built-in', "openai"],
    ['model_provider = "codex-switcher"', "codex-switcher"],
    [`"model_provider" = 'custom'`, undefined],
    [`'model_provider' = "openai"`, "openai"],
    ['profile = "work"', undefined],
    ['model_provider = "custom"', undefined],
  ])("recognizes only known history providers in %s", (source, target) => {
    expect(standardHistoryProvider(source)).toBe(target);
  });
  it.each([
    "",
    'model_provider = "openai"\n',
    `"model_provider" = 'openai'\n'openai_base_url' = 'https://native.example/v1' # native\n`,
    'model_provider = "other"\nopenai_base_url = "https://example.com/v1"\n[mcp_servers.local]\ncommand = "server"\n',
  ])(
    "binds and restores the diagnostic native provider without losing original keys: %s",
    (original) => {
      const bound = createBoundCodexConfig(original, {
        ...options,
        nativeProviderDiagnostic: true,
      });
      expect(bound).toContain('model_provider = "openai"');
      expect(bound).toContain(`openai_base_url = "${options.baseUrl}"`);
      expect(bound).not.toContain('"model_provider" =');
      expect(bound).not.toContain("'openai_base_url' =");
      expect(hasCodexSwitcherBinding(bound)).toBe(true);
      expect(createBoundCodexConfig(bound, { ...options, nativeProviderDiagnostic: true })).toBe(
        bound,
      );
      expect(restoreCodexConfig(bound, original)).toBe(original);
      const edited = bound.replace(
        'model_provider = "openai"',
        'model = "later-model"\nmodel_provider = "openai"',
      );
      expect(restoreCodexConfig(edited, original)).toContain('model = "later-model"');
      expect(restoreCodexConfig(edited, original)).not.toContain(options.baseUrl);
      const recovered = recoverCodexConfigWithoutBackup(bound);
      expect(recovered).not.toContain("openai_base_url");
      expect(recovered).not.toContain("codex-switcher");
    },
  );

  it("detects diagnostic provider/base URL drift but ignores unrelated settings", () => {
    const bound = createBoundCodexConfig("", { ...options, nativeProviderDiagnostic: true });
    const material = codexSwitcherBindingMaterial(bound);
    expect(codexSwitcherBindingMaterial(`model = "later"\n${bound}`)).toBe(material);
    for (const changed of [
      bound.replace('model_provider = "openai"', 'model_provider = "other"'),
      bound.replace(
        `openai_base_url = "${options.baseUrl}"`,
        'openai_base_url = "http://127.0.0.1:9876/v1"',
      ),
      bound.replace(`openai_base_url = "${options.baseUrl}"`, ""),
    ])
      expect(codexSwitcherBindingMaterial(changed)).not.toBe(material);
  });

  it("binds an empty config to the authenticated WebSocket provider", () => {
    const bound = createBoundCodexConfig("", options);

    expect(bound).toContain(`model_provider = "${CODEX_SWITCHER_PROVIDER_ID}"`);
    expect(bound).toContain(`[model_providers.${CODEX_SWITCHER_PROVIDER_ID}]`);
    expect(bound).toContain('name = "OpenAI"');
    expect(bound).toContain('base_url = "http://127.0.0.1:32123/backend-api/codex"');
    expect(bound).toContain('wire_api = "responses"');
    expect(bound).toContain("requires_openai_auth = true");
    expect(bound).toContain(`[model_providers.${CODEX_SWITCHER_PROVIDER_ID}.http_headers]`);
    expect(bound).toContain(`${CODEX_SWITCHER_CLIENT_TOKEN_HEADER} = "local-client-token"`);
    expect(bound).not.toContain("experimental_bearer_token");
    expect(bound).toContain("supports_websockets = true");
    expect(bound).toContain("supports_standalone_web_search = true");
    expect(bound).toContain("request_max_retries = 0");
    expect(bound).toContain("stream_max_retries = 50");
    expect(bound).toContain("stream_idle_timeout_ms = 600000");
    expect(bound).not.toContain("env_key");
    expect(bound).not.toContain("disable_response_storage");
  });

  it("preserves unrelated root values, MCP tables and privacy settings", () => {
    const original = [
      'model_provider = "custom-provider"',
      'model = "gpt-5.4"',
      "disable_response_storage = true",
      "",
      "[mcp_servers.filesystem]",
      'command = "local-mcp"',
      "",
      "[model_providers.custom-provider]",
      'base_url = "https://provider.example/v1"',
      "",
    ].join("\n");

    const bound = createBoundCodexConfig(original, options);
    expect(bound).toContain("disable_response_storage = true");
    expect(bound).toContain("[mcp_servers.filesystem]");
    expect(bound).toContain('command = "local-mcp"');
    expect(bound).toContain("[model_providers.custom-provider]");

    expect(restoreCodexConfig(bound, original)).toBe(original);
  });

  it("preserves root comments, inline provider comments, table order and array tables", () => {
    const original = [
      "# user header",
      'model_provider = "custom-provider" # keep this explanation',
      'model = "gpt-5.4" # model comment',
      "",
      "[[profiles.experimental]]",
      'model = "gpt-5.4"',
      "",
      "[mcp_servers.filesystem] # MCP comment",
      'command = "local-mcp" # command comment',
      "",
      "[model_providers.custom-provider]",
      'base_url = "https://provider.example/v1"',
      "",
    ].join("\n");

    const bound = createBoundCodexConfig(original, options);
    expect(bound).toContain('model_provider = "codex-switcher" # keep this explanation');
    expect(bound).toContain("# user header");
    expect(bound).toContain('model = "gpt-5.4" # model comment');
    expect(bound).toContain("[[profiles.experimental]]");
    expect(bound).toContain("[mcp_servers.filesystem] # MCP comment");
    expect(bound).toContain('command = "local-mcp" # command comment');
    expect(bound.indexOf("[[profiles.experimental]]")).toBeLessThan(
      bound.indexOf("[mcp_servers.filesystem]"),
    );
    expect(bound.indexOf("[mcp_servers.filesystem]")).toBeLessThan(
      bound.indexOf("[model_providers.custom-provider]"),
    );
    expect(restoreCodexConfig(bound, original)).toBe(original);
  });

  it("preserves CRLF comments and unrelated edits while removing only the owned tables", () => {
    const original = [
      "# header",
      'model_provider = "openai" # native provider',
      "",
      "[[profiles.experimental]]",
      'model = "gpt-5.4"',
      "",
      "[mcp_servers.local]",
      'command = "server"',
      "",
    ].join("\r\n");
    const bound = createBoundCodexConfig(original, options);
    const edited = `${bound}\r\n[profiles.user-edit]\r\nmodel = "gpt-5.6"\r\n`;
    const restored = restoreCodexConfig(edited, original);

    expect(restored).toContain("# header");
    expect(restored).toContain('model_provider = "openai" # native provider');
    expect(restored).toContain("[[profiles.experimental]]");
    expect(restored).toContain("[mcp_servers.local]");
    expect(restored).toContain("[profiles.user-edit]");
    expect(restored).not.toContain("codex-switcher");
    expect(restored).not.toMatch(/(^|[^\r])\n/u);
  });

  it("restores empty and no-trailing-newline configs byte-for-byte", () => {
    expect(restoreCodexConfig(createBoundCodexConfig("", options), "")).toBe("");
    const original = 'model_provider = "openai"';
    expect(restoreCodexConfig(createBoundCodexConfig(original, options), original)).toBe(original);
  });

  it("preserves CRLF across bind, restore and no-backup recovery", () => {
    const original = 'model_provider = "openai"\r\n[mcp_servers.local]\r\ncommand = "server"\r\n';
    const bound = createBoundCodexConfig(original, options);
    expect(bound.replace(/\r\n/gu, "")).not.toContain("\n");
    expect(restoreCodexConfig(bound, original)).toBe(original);

    const recovered = recoverCodexConfigWithoutBackup(bound);
    expect(recovered.replace(/\r\n/gu, "")).not.toContain("\n");
    expect(recovered).toContain('model_provider = "openai"');
  });

  it("places the root provider before an array table", () => {
    const bound = createBoundCodexConfig('[[profiles.experimental]]\nmodel = "gpt-5.4"\n', options);
    expect(bound.indexOf("model_provider =")).toBeLessThan(
      bound.indexOf("[[profiles.experimental]]"),
    );
  });

  it("replaces the complete owned provider table including subtables", () => {
    const stale = [
      'model_provider = "codex-switcher"',
      "[model_providers.codex-switcher]",
      'experimental_bearer_token = "old-secret"',
      "[model_providers.codex-switcher.http_headers]",
      'authorization = "Bearer old-secret"',
      "[profiles.default]",
      'model = "gpt-5.4"',
      "",
    ].join("\n");

    const bound = createBoundCodexConfig(stale, options);
    expect(bound).not.toContain("old-secret");
    expect(bound.match(/^\[model_providers\.codex-switcher\]$/gmu)).toHaveLength(1);
    expect(bound).toContain("[profiles.default]");
  });

  it("recovers half-orphan and full-orphan configs without duplicate root keys", () => {
    const halfOrphan = [
      'model_provider = "custom-provider"',
      "[model_providers.codex-switcher]",
      'base_url = "http://127.0.0.1:1/v1"',
      "[profiles.default]",
      'model = "gpt-5.4"',
      "",
    ].join("\n");
    const recoveredHalf = recoverCodexConfigWithoutBackup(halfOrphan);
    expect(recoveredHalf.match(/^\s*model_provider\s*=/gmu)).toHaveLength(1);
    expect(recoveredHalf).toContain('model_provider = "custom-provider"');
    expect(recoveredHalf).not.toContain("[model_providers.codex-switcher]");

    const fullOrphan = createBoundCodexConfig('[profiles.default]\nmodel = "gpt-5.4"\n', options);
    const recoveredFull = recoverCodexConfigWithoutBackup(fullOrphan);
    expect(recoveredFull).toContain('model_provider = "openai"');
    expect(recoveredFull).not.toContain(CODEX_SWITCHER_PROVIDER_ID);
    expect(recoveredFull).toContain("[profiles.default]");
  });

  it("detects only an owned root assignment or provider table", () => {
    expect(hasCodexSwitcherBinding('model_provider = "codex-switcher"\n')).toBe(true);
    expect(hasCodexSwitcherBinding("[model_providers.codex-switcher]\n")).toBe(true);
    expect(hasCodexSwitcherBinding('[profiles.default]\nnote = "codex-switcher"\n')).toBe(false);
    expect(hasCodexSwitcherBinding('model_provider = "openai" # "codex-switcher"\n')).toBe(false);
    expect(hasCodexSwitcherBinding("")).toBe(false);
  });

  it("fingerprints only the owned provider material", () => {
    const bound = createBoundCodexConfig('model = "gpt-5.4"\n', options);
    const original = codexSwitcherBindingMaterial(bound);
    const unrelatedEdit = codexSwitcherBindingMaterial(
      `${bound}\n[profiles.user-edit]\nmodel = "gpt-5.6"\n`,
    );
    const ownedEdit = codexSwitcherBindingMaterial(
      bound.replace("requires_openai_auth = true", "requires_openai_auth = false"),
    );

    expect(original).not.toBeNull();
    expect(unrelatedEdit).toBe(original);
    expect(ownedEdit).not.toBe(original);
    expect(codexSwitcherBindingMaterial('model_provider = "openai"\n')).toBeNull();
  });

  it("returns an immutable write plan and escapes TOML strings", () => {
    const raw = 'model_provider = "openai"\n';
    const plan = createCodexConfigBindingPlan(raw, options);
    expect(plan).toMatchObject({ action: "write", previousConfig: raw });
    expect(plan.nextConfig).toContain(
      `${CODEX_SWITCHER_CLIENT_TOKEN_HEADER} = "local-client-token"`,
    );
    expect(createCodexConfigBindingPlan(plan.nextConfig, options).action).toBe("none");
    expect(tomlStringLiteral('line\nquote"slash\\nul\u0000')).toBe(
      '"line\\nquote\\"slash\\\\nul\\u0000"',
    );
  });

  it("rejects non-loopback URLs, credentials, missing ports and empty tokens", () => {
    for (const baseUrl of [
      "https://127.0.0.1:32123/v1",
      "http://example.com:32123/v1",
      "http://user:pass@127.0.0.1:32123/v1",
      "http://127.0.0.1/v1",
      "http://127.0.0.1:32123/v1?token=secret",
    ]) {
      expect(() => createBoundCodexConfig("", { ...options, baseUrl })).toThrow();
    }
    expect(() => createBoundCodexConfig("", { ...options, bearerToken: "" })).toThrow();
  });

  it("rejects malformed or unbounded config text before mutation", () => {
    for (const raw of [
      'model_provider = "openai"\rmodel = "gpt-5.6"\n',
      'model_provider = "openai"\u0000\n',
      'model_provider = "openai"\u001f\n',
    ]) {
      expect(() => createBoundCodexConfig(raw, options)).toThrow(TypeError);
    }
    expect(() => createBoundCodexConfig("a".repeat(4 * 1024 * 1024 + 1), options)).toThrow(
      RangeError,
    );

    const validCrLf = 'model_provider = "openai"\r\nmodel = "gpt-5.6"\r\n';
    expect(createCodexConfigBindingPlan(validCrLf, options).nextConfig).not.toMatch(/(^|[^\r])\n/u);
  });

  it("writes the WebSocket capability from the active protocol feature profile", () => {
    expect(createBoundCodexConfig("", { ...options, supportsWebSockets: true })).toContain(
      "supports_websockets = true",
    );
    expect(createBoundCodexConfig("", { ...options, supportsWebSockets: false })).toContain(
      "supports_websockets = false",
    );
    expect(() =>
      createBoundCodexConfig("", {
        ...options,
        supportsWebSockets: "yes" as unknown as boolean,
      }),
    ).toThrow(TypeError);
  });
});
