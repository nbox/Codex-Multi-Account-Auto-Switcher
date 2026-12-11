import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {{code: string, file: string, line: number, message: string}} DocIssue */
/** @typedef {{href: string, line: number, kind: string}} MarkdownLink */
/** @typedef {{files: string[], issues: DocIssue[]}} DocsReport */

export const REQUIRED_LANGUAGES = Object.freeze([
  "en",
  "ru",
  "zh-Hans",
  "es",
  "de",
  "fr",
  "pt-BR",
  "hi",
  "ja",
  "ko",
]);

// These directories hold dependencies, generated output, or local-only state, not public docs.
const excludedDirectories = new Set([
  ".git",
  ".agents",
  ".aws",
  ".codex",
  ".cache",
  ".pnpm-store",
  "node_modules",
  "dist",
  "out",
  "coverage",
  "development-runtime",
  "playwright-report",
  "test-results",
  "temp",
]);
const excludedRootDirectories = new Set(["release", "temp", "out", "coverage"]);
const githubRepositoryRoutes = new Set(["../../releases/latest", "../../security/advisories/new"]);
const templateFile = "docs/release-notes-template.md";
const templateTokens = new Set([
  "releaseMarker",
  "version",
  "summary",
  "macosArm64Url",
  "macosX64Url",
  "windowsX64Url",
  "checksumsUrl",
  "sourceUrl",
  "ffmpegSourceUrl",
  "documentationUrl",
  "homebrewInstructionsUrl",
  "changes",
]);
const templateLinkTokens = new Set([
  "${macosArm64Url}",
  "${macosX64Url}",
  "${windowsX64Url}",
  "${checksumsUrl}",
  "${sourceUrl}",
  "${ffmpegSourceUrl}",
  "${documentationUrl}",
  "${homebrewInstructionsUrl}",
]);
const privateReference =
  /(?:\bdocs[\\/]internal(?:[\\/]|\b)|(?:^|[\s/(])\.(?:agents|aws|codex)(?:[\\/]|\b)|(?:\/Users\/|\/private\/|\/var\/folders\/|\/home\/[^\s/]+\/|[A-Z]:[\\/]Users[\\/])|\b(?:release-readiness-checklist\.md|release-hardening-plan-[\d-]+\.md|cross-account-token-usage-design\.md))/imu;
const privatePath =
  /(?:^|\/)(?:\.git|\.agents|\.aws|\.codex|node_modules|development-runtime)(?:\/|$)|(?:^|\/)docs\/internal(?:\/|$)/iu;

function portable(file) {
  return file.split(path.sep).join("/");
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}

function lineAt(text, offset) {
  return text.slice(0, offset).split("\n").length;
}

function escaped(text, index) {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function blank(text) {
  return text.replace(/[^\n\r]/gu, " ");
}

function maskFences(markdown) {
  let fence = null;
  return markdown
    .split(/(?<=\n)/u)
    .map((line) => {
      const containerLine = line.replace(/^ {0,3}(?:> ?)+/u, "");
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(containerLine.trimEnd());
      if (fence !== null) {
        if (
          marker !== null &&
          marker[1][0] === fence.character &&
          marker[1].length >= fence.length &&
          marker[2].trim() === ""
        )
          fence = null;
        return blank(line);
      }
      if (marker !== null && (marker[1][0] !== "`" || !marker[2].includes("`"))) {
        fence = { character: marker[1][0], length: marker[1].length };
        return blank(line);
      }
      return line;
    })
    .join("");
}

function maskInlineCode(text) {
  let result = "";
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] !== "`" || escaped(text, cursor)) {
      result += text[cursor++];
      continue;
    }
    let end = cursor;
    while (text[end] === "`") end += 1;
    const delimiter = text.slice(cursor, end);
    let close = text.indexOf(delimiter, end);
    while (close !== -1 && (text[close - 1] === "`" || text[close + delimiter.length] === "`"))
      close = text.indexOf(delimiter, close + delimiter.length);
    if (close === -1) {
      result += delimiter;
      cursor = end;
    } else {
      result += blank(text.slice(cursor, close + delimiter.length));
      cursor = close + delimiter.length;
    }
  }
  return result;
}

function decodeEntities(value) {
  const named = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/giu, (match, entity) => {
    if (!entity.startsWith("#")) return named[entity.toLowerCase()] ?? match;
    const number =
      entity[1].toLowerCase() === "x"
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number)
      : match;
  });
}

