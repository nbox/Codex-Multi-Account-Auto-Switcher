import { spawnSync } from "node:child_process";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const publicFiles = [
  "LICENSE",
  "README.md",
  "README.ru.md",
  "README.zh-Hans.md",
  "README.es.md",
  "README.de.md",
  "README.fr.md",
  "README.pt-BR.md",
  "README.hi.md",
  "README.ja.md",
  "README.ko.md",
  "SECURITY.md",
  "PRIVACY.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "CHANGELOG.md",
  "docs/installation.md",
  "docs/getting-started.md",
  "docs/storage-cleanup.md",
  "docs/development-diagnostics.md",
  "docs/updates.md",
  "docs/uninstall-and-recovery.md",
  "docs/release-notes-template.md",
] as const;

async function contents(): Promise<Record<(typeof publicFiles)[number], string>> {
  const entries = await Promise.all(
    publicFiles.map(async (file) => [file, await readFile(path.join(root, file), "utf8")] as const),
  );
  return Object.fromEntries(entries) as Record<(typeof publicFiles)[number], string>;
}

describe("public repository entry", () => {
  it("publishes exactly one canonical README and every required English guide", async () => {
    const rootEntries = await readdir(root);
    expect(rootEntries.filter((entry) => entry.toLowerCase() === "readme.md")).toEqual([
      "README.md",
    ]);
    await Promise.all(publicFiles.map((file) => access(path.join(root, file))));
  });

  it("keeps download, Homebrew, first-use, signing, and non-affiliation guidance visible", async () => {
    const readme = (await contents())["README.md"];
    const orderedMarkers = [
      "[Latest Release]",
      "## Download and install",
      "### Homebrew",
      "## First use",
      "## Supported platforms",
      "## License and non-affiliation",
    ];
    let previous = -1;
    for (const marker of orderedMarkers) {
      const next = readme.indexOf(marker);
      expect(next, `${marker} must appear in README.md`).toBeGreaterThan(previous);
      previous = next;
    }
    expect(readme).toContain("brew install --cask codex-multi-account-auto-switcher");
    expect(readme).toContain("macos-arm64.dmg");
    expect(readme).toContain("macos-x64.dmg");
    expect(readme).toContain("windows-x64-setup.exe");
    expect(readme).toMatch(/ad-hoc integrity signature/i);
    expect(readme).toMatch(/trusted publisher certificate or notarization/i);
    expect(readme).toMatch(/Gatekeeper/);
    expect(readme).toMatch(/SmartScreen/);
    expect(readme).toMatch(/not affiliated with,\s+endorsed by,\s+or\s+supported by\s+OpenAI/i);
  });

  it("documents the implemented privacy, security, update, and recovery boundaries", async () => {
    const files = await contents();
    expect(files["PRIVACY.md"]).toMatch(/no analytics service,\s*telemetry endpoint/i);
    expect(files["PRIVACY.md"]).toContain("auth.openai.com");
    expect(files["PRIVACY.md"]).toContain("chatgpt.com");
    expect(files["SECURITY.md"]).toMatch(/private security report/i);
    expect(files["SECURITY.md"]).toMatch(/renderer IPC/i);
    expect(files["docs/updates.md"]).toMatch(
      /never downloads or installs an update automatically/i,
    );
    expect(files["docs/uninstall-and-recovery.md"]).toContain("codex-routerctl doctor");
    expect(files["docs/uninstall-and-recovery.md"]).toContain("codex-routerctl disconnect");
    expect(files["docs/getting-started.md"]).toContain("Disconnect / restore native");
  });

  it("excludes fixture identities and unrelated-project disclosures", async () => {
    const combined = Object.values(await contents()).join("\n");
    expect(combined).not.toMatch(/fixture-owner|fixture-repository|fixture-homebrew-tap/i);
  });

  it("explains native credential prerequisites, conflict choices, and transient request storage", async () => {
    const files = await contents();
    expect(files["docs/installation.md"]).toContain('cli_auth_credentials_store = "file"');
    expect(files["docs/installation.md"]).toMatch(/both \*\*Native manual\*\*/u);
    expect(files["docs/installation.md"]).toContain("automatic-mode interface sign-in");
    expect(files["docs/installation.md"]).not.toContain(
      "Automatic integration mode does not require",
    );
    expect(files["docs/getting-started.md"]).toContain("**Use Codex sign-in**");
    expect(files["docs/getting-started.md"]).toContain(
      "**Restore saved sign-in and restart Codex**",
    );
    expect(files["docs/getting-started.md"]).toContain(
      "then installs the selected interface account",
    );
    expect(files["PRIVACY.md"]).toContain("private temporary file");
    expect(files["PRIVACY.md"]).toContain("Detailed local token totals");
    expect(files["PRIVACY.md"]).toContain("automatic-interface sign-in");
    expect(files["PRIVACY.md"]).toContain("persistent.oaistatic.com");
    expect(files["docs/uninstall-and-recovery.md"]).not.toContain(
      "restores the exact original bytes",
    );
    expect(files["CONTRIBUTING.md"]).not.toContain("bounded to one alternate account");
    expect(files["CONTRIBUTING.md"]).toContain("npm run audit:runtime");
  });

  it("keeps local maintainer plans out of the public documentation contract", async () => {
    const ignore = await readFile(path.join(root, ".gitignore"), "utf8");
    expect(ignore.split(/\r?\n/u)).toContain("/docs/internal/");
    const releaseWorkflow = await readFile(
      path.join(root, ".github/workflows/release.yml"),
      "utf8",
    );
    expect(releaseWorkflow).not.toMatch(/P\d+-T\d+/u);
    const combined = Object.values(await contents()).join("\n");
    expect(combined).not.toMatch(
      /docs\/internal\/|release-readiness-checklist\.md|release-hardening-plan-[\d-]+\.md|cross-account-token-usage-design\.md/iu,
    );
    await expect(access(path.join(root, "docs/release-readiness-checklist.md"))).rejects.toThrow();
    await expect(
      access(path.join(root, "docs/specs/2026-09-04-cross-account-token-usage-design.md")),
    ).rejects.toThrow();
  });

  it("distinguishes routing recovery and the two automatic integration entry paths", async () => {
    const files = await contents();
    const routing = files["docs/getting-started.md"];
    expect(routing).toContain("**Use the largest verified balance**");
    expect(routing).toContain("while it remains eligible");
    expect(routing).toContain("`previous_response_id` requires its verified owner");
    expect(routing).toContain("five-second base interval");
    expect(routing).toContain("jitter");
    expect(routing).toContain("supported Switcher-owned session can refresh once");
    expect(routing).toContain("no opt-out checkbox");
    expect(routing).toContain("separate initial-connect screen");
    expect(routing).not.toContain("detailed guides currently use English");
    expect(routing).not.toContain("A chat stays with the account that accepted it");
    expect(routing).not.toContain("fixed five-second interval");
    expect(files["docs/development-diagnostics.md"]).not.toContain("at most one alternate account");
    expect(files["docs/development-diagnostics.md"]).toContain(
      "per-request/per-account attempt budgets",
    );
    const guide = await readFile(path.join(root, "docs/guides/en.md"), "utf8");
    expect(guide).toContain("notice, not an opt-out checkbox");
    expect(guide).toContain("separate initial-connect");
  });

  it("presents read-only diagnosis before intentional recovery mutation in README summaries", async () => {
    const files = await contents();
    for (const file of [
      "README.md",
      "README.ru.md",
      "README.de.md",
      "README.zh-Hans.md",
      "README.es.md",
      "README.fr.md",
      "README.pt-BR.md",
    ] as const) {
      const text = files[file];
      const status = text.indexOf("`codex-routerctl status`");
      const doctor = text.indexOf("`codex-routerctl doctor`");
      const disconnect = text.indexOf("`codex-routerctl disconnect`");
      expect(status, `${file}: begin with read-only status`).toBeGreaterThanOrEqual(0);
      expect(doctor, `${file}: doctor follows status`).toBeGreaterThan(status);
      expect(disconnect, `${file}: disconnect follows read-only diagnosis`).toBeGreaterThan(doctor);
    }
  });

  it("keeps the README language switcher complete", async () => {
    const readmes = [
      ["README.md", "en"],
      ["README.ru.md", "ru"],
      ["README.zh-Hans.md", "zh-Hans"],
      ["README.es.md", "es"],
      ["README.de.md", "de"],
      ["README.fr.md", "fr"],
      ["README.pt-BR.md", "pt-BR"],
      ["README.hi.md", "hi"],
      ["README.ja.md", "ja"],
      ["README.ko.md", "ko"],
    ] as const;
    const files = await contents();
    for (const [source, language] of readmes) {
      for (const [target] of readmes) {
        expect(files[source]).toContain(`(${target})`);
      }
      expect(files[source]).toContain("brew install --cask codex-multi-account-auto-switcher");
      expect(files[source]).toContain(`(docs/guides/${language}.md)`);
      await access(path.join(root, `docs/guides/${language}.md`));
    }
  });

  it("checks the actual public Markdown tree through the required offline CLI gate", async () => {
    const result = spawnSync(process.execPath, [path.join(root, "scripts/check-public-docs.mjs")], {
      cwd: root,
      encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Validated \d+ public Markdown files and 10 language entries/u);
    const manifest: unknown = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    expect(manifest).toMatchObject({
      scripts: { "check:docs": "node scripts/check-public-docs.mjs" },
    });
    for (const workflow of ["ci.yml", "release.yml"]) {
      const text = await readFile(path.join(root, ".github/workflows", workflow), "utf8");
      expect(text).toContain("corepack pnpm check:docs");
    }
    expect((await contents())["CONTRIBUTING.md"]).toContain("npm run check:docs");
  });

  it("preserves canonical executable examples in every translated user guide", async () => {
    const languages = ["en", "ru", "zh-Hans", "es", "de", "fr", "pt-BR", "hi", "ja", "ko"];
    const blocks = (text: string): string[] =>
      text.replace(/\r\n/gu, "\n").match(/^```[^\n]*\n[\s\S]*?^```/gmu) ?? [];
    const canonical = blocks(await readFile(path.join(root, "docs/guides/en.md"), "utf8"));
    expect(canonical.length).toBeGreaterThan(0);
    for (const language of languages) {
      const guide = await readFile(path.join(root, `docs/guides/${language}.md`), "utf8");
      expect(
        blocks(guide),
        `${language} executable examples must match the canonical guide`,
      ).toEqual(canonical);
    }
  });
});
