import { spawnSync } from "node:child_process";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const homebrewInstall = "brew install --cask nbox/tap/codex-multi-account-auto-switcher";
const publicFiles = [
  "LICENSE",
  "README.md",
  "docs/readme/ru.md",
  "docs/readme/zh-Hans.md",
  "docs/readme/es.md",
  "docs/readme/de.md",
  "docs/readme/fr.md",
  "docs/readme/pt-BR.md",
  "docs/readme/hi.md",
  "docs/readme/ja.md",
  "docs/readme/ko.md",
  ".github/SECURITY.md",
  "docs/PRIVACY.md",
  ".github/CONTRIBUTING.md",
  ".github/CODE_OF_CONDUCT.md",
  "CHANGELOG.md",
  "docs/installation.md",
  "docs/getting-started.md",
  "docs/storage-cleanup.md",
  "docs/development-diagnostics.md",
  "docs/updates.md",
  "docs/uninstall-and-recovery.md",
  "docs/recovery.ru.md",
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
    expect(rootEntries.filter((entry) => /^readme(?:\..+)?\.md$/iu.test(entry))).toEqual([
      "README.md",
    ]);
    await Promise.all(publicFiles.map((file) => access(path.join(root, file))));
  });

  it("keeps download, Homebrew, first-use, signing, and non-affiliation guidance visible", async () => {
    const files = await contents();
    const readme = files["README.md"];
    const orderedMarkers: readonly (string | RegExp)[] = [
      "[Latest Release]",
      "## What you can do",
      "## Download and install",
      /^###\s+(?:\p{Extended_Pictographic}\uFE0F?\s*)?Homebrew\b/mu,
      "## First use",
      "## Keep long tasks running",
      "## Recovery",
    ];
    let previous = -1;
    for (const marker of orderedMarkers) {
      const next = typeof marker === "string" ? readme.indexOf(marker) : readme.search(marker);
      expect(next, `${marker} must appear in README.md`).toBeGreaterThan(previous);
      previous = next;
    }
    expect(files["docs/installation.md"]).toContain(homebrewInstall);
    expect(files["docs/installation.md"]).not.toContain("brew trust nbox/tap");
    expect(readme).toContain("macos-arm64.dmg");
    expect(readme).toContain("macos-x64.dmg");
    expect(readme).toContain("windows-x64-setup.exe");
    expect(readme).toMatch(/lack a trusted publisher signature/i);
    expect(files["docs/installation.md"]).toMatch(/not notarized and its ad-hoc signature/i);
    expect(readme).toMatch(/Gatekeeper/);
    expect(readme).toMatch(/SmartScreen/);
    expect(readme.match(/not affiliated with OpenAI/gi)).toHaveLength(1);
  });

  it("shows the Homebrew install command directly in every README", async () => {
    const files = await contents();
    for (const file of publicFiles.filter(
      (file) => file === "README.md" || file.startsWith("docs/readme/"),
    )) {
      expect(files[file], file).toContain(`\n${homebrewInstall}\n`);
    }
  });

  it("documents the implemented privacy, security, update, and recovery boundaries", async () => {
    const files = await contents();
    expect(files["docs/PRIVACY.md"]).toMatch(/no analytics service,\s*telemetry endpoint/i);
    expect(files["docs/PRIVACY.md"]).toContain("auth.openai.com");
    expect(files["docs/PRIVACY.md"]).toContain("chatgpt.com");
    expect(files[".github/SECURITY.md"]).toMatch(/private security report/i);
    expect(files[".github/SECURITY.md"]).toMatch(/renderer IPC/i);
    expect(files["docs/updates.md"]).toMatch(
      /(?:never downloads or installs an update|does not download or install updates) automatically/i,
    );
    expect(files["docs/uninstall-and-recovery.md"]).toContain("codex-routerctl doctor");
    expect(files["docs/uninstall-and-recovery.md"]).toContain("codex-routerctl disconnect");
    expect(files["docs/getting-started.md"]).toContain("Turn off automatic switching");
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
    expect(files["docs/PRIVACY.md"]).toContain("private temporary file");
    expect(files["docs/PRIVACY.md"]).toContain("Detailed local token totals");
    expect(files["docs/PRIVACY.md"]).toContain("automatic-interface sign-in");
    expect(files["docs/PRIVACY.md"]).toContain("persistent.oaistatic.com");
    expect(files["docs/uninstall-and-recovery.md"]).not.toContain(
      "restores the exact original bytes",
    );
    expect(files[".github/CONTRIBUTING.md"]).not.toContain("bounded to one alternate account");
    expect(files[".github/CONTRIBUTING.md"]).toContain("npm run audit:runtime");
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

  it("puts Russian recovery steps before advanced commands and uses real installation paths", async () => {
    const files = await contents();
    const readme = files["docs/readme/ru.md"];
    expect(readme).toContain("**Использовать и перезапустить Codex**");
    expect(readme).toContain("(../recovery.ru.md)");
    expect(readme).not.toContain("codex-routerctl");
    const recovery = files["docs/recovery.ru.md"];
    const doctor = recovery.indexOf('codex-routerctl" doctor');
    const disconnect = recovery.indexOf('codex-routerctl" disconnect');
    expect(doctor).toBeGreaterThan(recovery.indexOf("**Отключить автопереключение**"));
    expect(disconnect).toBeGreaterThan(doctor);
    expect(recovery).toContain(".\\codex-routerctl.cmd doctor");
  });

  it("shows a demo screenshot and folds secondary images in every README", async () => {
    const files = await contents();
    for (const file of publicFiles.filter(
      (file) => file === "README.md" || file.startsWith("docs/readme/"),
    )) {
      const readme = files[file];
      const dashboard = readme.indexOf("screenshots/dashboard.png");
      expect(dashboard).toBeGreaterThan(0);
      for (const imagePath of ["screenshots/automatic-routing.png", "screenshots/settings.png"]) {
        const imageOffset = readme.indexOf(imagePath);
        expect(imageOffset, `${file} must show ${imagePath}`).toBeGreaterThan(dashboard);
        expect(readme.lastIndexOf("<details>", imageOffset)).toBeGreaterThan(
          readme.lastIndexOf("</details>", imageOffset),
        );
      }
    }
  });

  it("keeps the README language switcher complete", async () => {
    const readmes = [
      ["README.md", "en"],
      ["docs/readme/ru.md", "ru"],
      ["docs/readme/zh-Hans.md", "zh-Hans"],
      ["docs/readme/es.md", "es"],
      ["docs/readme/de.md", "de"],
      ["docs/readme/fr.md", "fr"],
      ["docs/readme/pt-BR.md", "pt-BR"],
      ["docs/readme/hi.md", "hi"],
      ["docs/readme/ja.md", "ja"],
      ["docs/readme/ko.md", "ko"],
    ] as const;
    const files = await contents();
    for (const [source, language] of readmes) {
      for (const [target] of readmes) {
        const href = path.posix.relative(path.posix.dirname(source), target);
        expect(files[source]).toContain(`(${href})`);
      }
      const guide = path.posix.relative(path.posix.dirname(source), `docs/guides/${language}.md`);
      expect(files[source]).toContain(`(${guide})`);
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
    expect((await contents())[".github/CONTRIBUTING.md"]).toContain("npm run check:docs");
  });

  it("links each guide to the canonical checksum steps instead of duplicating commands", async () => {
    const languages = ["en", "ru", "zh-Hans", "es", "de", "fr", "pt-BR", "hi", "ja", "ko"];
    for (const language of languages) {
      const guide = await readFile(path.join(root, `docs/guides/${language}.md`), "utf8");
      expect(guide, language).toContain("(../installation.md)");
      expect(guide, language).not.toMatch(/<version>|shasum -a 256|Get-FileHash/u);
    }
    const installation = (await contents())["docs/installation.md"];
    expect(installation).toContain("shasum -a 256 -c");
    expect(installation).toContain("Get-FileHash -LiteralPath");
  });

  it("uses the current app buttons in every README quick start", async () => {
    const files = await contents();
    for (const [file, text] of Object.entries(files)) {
      if (file !== "README.md" && !file.startsWith("docs/readme/")) continue;
      const locale = file === "README.md" ? "en" : path.basename(file, ".md");
      const load = (name: string): Promise<string> =>
        readFile(path.join(root, "packages/localization/src/locales", locale, name), "utf8");
      const common = JSON.parse(await load("common.json")) as {
        navigation: { dashboard: string; integration: string };
        actions: { addAccount: string };
      };
      const renderer = JSON.parse(await load("renderer.json")) as {
        integration: { connect: string };
      };
      for (const label of [
        `${common.navigation.dashboard} → ${common.actions.addAccount}`,
        common.navigation.integration,
        renderer.integration.connect,
      ]) {
        expect(text, `${file}: ${label}`).toContain(label);
      }
    }
  });
});