function markdownUnescape(value) {
  return decodeEntities(value.replace(/\\([!-/:-@[-`{-~])/gu, "$1"));
}

function referenceKey(value) {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

// Read a Markdown destination without mistaking nested parentheses or optional titles for paths.
function destinationAt(text, start) {
  let cursor = start;
  while (/\s/u.test(text[cursor] ?? "")) cursor += 1;
  if (text[cursor] === "<") {
    const opening = cursor++;
    while (cursor < text.length && !(text[cursor] === ">" && !escaped(text, cursor))) {
      if (text[cursor] === "\n" || text[cursor] === "<") return null;
      cursor += 1;
    }
    if (cursor === text.length) return null;
    return { href: markdownUnescape(text.slice(opening + 1, cursor)), end: cursor + 1 };
  }
  const opening = cursor;
  let depth = 0;
  while (cursor < text.length) {
    const character = text[cursor];
    if (!escaped(text, cursor)) {
      if (/\s/u.test(character)) break;
      if (character === "(") depth += 1;
      if (character === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
    }
    cursor += 1;
  }
  if (depth !== 0) return null;
  return { href: markdownUnescape(text.slice(opening, cursor)), end: cursor };
}

function inlineEnd(text, cursor) {
  while (/\s/u.test(text[cursor] ?? "")) cursor += 1;
  if (text[cursor] === ")") return cursor + 1;
  const quote = text[cursor];
  if (quote !== '"' && quote !== "'" && quote !== "(") return null;
  const closing = quote === "(" ? ")" : quote;
  cursor += 1;
  while (cursor < text.length && !(text[cursor] === closing && !escaped(text, cursor))) cursor += 1;
  if (cursor === text.length) return null;
  cursor += 1;
  while (/\s/u.test(text[cursor] ?? "")) cursor += 1;
  return text[cursor] === ")" ? cursor + 1 : null;
}

/** Extract Markdown, reference-style, and HTML links without evaluating HTML or contacting a URL. */
export function extractMarkdownLinks(markdown) {
  const text = maskInlineCode(maskFences(markdown)).replace(/<!--[\s\S]*?-->/gu, blank);
  const definitions = new Map();
  const definitionRanges = [];
  const links = [];
  const issues = [];
  const definitionPattern = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(.*)$/gmu;
  for (const match of text.matchAll(definitionPattern)) {
    const destination = destinationAt(match[2], 0);
    definitionRanges.push([match.index, match.index + match[0].length]);
    if (destination === null || destination.href === "") {
      issues.push({
        line: lineAt(text, match.index),
        message: "Malformed reference-link destination.",
      });
    } else {
      const key = referenceKey(match[1]);
      if (!definitions.has(key)) definitions.set(key, destination.href);
      links.push({ href: destination.href, line: lineAt(text, match.index), kind: "definition" });
    }
  }
  let cursor = 0;
  while (cursor < text.length) {
    if (
      text[cursor] !== "[" ||
      escaped(text, cursor) ||
      definitionRanges.some(([start, end]) => cursor >= start && cursor < end)
    ) {
      cursor += 1;
      continue;
    }
    const start = cursor++;
    let depth = 1;
    while (cursor < text.length && depth > 0) {
      if (!escaped(text, cursor)) {
        if (text[cursor] === "[") depth += 1;
        if (text[cursor] === "]") depth -= 1;
      }
      cursor += 1;
    }
    if (depth !== 0) {
      // A literal unmatched bracket is valid prose, not the end of link discovery.
      cursor = start + 1;
      continue;
    }
    const label = text.slice(start + 1, cursor - 1);
    const line = lineAt(text, start);
    const kind = text[start - 1] === "!" && !escaped(text, start - 1) ? "image" : "link";
    if (label.includes("[")) {
      const nested = extractMarkdownLinks(label);
      links.push(...nested.links.map((link) => ({ ...link, line: line + link.line - 1 })));
      issues.push(...nested.issues.map((issue) => ({ ...issue, line: line + issue.line - 1 })));
    }
    if (text[cursor] === "(") {
      const destination = destinationAt(text, cursor + 1);
      const end = destination === null ? null : inlineEnd(text, destination.end);
      if (end === null) {
        issues.push({ line, message: "Malformed inline-link destination or title." });
        cursor += 1;
      } else {
        links.push({ href: destination.href, line, kind });
        cursor = end;
      }
    } else if (text[cursor] === "[") {
      const closing = text.indexOf("]", cursor + 1);
      if (closing === -1) {
        issues.push({ line, message: "Unclosed reference-link label." });
      } else {
        const key = referenceKey(text.slice(cursor + 1, closing) || label);
        const href = definitions.get(key);
        if (href === undefined) issues.push({ line, message: `Undefined reference link: ${key}.` });
        else links.push({ href, line, kind });
        cursor = closing + 1;
      }
    } else {
      const href = definitions.get(referenceKey(label));
      if (href !== undefined) links.push({ href, line, kind });
    }
  }
  // Consume quoted attribute values as a whole so > and faux href/src text remain data.
  for (const tag of text.matchAll(/<(?:a|img|source)\b(?:"[^"]*"|'[^']*'|[^'">])*>/giu)) {
    for (const attribute of tag[0].matchAll(
      /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu,
    )) {
      const name = attribute[1].toLowerCase();
      const value = attribute[2] ?? attribute[3] ?? attribute[4];
      if ((name !== "href" && name !== "src") || value === undefined) continue;
      links.push({
        href: decodeEntities(value),
        line: lineAt(text, tag.index),
        kind: name === "src" ? "image" : "html",
      });
    }
  }
  for (const match of text.matchAll(/<(https?:\/\/[^<>\s]+|mailto:[^<>\s]+)>/giu))
    links.push({
      href: decodeEntities(match[1]),
      line: lineAt(text, match.index),
      kind: "autolink",
    });
  return { links, issues };
}

function stripUnderscoreEmphasis(text) {
  const openings = [];
  const removed = new Set();
  for (const match of text.matchAll(/_+/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    const before = text[start - 1] ?? " ";
    const after = text[end] ?? " ";
    const beforeSpace = /\s/u.test(before);
    const afterSpace = /\s/u.test(after);
    const beforePunctuation = /[\p{P}\p{S}]/u.test(before);
    const afterPunctuation = /[\p{P}\p{S}]/u.test(after);
    const left = !afterSpace && (!afterPunctuation || beforeSpace || beforePunctuation);
    const right = !beforeSpace && (!beforePunctuation || afterSpace || afterPunctuation);
    const run = {
      start,
      end,
      length: match[0].length,
      remaining: match[0].length,
      canOpen: left && (!right || beforePunctuation),
      canClose: right && (!left || afterPunctuation),
    };
    while (run.canClose && run.remaining > 0) {
      const openingIndex = openings.findLastIndex(
        (opening) =>
          opening.remaining > 0 &&
          !(
            (opening.canClose || run.canOpen) &&
            (opening.length + run.length) % 3 === 0 &&
            (opening.length % 3 !== 0 || run.length % 3 !== 0)
          ),
      );
      if (openingIndex === -1) break;
      const opening = openings[openingIndex];
      const count = opening.remaining >= 2 && run.remaining >= 2 ? 2 : 1;
      for (let index = 0; index < count; index += 1) {
        removed.add(opening.end - 1 - index);
        removed.add(run.start + index);
      }
      opening.end -= count;
      opening.remaining -= count;
      run.start += count;
      run.remaining -= count;
      openings.splice(openingIndex + (opening.remaining > 0 ? 1 : 0));
    }
    if (run.canOpen && run.remaining > 0) openings.push(run);
  }
  return text
    .split("")
    .filter((_character, index) => !removed.has(index))
    .join("");
}

// Protect code spans and escaped punctuation before handling the heading's inline markup.
// This is a small heading-text subset, not a replacement for a complete GFM renderer.
function headingText(heading) {
  // Like the original backtick/backslash delimiters, token boundaries count as punctuation.
  let marker = "\u00A7";
  while (heading.includes(marker)) marker += "\u00A7";
  const literals = [];
  function protect(value) {
    literals.push(value);
    return `${marker}${literals.length - 1}${marker}`;
  }
  let protectedHeading = "";
  let cursor = 0;
  while (cursor < heading.length) {
    if (heading[cursor] === "\\" && /[!-/:-@[-`{-~]/u.test(heading[cursor + 1] ?? "")) {
      protectedHeading += protect(heading[cursor + 1]);
      cursor += 2;
      continue;
    }
    if (heading[cursor] === "`") {
      let end = cursor;
      while (heading[end] === "`") end += 1;
      const delimiter = heading.slice(cursor, end);
      let close = heading.indexOf(delimiter, end);
      while (
        close !== -1 &&
        (heading[close - 1] === "`" || heading[close + delimiter.length] === "`")
      )
        close = heading.indexOf(delimiter, close + delimiter.length);
      if (close !== -1) {
        protectedHeading += protect(heading.slice(end, close));
        cursor = close + delimiter.length;
        continue;
      }
    }
    protectedHeading += heading[cursor++];
  }
  const plain = stripUnderscoreEmphasis(
    protectedHeading
      .replace(/<[^>]*>/gu, "")
      .replace(/!?(?:\[([^\]]*)\])(?:\([^)]*\)|\[[^\]]*\])/gu, "$1"),
  ).replace(/[`*~]/gu, "");
  return plain.replace(
    new RegExp(`${marker}(\\d+)${marker}`, "gu"),
    (_match, index) => literals[Number(index)],
  );
}

/** GitHub-style Unicode heading slugs, including globally disambiguated duplicate headings. */
export function markdownAnchors(markdown) {
  const text = maskFences(markdown).replace(/<!--[\s\S]*?-->/gu, blank);
  const anchors = new Set();
  const usedHeadings = new Set();
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const atx = /^ {0,3}#{1,6}(?:\s+|$)(.*)$/u.exec(lines[index]);
    const setext =
      index + 1 < lines.length &&
      /^ {0,3}(?:=+|-+)\s*$/u.test(lines[index + 1]) &&
      lines[index].trim() !== "" &&
      !/^ {0,3}[-*+>]\s/u.test(lines[index]);
    if (atx === null && !setext) continue;
    const heading = headingText(atx === null ? lines[index++] : atx[1].replace(/\s+#+\s*$/u, ""));
    const base = markdownUnescape(heading)
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, "")
      .replace(/\s/gu, "-");
    let slug = base;
    let suffix = 0;
    while (usedHeadings.has(slug)) slug = `${base}-${++suffix}`;
    usedHeadings.add(slug);
    anchors.add(slug);
  }
  for (const match of maskInlineCode(text).matchAll(
    /<[a-z][^>]*\b(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/giu,
  ))
    anchors.add(decodeEntities(match[1] ?? match[2]));
  return anchors;
}

function discover(root, report) {
  const visited = new Set();
  function walk(directory) {
    const resolved = realpathSync(directory);
    if (!inside(root, resolved))
      throw new Error("A public documentation directory resolves outside the repository.");
    if (visited.has(resolved)) return;
    visited.add(resolved);
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      const relative = portable(path.relative(root, file));
      if (
        excludedDirectories.has(entry.name) ||
        (directory === root && excludedRootDirectories.has(entry.name)) ||
        relative === "docs/internal" ||
        relative === "apps/desktop/build"
      )
        continue;
      try {
        const real = realpathSync(file);
        if (!inside(root, real))
          throw new Error("A public documentation entry resolves outside the repository.");
        if (privatePath.test(portable(path.relative(root, real))))
          throw new Error("A public documentation entry resolves to private repository state.");
        const stat = entry.isSymbolicLink() ? statSync(file) : entry;
        if (stat.isDirectory()) walk(file);
        else if (stat.isFile() && /\.md$/iu.test(entry.name)) report.files.push(relative);
      } catch {
        report.issues.push({
          code: "discovery",
          file: relative,
          line: 1,
          message:
            "Cannot safely inspect this public-tree entry (unreadable, broken link, or outside-repository symlink).",
        });
      }
    }
  }
  walk(root);
  report.files.sort();
}

/** @param {string} repositoryRoot @returns {DocsReport} */
export function checkPublicDocs(repositoryRoot) {
  const report = { files: [], issues: [] };
  let root;
  try {
    root = realpathSync(repositoryRoot);
    if (!statSync(root).isDirectory()) throw new Error("Not a directory.");
    discover(root, report);
  } catch {
    report.issues.push({
      code: "root",
      file: ".",
      line: 1,
      message: "The repository root cannot be safely read.",
    });
    return report;
  }
  const contents = new Map();
  const targetsByFile = new Map();
  const anchorCache = new Map();
  function issue(code, file, line, message) {
    report.issues.push({ code, file, line, message });
  }
  for (const file of report.files) {
    try {
      contents.set(file, readFileSync(path.join(root, file), "utf8"));
    } catch {
      issue("read", file, 1, "Cannot read this public Markdown file.");
    }
  }
  for (const [file, markdown] of contents) {
    const visible = maskInlineCode(maskFences(markdown));
    const privateMatch = privateReference.exec(visible);
    if (privateMatch !== null)
      issue(
        "private-reference",
        file,
        lineAt(visible, privateMatch.index),
        "Public prose references an internal plan or private filesystem location.",
      );
    for (const token of visible.matchAll(/\$\{([^}]+)\}/gu)) {
      if (file !== templateFile || !templateTokens.has(token[1]))
        issue(
          "template-token",
          file,
          lineAt(visible, token.index),
          "Unknown template token or token outside the release-notes template.",
        );
    }
    const extracted = extractMarkdownLinks(markdown);
    for (const problem of extracted.issues)
      issue("markdown-link", file, problem.line, problem.message);
    const targets = new Set();
    targetsByFile.set(file, targets);
    for (const link of extracted.links) {
      if (file === templateFile && templateLinkTokens.has(link.href)) continue;
      if (link.href.includes("${")) {
        issue(
          "template-link",
          file,
          link.line,
          "Only the fixed release-template URL tokens may be link destinations.",
        );
        continue;
      }
      let decoded;
      try {
        decoded = decodeURIComponent(link.href);
      } catch {
        issue(
          "encoding",
          file,
          link.line,
          "Malformed percent encoding or invalid UTF-8 in link destination.",
        );
        continue;
      }
      if (
        [...decoded].some(
          (character) =>
            character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || character === "\\",
        ) ||
        privateReference.test(decoded) ||
        privatePath.test(decoded)
      ) {
        issue(
          "private-link",
          file,
          link.line,
          "Link contains a private path, control character, or unsupported path separator.",
        );
        continue;
      }
      const scheme = /^([a-z][a-z\d+.-]*):/iu.exec(decoded);
      if (scheme !== null) {
        if (!/^(?:https?|mailto)$/iu.test(scheme[1]))
          issue(
            "scheme",
            file,
            link.line,
            "Unsupported link scheme; only HTTP(S) and mailto are public destinations.",
          );
        else {
          try {
            const url = new URL(link.href);
            if (
              url.username !== "" ||
              url.password !== "" ||
              (url.protocol !== "mailto:" && url.hostname === "")
            )
              throw new Error("Invalid public URL.");
          } catch {
            issue(
              "url",
              file,
              link.line,
              "Malformed public URL or URL containing embedded credentials.",
            );
          }
        }
        continue;
      }
      // These exact GitHub routes are not local files. Their live availability is not checked.
      if (githubRepositoryRoutes.has(link.href)) continue;
      const hash = link.href.indexOf("#");
      const rawPath = hash === -1 ? link.href : link.href.slice(0, hash);
      const query = rawPath.indexOf("?");
      const targetPath = decodeURIComponent(query === -1 ? rawPath : rawPath.slice(0, query));
      const fragment = hash === -1 ? "" : decodeURIComponent(link.href.slice(hash + 1));
      if (targetPath.startsWith("/") || targetPath.startsWith("~") || path.isAbsolute(targetPath)) {
        issue(
          "absolute-link",
          file,
          link.line,
          "Local links must be repository-relative, not absolute filesystem or host-root routes.",
        );
        continue;
      }
      let target =
        targetPath === ""
          ? path.join(root, file)
          : path.resolve(root, path.dirname(file), targetPath);
      if (!inside(root, target)) {
        issue("escape", file, link.line, "Local link escapes the repository root.");
        continue;
      }
      let relative = portable(path.relative(root, target));
      if (privatePath.test(relative)) {
        issue(
          "private-link",
          file,
          link.line,
          "Local link resolves to private or internal repository state.",
        );
        continue;
      }
      try {
        const real = realpathSync(target);
        if (!inside(root, real)) {
          issue(
            "symlink",
            file,
            link.line,
            "Local link resolves through a symlink outside the repository.",
          );
          continue;
        }
        if (privatePath.test(portable(path.relative(root, real)))) {
          issue(
            "private-link",
            file,
            link.line,
            "Local link resolves through a symlink into private repository state.",
          );
          continue;
        }
        const stat = lstatSync(real);
        if (!stat.isDirectory() && !stat.isFile()) throw new Error("Not a regular target.");
        if (stat.isDirectory() && fragment !== "") {
          target = path.join(target, "README.md");
          relative = portable(path.relative(root, target));
          const readmeReal = realpathSync(target);
          if (!inside(root, readmeReal)) {
            issue(
              "symlink",
              file,
              link.line,
              "Directory README resolves through a symlink outside the repository.",
            );
            continue;
          }
          if (privatePath.test(portable(path.relative(root, readmeReal)))) {
            issue(
              "private-link",
              file,
              link.line,
              "Directory README resolves through a symlink into private repository state.",
            );
            continue;
          }
          if (!lstatSync(readmeReal).isFile())
            throw new Error("Directory README is not a regular file.");
          target = readmeReal;
        }
        if (link.kind !== "definition" && link.kind !== "image") targets.add(relative);
        if (fragment !== "") {
          if (!/\.md$/iu.test(target))
            issue(
              "anchor",
              file,
              link.line,
              "Heading fragments are supported only for local Markdown targets.",
            );
          else {
            if (!anchorCache.has(target))
              anchorCache.set(target, markdownAnchors(readFileSync(target, "utf8")));
            if (!anchorCache.get(target).has(fragment))
              issue("anchor", file, link.line, `Missing Markdown anchor: #${fragment}.`);
          }
        }
      } catch {
        issue(
          "missing-target",
          file,
          link.line,
          "Local link target is missing, unreadable, or not a regular file/directory.",
        );
      }
    }
  }
  const readmes = REQUIRED_LANGUAGES.map((language) =>
    language === "en" ? "README.md" : `docs/readme/${language}.md`,
  );
  const guides = REQUIRED_LANGUAGES.map((language) => `docs/guides/${language}.md`);
  for (let index = 0; index < REQUIRED_LANGUAGES.length; index += 1) {
    const readme = readmes[index];
    const guide = guides[index];
    for (const file of [readme, guide]) {
      if (!contents.has(file))
        issue(
          "language-file",
          file,
          1,
          "Required language entry or guide is missing from the public Markdown tree.",
        );
    }
    if (contents.has(readme) && !targetsByFile.get(readme).has(guide))
      issue("language-guide", readme, 1, `README must link to its own language guide: ${guide}.`);
    for (const source of [readme, guide]) {
      if (!contents.has(source)) continue;
      for (const target of readmes) {
        if (!targetsByFile.get(source).has(target))
          issue(
            "language-switcher",
            source,
            1,
            `Missing README language-switcher destination: ${target}.`,
          );
      }
      if (source === guide) {
        for (const target of guides) {
          if (!targetsByFile.get(source).has(target))
            issue(
              "language-switcher",
              source,
              1,
              `Missing guide language-switcher destination: ${target}.`,
            );
        }
      }
    }
  }
  report.issues.sort((left, right) =>
    left.file < right.file
      ? -1
      : left.file > right.file
        ? 1
        : left.line - right.line ||
          (left.code < right.code ? -1 : left.code > right.code ? 1 : 0) ||
          (left.message < right.message ? -1 : left.message > right.message ? 1 : 0),
  );
  return report;
}

function runCli(arguments_) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let json = false;
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] === "--json" && !json) json = true;
    else if (
      arguments_[index] === "--root" &&
      typeof arguments_[index + 1] === "string" &&
      !arguments_[index + 1].startsWith("--")
    )
      root = path.resolve(arguments_[++index]);
    else throw new Error("Usage: node scripts/check-public-docs.mjs [--root directory] [--json]");
  }
  const report = checkPublicDocs(root);
  if (json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else if (report.issues.length === 0)
    process.stdout.write(
      `Validated ${report.files.length} public Markdown files and ${REQUIRED_LANGUAGES.length} language entries offline.\n`,
    );
  else
    for (const issue of report.issues)
      process.stderr.write(`${issue.file}:${issue.line}: ${issue.code}: ${issue.message}\n`);
  process.exitCode = report.issues.length === 0 ? 0 : 1;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Public documentation check failed unexpectedly."}\n`,
    );
    process.exitCode = 2;
  }
}
