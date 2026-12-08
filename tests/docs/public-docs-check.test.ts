import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

interface DocIssue {
  code: string;
  file: string;
  line: number;
  message: string;
}

interface DocsReport {
  files: string[];
  issues: DocIssue[];
}

interface DocsChecker {
  checkPublicDocs: (root: string) => DocsReport;
  markdownAnchors: (markdown: string) => Set<string>;
}

// Import a dependency-free JS CLI through an unknown boundary instead of implicit-any TS imports.
const script = path.resolve(import.meta.dirname, "../../scripts/check-public-docs.mjs");
const imported: unknown = await import(pathToFileURL(script).href);
if (
  typeof imported !== "object" ||
  imported === null ||
  !("checkPublicDocs" in imported) ||
  typeof imported.checkPublicDocs !== "function" ||
  !("markdownAnchors" in imported) ||
  typeof imported.markdownAnchors !== "function"
)
  throw new Error("Invalid public-docs checker exports.");
const { checkPublicDocs, markdownAnchors } = imported as DocsChecker;
const languages = ["en", "ru", "zh-Hans", "es", "de", "fr", "pt-BR", "hi", "ja", "ko"];
const readmes = languages.map((language) =>
  language === "en" ? "README.md" : `docs/readme/${language}.md`,
);
const guides = languages.map((language) => `docs/guides/${language}.md`);
const temporaryRoots: string[] = [];

function relativeLink(source: string, target: string): string {
  return path.posix.relative(path.posix.dirname(source), target);
}

