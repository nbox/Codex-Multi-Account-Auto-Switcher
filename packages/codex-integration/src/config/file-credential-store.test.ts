import { describe, expect, it } from "vitest";

import { planFileCredentialStore } from "./file-credential-store.js";

describe("file credential store setup", () => {
  it("adds a root assignment without touching tables, comments, BOM or CRLF", () => {
    const config = "\uFEFF# comment\r\n[features]\r\nfoo = true\r\n";
    expect(planFileCredentialStore(config)).toBe(
      '\uFEFFcli_auth_credentials_store = "file"\r\n' + config.slice(1),
    );
    expect(planFileCredentialStore("")).toBe('cli_auth_credentials_store = "file"\n');
  });

  it("replaces only the auto value and leaves an explicit file assignment alone", () => {
    const config = "  cli_auth_credentials_store  = 'auto' # preferred\r\n[features]\nfoo = true";
    const expected = config.replace("'auto'", '"file"');
    expect(planFileCredentialStore(config)).toBe(expected);
    expect(planFileCredentialStore(expected)).toBe(expected);
  });

  it.each([
    'cli_auth_credentials_store = "keyring"',
    'cli_auth_credentials_store = "ephemeral"',
    "cli_auth_credentials_store = true",
    '"cli_auth_credentials_store" = "auto"',
    '[profile]\ncli_auth_credentials_store = "auto"',
    'cli_auth_credentials_store = "auto"\ncli_auth_credentials_store = "file"',
    'instructions = """\ncli_auth_credentials_store = "auto"\n"""',
  ])("rejects explicit, ambiguous or unsupported storage: %s", (source) => {
    expect(planFileCredentialStore(source)).toBeNull();
  });
});