async function put(root: string, file: string, contents: string): Promise<void> {
  const target = path.join(root, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-public-docs-test-"));
  temporaryRoots.push(root);
  for (const [index, readme] of readmes.entries()) {
    const guide = guides[index]!;
    await put(
      root,
      readme,
      `# Project\n\n${readmes.map((file) => `[${file}](${relativeLink(readme, file)})`).join(" · ")}\n\n[Full guide](${relativeLink(readme, guide)})\n`,
    );
    await put(
      root,
      guide,
      `# Guide ${languages[index]}\n\n${guides.map((file) => `[Guide](${relativeLink(guide, file)})`).join(" · ")}\n\n${readmes.map((file) => `[README](${relativeLink(guide, file)})`).join(" · ")}\n`,
    );
  }
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("offline public documentation gate", () => {
  it("validates complete language navigation deterministically without requiring screenshots", async () => {
    const root = await fixture();
    const first = checkPublicDocs(root);
    expect(first.issues).toEqual([]);
    expect(first.files).toHaveLength(20);
    expect(checkPublicDocs(root)).toEqual(first);
  });

  it("discovers new nested documents, GitHub templates, and future source READMEs", async () => {
    const root = await fixture();
    await put(root, "docs/new/nested/feature.md", "[Missing](not-created.md)\n");
    await put(root, ".github/ISSUE_TEMPLATE/report.md", "[Missing](also-missing.md)\n");
    await put(root, "packages/new-module/README.md", "[Missing](gone.md)\n");
    await put(root, "tools/release/README.md", "[Missing](gone.md)\n");
    const report = checkPublicDocs(root);
    expect(report.issues.map((issue) => [issue.code, issue.file])).toEqual([
      ["missing-target", ".github/ISSUE_TEMPLATE/report.md"],
      ["missing-target", "docs/new/nested/feature.md"],
      ["missing-target", "packages/new-module/README.md"],
      ["missing-target", "tools/release/README.md"],
    ]);
  });

  it("checks assets, encoded paths, nested parentheses, HTML attributes, and optional titles", async () => {
    const root = await fixture();
    await put(root, "docs/assets/image (new).svg", "<svg />\n");
    await put(
      root,
      "docs/examples.md",
      '[one](assets/image%20(new).svg "Title")\n![two](<assets/image (new).svg>)\n<a href="guides/en.md#guide-en">Guide</a><img src="assets/image%20(new).svg" />\n',
    );
    expect(checkPublicDocs(root).issues).toEqual([]);
    await put(root, "docs/assets.md", "![Missing](assets/missing.svg)\n");
    expect(checkPublicDocs(root).issues).toEqual([
      expect.objectContaining({ code: "missing-target", file: "docs/assets.md" }),
    ]);
  });

  it("checks a local image nested inside a clickable badge", async () => {
    const root = await fixture();
    await put(root, "docs/badge.md", "[![Badge](missing.svg)](guides/en.md)\n");
    expect(checkPublicDocs(root).issues).toEqual([
      expect.objectContaining({ code: "missing-target", file: "docs/badge.md" }),
    ]);
  });

  it("keeps checking later links after an unmatched literal opening bracket", async () => {
    const root = await fixture();
    await put(
      root,
      "docs/literal-bracket.md",
      "Literal [ is ordinary prose.\n\n[Broken](missing.md)\n",
    );
    expect(checkPublicDocs(root).issues).toEqual([
      expect.objectContaining({ code: "missing-target", file: "docs/literal-bracket.md", line: 3 }),
    ]);
  });

  it.each([
    ["img", "src", '"', "'"],
    ["img", "src", "'", '"'],
    ["a", "href", '"', "'"],
    ["a", "href", "'", '"'],
    ["source", "src", '"', "'"],
    ["source", "src", "'", '"'],
  ])(
    "parses %s attributes with quoted > and ignores faux attributes (%s, %s)",
    async (tag, attribute, quote, otherQuote) => {
      const root = await fixture();
      await put(root, "docs/asset&copy.svg", "<svg />");
      await put(
        root,
        "docs/html-safe.md",
        `<${tag} alt=${quote}literal src=${otherQuote}fake.svg${otherQuote} href=${otherQuote}fake.md${otherQuote} > character${quote} ${attribute}=${quote}asset&amp;copy.svg${quote}>\n<${tag} ${attribute}=${quote}asset&amp;copy.svg${quote} title=${quote}reordered > attributes${quote}>\n`,
      );
      expect(checkPublicDocs(root).issues).toEqual([]);
      await put(
        root,
        "docs/html-broken.md",
        `<${tag} title=${quote}literal > character${quote} ${attribute}=${quote}missing.svg${quote}>\n`,
      );
      expect(checkPublicDocs(root).issues).toEqual([
        expect.objectContaining({ code: "missing-target", file: "docs/html-broken.md" }),
      ]);
    },
  );

  it("checks Unicode and duplicate heading anchors, setext headings, code labels, and explicit IDs", async () => {
    const root = await fixture();
    const headings =
      '# Café 世界 हिन्दी `Token`\n\n## Repeat\n\n## Repeat\n\n## Repeat-1\n\nSetext heading\n---\n\n<a id="custom"></a>\n';
    expect([...markdownAnchors(headings)]).toEqual([
      "café-世界-हिन्दी-token",
      "repeat",
      "repeat-1",
      "repeat-1-1",
      "setext-heading",
      "custom",
    ]);
    await put(root, "docs/headings.md", headings);
    await put(
      root,
      "docs/anchors.md",
      "[Unicode](headings.md#caf%C3%A9-%E4%B8%96%E7%95%8C-%E0%A4%B9%E0%A4%BF%E0%A4%A8%E0%A5%8D%E0%A4%A6%E0%A5%80-token)\n[Second](headings.md#repeat-1)\n[Collision](headings.md#repeat-1-1)\n[Setext](headings.md#setext-heading)\n[Custom](headings.md#custom)\n",
    );
    expect(checkPublicDocs(root).issues).toEqual([]);
    await put(root, "docs/wrong.md", "[Wrong](headings.md#does-not-exist)\n");
    expect(checkPublicDocs(root).issues).toEqual([
      expect.objectContaining({ code: "anchor", file: "docs/wrong.md" }),
    ]);
  });

  it.each([
    ["native_auth", "native_auth"],
    ["`native_auth`", "native_auth"],
    ["_", "_"],
    ["foo_bar_baz", "foo_bar_baz"],
    ["_foo_bar_baz_", "foo_bar_baz"],
    ["__native_auth__", "native_auth"],
    ["`_native_auth_`", "_native_auth_"],
    ["``_native`_auth_``", "_native_auth_"],
    ["native\\_auth", "native_auth"],
    ["\\_native_auth\\_", "_native_auth_"],
    ["_a_\\_b", "a_b"],
    ["_a_`b`", "ab"],
    ["__`native_auth`__", "native_auth"],
    ["__native\\_auth__", "native_auth"],
    ["_foo__", "foo_"],
    ["__foo_", "_foo"],
    ["___native_auth___", "native_auth"],
    ["_пристаням_стремятся", "_пристаням_стремятся"],
    ["_ foo_", "_-foo_"],
    ["_foo bar _", "_foo-bar-_"],
  ])("preserves literal underscores and strips paired emphasis in heading %s", (heading, slug) => {
    expect([...markdownAnchors(`# ${heading}\n`)]).toEqual([slug]);
  });

  it("uses underscore anchors for real links, duplicate headings, and setext but not fenced examples", async () => {
    const root = await fixture();
    const headings =
      "# native_auth\n\n# `native_auth`\n\n__native_auth__\n---\n\n```markdown\n# native_auth\n```\n\n~~~markdown\n# _foo__\n~~~\n";
    expect([...markdownAnchors(headings)]).toEqual([
      "native_auth",
      "native_auth-1",
      "native_auth-2",
    ]);
    await put(root, "docs/underscores.md", headings);
    await put(
      root,
      "docs/underscore-links.md",
      "[Plain](underscores.md#native_auth)\n[Code duplicate](underscores.md#native_auth-1)\n[Setext duplicate](underscores.md#native_auth-2)\n",
    );
    expect(checkPublicDocs(root).issues).toEqual([]);
    await put(root, "docs/wrong-underscore.md", "[Wrong](underscores.md#nativeauth)\n");
    expect(checkPublicDocs(root).issues).toEqual([
      expect.objectContaining({ code: "anchor", file: "docs/wrong-underscore.md" }),
    ]);
  });

  it("resolves full, collapsed, shortcut, image, and case-insensitive reference links", async () => {
    const root = await fixture();
    await put(
      root,
      "docs/reference.md",
      '[Full][GUIDE]\n[Guide][]\n[guide]\n![Image][image]\n\n[guide]: guides/en.md#guide-en "A title"\n[image]: <asset.svg>\n',
    );
    await put(root, "docs/asset.svg", "<svg />");
    expect(checkPublicDocs(root).issues).toEqual([]);
    await put(root, "docs/undefined.md", "[Broken][undefined]\n");
    expect(checkPublicDocs(root).issues).toEqual([
      expect.objectContaining({
        code: "markdown-link",
        file: "docs/undefined.md",
        message: "Undefined reference link: undefined.",
      }),
    ]);
  });

  it("ignores fenced and inline code examples but checks links around code labels", async () => {
    const root = await fixture();
    await put(
      root,
      "docs/examples.md",
      '~~~md\n[Missing](missing.md)\n[Internal](internal/plan.md)\n~~~\n\n```md\n<img src="missing.svg">\n```\n\n`[Missing](missing.md)` and ``[Also missing](no.md)``\n\n[`Guide`](guides/en.md#guide-en)\n',
    );
    expect(checkPublicDocs(root).issues).toEqual([]);
  });

  it("excludes generated and local-only trees without excluding new public folders", async () => {
    const root = await fixture();
    for (const file of [
      "docs/internal/plan.md",
      "node_modules/readme.md",
      "apps/desktop/build/readme.md",
      "packages/core/dist/readme.md",
      "release/readme.md",
      "coverage/readme.md",
      "development-runtime/readme.md",
      "temp/readme.md",
      ".codex/readme.md",
      ".agents/readme.md",
    ])
      await put(root, file, "[Missing](missing.md)\n");
    expect(checkPublicDocs(root).files).toHaveLength(20);
    expect(checkPublicDocs(root).issues).toEqual([]);
  });

  it("rejects private links and prose, including encoded and normalized private paths", async () => {
    const root = await fixture();
    await put(root, "docs/internal/plan.md", "# Secret\n");
    await put(
      root,
      "docs/private-links.md",
      "[Internal](%69nternal/plan.md)\n[Normalized](../docs/internal/plan.md)\n[Absolute](file:///Users/someone/plan.md)\n",
    );
    await put(root, "docs/prose.md", "See docs/internal/production-release-plan.md for details.\n");
    const report = checkPublicDocs(root);
    expect(report.issues.filter((issue) => issue.code === "private-link")).toHaveLength(3);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ file: "docs/prose.md", code: "private-reference" }),
    );
    expect(report.files).not.toContain("docs/internal/plan.md");
  });

  it.each(["bad%ZZ.md", "bad%E0%A4.md", "guide.md#bad%", "bad%00.md"])(
    "rejects malformed or unsafe encoded href %s",
    async (href) => {
      const root = await fixture();
      await put(root, "docs/encoded.md", `[Link](${href})\n`);
      expect(checkPublicDocs(root).issues).toContainEqual(
        expect.objectContaining({
          file: "docs/encoded.md",
          code: href.includes("%00") ? "private-link" : "encoding",
        }),
      );
    },
  );

  it("allows exactly the GitHub release route and fixed tokens only in their template", async () => {
    const root = await fixture();
    await put(
      root,
      "docs/release-notes-template.md",
      "# Release ${version}\n${summary}\n[Download](${macosArm64Url})\n[Docs](${documentationUrl})\n",
    );
    await put(root, "docs/release.md", "[Latest](../../releases/latest)\n");
    await put(root, "SECURITY.md", "[Private report](../../security/advisories/new)\n");
    expect(checkPublicDocs(root).issues).toEqual([]);
    await put(
      root,
      "docs/bad-release.md",
      "[Escape](../../releases/latest/extra)\n[Encoded escape](%2e%2e/%2e%2e/releases/latest)\n[Other route](../../issues/new)\n[Security suffix](../../security/advisories/new/extra)\n[Token](${documentationUrl})\n",
    );
    await put(root, "docs/release-notes-template.md", "[Unknown](${arbitraryUrl})\n");
    const codes = checkPublicDocs(root).issues.map((issue) => issue.code);
    expect(codes.filter((code) => code === "escape")).toHaveLength(4);
    expect(codes.filter((code) => code === "template-link")).toHaveLength(2);
    expect(codes.filter((code) => code === "template-token")).toHaveLength(2);
  });

  it("rejects escaping local paths, absolute paths, unsafe schemes, and outside symlinks", async () => {
    const root = await fixture();
    const outside = await mkdtemp(path.join(os.tmpdir(), "codex-public-docs-outside-"));
    temporaryRoots.push(outside);
    await put(outside, "guide.md", "# Outside\n");
    await symlink(path.join(outside, "guide.md"), path.join(root, "outside.md"));
    await put(
      root,
      "docs/unsafe.md",
      "[Escape](../../outside.md)\n[Absolute](/etc/hosts)\n[Script](javascript:alert(1))\n[Symlink](../outside.md)\n",
    );
    const report = checkPublicDocs(root);
    expect(report.issues.map((issue) => issue.code).sort()).toEqual([
      "absolute-link",
      "discovery",
      "escape",
      "scheme",
      "symlink",
    ]);
    expect(report.files).not.toContain("outside.md");
  });

  it("fails the language matrix for a missing guide, mismatched guide, or incomplete switcher", async () => {
    const root = await fixture();
    await rm(path.join(root, "docs/guides/ko.md"));
    const readme = await readFile(path.join(root, "docs/readme/ru.md"), "utf8");
    await put(
      root,
      "docs/readme/ru.md",
      readme
        .replace("../guides/ru.md", "../guides/en.md")
        .replace("[docs/readme/fr.md](fr.md)", ""),
    );
    const guide = await readFile(path.join(root, "docs/guides/ja.md"), "utf8");
    await put(
      root,
      "docs/guides/ja.md",
      guide.replace("[Guide](ru.md)", "").replace("[README](../readme/de.md)", ""),
    );
    const report = checkPublicDocs(root);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "language-file", file: "docs/guides/ko.md" }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "language-guide", file: "docs/readme/ru.md" }),
    );
    expect(
      report.issues.some(
        (issue) =>
          issue.code === "language-switcher" &&
          issue.file === "docs/readme/ru.md" &&
          issue.message.includes("docs/readme/fr.md"),
      ),
    ).toBe(true);
    expect(
      report.issues
        .filter((issue) => issue.code === "language-switcher" && issue.file === "docs/guides/ja.md")
        .map((issue) => issue.message),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("docs/readme/de.md"),
        expect.stringContaining("docs/guides/ru.md"),
      ]),
    );
  });

  it("does not mistake unused reference definitions or images for language navigation", async () => {
    const root = await fixture();
    const readme = await readFile(path.join(root, "docs/readme/ru.md"), "utf8");
    await put(
      root,
      "docs/readme/ru.md",
      readme.replace(
        "[Full guide](../guides/ru.md)",
        "![Guide](../guides/ru.md)\n[unused]: ../guides/ru.md",
      ),
    );
    expect(checkPublicDocs(root).issues).toContainEqual(
      expect.objectContaining({ code: "language-guide", file: "docs/readme/ru.md" }),
    );
  });

  it("validates a regular README when a link uses a directory heading", async () => {
    const root = await fixture();
    await put(root, "docs/directory/README.md", "# Directory guide\n");
    await put(root, "docs/directory-link.md", "[Guide](directory#directory-guide)\n");
    expect(checkPublicDocs(root).issues).toEqual([]);
    const cli = spawnSync(process.execPath, [script, "--root", root], { encoding: "utf8" });
    expect(cli.status).toBe(0);
  });

  it("rejects an implicit directory README resolving into private state before reading anchors", async () => {
    const root = await fixture();
    await put(root, "docs/internal/secret.md", "# Secret\n");
    await mkdir(path.join(root, "docs/directory"));
    await symlink(
      path.join(root, "docs/internal/secret.md"),
      path.join(root, "docs/directory/README.md"),
    );
    await put(root, "docs/directory-link.md", "[Secret](directory#secret)\n");
    expect(checkPublicDocs(root).issues).toContainEqual(
      expect.objectContaining({ code: "private-link", file: "docs/directory-link.md" }),
    );
    const cli = spawnSync(process.execPath, [script, "--root", root], { encoding: "utf8" });
    expect(cli.status).toBe(1);
  });

  it("rejects an implicit directory README resolving outside the repository", async () => {
    const root = await fixture();
    const outside = await mkdtemp(path.join(os.tmpdir(), "codex-public-docs-outside-"));
    temporaryRoots.push(outside);
    await put(outside, "README.md", "# Outside\n");
    await mkdir(path.join(root, "docs/directory"));
    await symlink(path.join(outside, "README.md"), path.join(root, "docs/directory/README.md"));
    await put(root, "docs/directory-link.md", "[Outside](directory#outside)\n");
    expect(checkPublicDocs(root).issues).toContainEqual(
      expect.objectContaining({ code: "symlink", file: "docs/directory-link.md" }),
    );
    const cli = spawnSync(process.execPath, [script, "--root", root], { encoding: "utf8" });
    expect(cli.status).toBe(1);
  });

  it("rejects a directory instead of a regular implicit README file with CLI exit one", async () => {
    const root = await fixture();
    await mkdir(path.join(root, "docs/directory/README.md"), { recursive: true });
    await put(root, "docs/directory-link.md", "[Nonregular](directory#anything)\n");
    expect(checkPublicDocs(root).issues).toContainEqual(
      expect.objectContaining({ code: "missing-target", file: "docs/directory-link.md" }),
    );
    const cli = spawnSync(process.execPath, [script, "--root", root], { encoding: "utf8" });
    expect(cli.status).toBe(1);
  });

  it("returns a closed failure for an unavailable root and CLI usage errors", async () => {
    const root = await fixture();
    expect(checkPublicDocs(path.join(root, "missing")).issues).toEqual([
      expect.objectContaining({ code: "root" }),
    ]);
    const success = spawnSync(process.execPath, [script, "--root", root, "--json"], {
      encoding: "utf8",
    });
    expect(success.status).toBe(0);
    expect(success.stdout).toContain('"issues": []');
    const misuse = spawnSync(process.execPath, [script, "--skip-links"], { encoding: "utf8" });
    expect(misuse.status).toBe(2);
    expect(misuse.stderr).toContain("Usage:");
    await put(root, "docs/broken.md", "[Broken](missing.md)\n");
    const failure = spawnSync(process.execPath, [script, "--root", root], { encoding: "utf8" });
    expect(failure.status).toBe(1);
    expect(failure.stderr).toContain("docs/broken.md:1: missing-target");
  });
});
