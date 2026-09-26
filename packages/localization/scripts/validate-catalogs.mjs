import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const localesDirectory = path.join(packageDirectory, "src", "locales");
const supportedLocales = ["en", "ru", "zh-Hans", "es", "de", "fr", "pt-BR", "hi", "ja", "ko"];
const namespaces = ["common", "renderer", "main"];
const pluralSuffixPattern = /_(zero|one|two|few|many|other)$/u;
const interpolationPattern = /\{\{\s*([A-Za-z0-9_.-]+)(?:\s*,[^}]*)?\s*\}\}/gu;
const intentionalEnglishLiteralKeys = new Set([
  "common:brand.accessibleName",
  "common:brand.name",
  "common:status.manual",
  "common:status.offline",
  "common:status.online",
  "common:status.standard",
  "main:tray.router",
  "main:tray.routerState.error",
  "main:tray.routerState.stopped",
  "renderer:app.quotaUnavailable",
  "renderer:app.screen.dashboard.title",
  "renderer:diagnostics.loopbackAddress",
  "renderer:integration.cli",
  "renderer:integration.router",
  "renderer:accounts.issueHttpStatus",
  "renderer:accounts.imported.sourceCodex",
  // Narrow unit symbols legitimately coincide in several Latin-script locales.
  "renderer:quota.resetCompact.days",
  "renderer:quota.resetCompact.hours",
  "renderer:quota.resetCompact.minutes",
  "renderer:quota.title",
  "renderer:settings.httpWebSocket",
  "renderer:settings.mode",
  "renderer:settings.notificationsTitle",
  "renderer:settings.port",
  "renderer:settings.usageHistoryLimitOption",
  "renderer:settings.updatesTitle",
  "renderer:storage.backupCountAndSize",
  "renderer:usage.date",
  "renderer:usage.reasoningTokens",
  "renderer:usage.tokens",
]);
const countNeutralKeys = new Set([
  "main:notifications.quotaResetBody",
  "renderer:quota.resetsHours",
  "renderer:quota.resetsMinutes",
  "renderer:quota.resetCreditMoreWithoutDates",
  "renderer:storage.backupCountAndSize",
  "renderer:storage.selected",
  "renderer:settings.usageHistoryLimitOption",
  "renderer:usage.cachedTokens",
  "renderer:usage.reasoningTokens",
  "renderer:accounts.credentialImportSucceeded",
  "renderer:accounts.credentialImportConflict",
  "main:dialogs.credentialReplacementMessage",
]);
const latinWordRestrictedLocales = new Set(["hi", "ja", "ko", "ru", "zh-Hans"]);
const intentionalLatinWords = new Set([
  "Auto-Switcher",
  "CLI",
  "ChatGPT",
  "Code",
  "Codex",
  "Desktop",
  "Guardian",
  "HTTP",
  "ID",
  "JSON",
  "MiB",
  "Multi-Account",
  "OpenAI",
  "Responses",
  "SQLite",
  "Switcher",
  "TOML",
  "Token",
  "UTC",
  "VS",
  "WebSocket",
  "Windows",
  "corepack",
  "dev",
  "macOS",
  "pnpm",
  "OAuth",
  "OAuth-",
  "Sub2API",
  "auth",
  "json",
  "Refresh",
  "Refresh-",
]);
const intentionalLatinWordsByKey = new Map([
  ["main:dialogs.keychainRecoverySteps", new Set(["Safe", "Storage"])],
  ["main:dialogs.keychainOpenFailed", new Set(["Safe", "Storage"])],
  [
    "renderer:integration.mode.windowsFileCredentialStoreRequired",
    new Set(["auth", "json", "Codex", "config", "toml", "cli", "credentials", "file", "store"]),
  ],
]);
const noIntentionalLatinWords = new Set();

const errors = [];

function tokenizeJson(source, filePath) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (/\s/u.test(character)) {
      index += 1;
      continue;
    }
    if ("{}[]:,".includes(character)) {
      tokens.push({ kind: character, offset: index });
      index += 1;
      continue;
    }
    if (character === '"') {
      const start = index;
      index += 1;
      let escaped = false;
      while (index < source.length) {
        const next = source[index];
        if (!escaped && next === '"') {
          index += 1;
          break;
        }
        if (!escaped && next === "\\") {
          escaped = true;
        } else {
          escaped = false;
        }
        index += 1;
      }
      const raw = source.slice(start, index);
      try {
        tokens.push({ kind: "string", value: JSON.parse(raw), offset: start });
      } catch {
        errors.push(`${filePath}: invalid JSON string at offset ${start}`);
        return [];
      }
      continue;
    }
    const start = index;
    while (
      index < source.length &&
      !/\s/u.test(source[index]) &&
      !'{}[]:,"'.includes(source[index])
    ) {
      index += 1;
    }
    tokens.push({ kind: "primitive", offset: start });
  }
  return tokens;
}

function findDuplicateJsonKeys(source, filePath) {
  const tokens = tokenizeJson(source, filePath);
  let cursor = 0;

  function parseValue(location) {
    const token = tokens[cursor];
    if (token === undefined) return;
    if (token.kind === "{") {
      cursor += 1;
      const keys = new Set();
      while (tokens[cursor]?.kind !== "}" && tokens[cursor] !== undefined) {
        const keyToken = tokens[cursor];
        if (keyToken?.kind !== "string") return;
        const key = keyToken.value;
        const keyLocation = location === "" ? key : `${location}.${key}`;
        if (keys.has(key)) {
          errors.push(`${filePath}: duplicate key "${keyLocation}"`);
        }
        keys.add(key);
        cursor += 1;
        if (tokens[cursor]?.kind !== ":") return;
        cursor += 1;
        parseValue(keyLocation);
        if (tokens[cursor]?.kind === ",") cursor += 1;
      }
      if (tokens[cursor]?.kind === "}") cursor += 1;
      return;
    }
    if (token.kind === "[") {
      cursor += 1;
      let itemIndex = 0;
      while (tokens[cursor]?.kind !== "]" && tokens[cursor] !== undefined) {
        parseValue(`${location}[${itemIndex}]`);
        itemIndex += 1;
        if (tokens[cursor]?.kind === ",") cursor += 1;
      }
      if (tokens[cursor]?.kind === "]") cursor += 1;
      return;
    }
    cursor += 1;
  }

  parseValue("");
}

function flattenCatalog(value, filePath, prefix = "", result = new Map()) {
  if (typeof value === "string") {
    if (value.trim() === "") errors.push(`${filePath}: blank translation at "${prefix}"`);
    result.set(prefix, value);
    return result;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    errors.push(`${filePath}: translation "${prefix}" must be a string or object`);
    return result;
  }
  if (Object.keys(value).length === 0) {
    errors.push(`${filePath}: translation object "${prefix}" must not be empty`);
    return result;
  }
  for (const [key, child] of Object.entries(value)) {
    flattenCatalog(child, filePath, prefix === "" ? key : `${prefix}.${key}`, result);
  }
  return result;
}

function readCatalog(locale, namespace) {
  const filePath = path.join(localesDirectory, locale, `${namespace}.json`);
  let source;
  try {
    source = readFileSync(filePath, "utf8");
  } catch (error) {
    errors.push(`${filePath}: cannot read catalog (${String(error)})`);
    return new Map();
  }
  findDuplicateJsonKeys(source, filePath);
  try {
    return flattenCatalog(JSON.parse(source), filePath);
  } catch (error) {
    errors.push(`${filePath}: invalid JSON (${String(error)})`);
    return new Map();
  }
}

function interpolationVariables(value) {
  return [...value.matchAll(interpolationPattern)].map((match) => match[1]).sort();
}

function sameItems(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function unexpectedLatinWords(value, keyAllowlist = noIntentionalLatinWords) {
  const withoutInterpolation = value.replace(interpolationPattern, "");
  return [
    ...new Set(
      [...withoutInterpolation.matchAll(/[A-Za-z][A-Za-z0-9+-]{1,}/gu)]
        .map((match) => match[0])
        .filter((word) => !intentionalLatinWords.has(word) && !keyAllowlist.has(word)),
    ),
  ].sort();
}

function modelCatalog(flatCatalog, locale, namespace) {
  const model = new Map();
  for (const [key, value] of flatCatalog) {
    const suffixMatch = key.match(pluralSuffixPattern);
    const logicalKey = suffixMatch === null ? key : key.slice(0, -suffixMatch[0].length);
    const category = suffixMatch?.[1] ?? null;
    const current = model.get(logicalKey);
    if (current === undefined) {
      model.set(
        logicalKey,
        category === null
          ? { kind: "simple", value }
          : { kind: "plural", variants: new Map([[category, value]]) },
      );
      continue;
    }
    if (current.kind === "simple" || category === null) {
      errors.push(
        `${locale}/${namespace}: "${logicalKey}" mixes a plain translation with plural variants`,
      );
      continue;
    }
    current.variants.set(category, value);
  }
  return model;
}

const directoryLocales = readdirSync(localesDirectory, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const expectedLocales = [...supportedLocales].sort();
if (!sameItems(directoryLocales, expectedLocales)) {
  errors.push(
    `locale directories differ: expected ${expectedLocales.join(", ")}, received ${directoryLocales.join(", ")}`,
  );
}

for (const namespace of namespaces) {
  const englishFlat = readCatalog("en", namespace);
  const englishModel = modelCatalog(englishFlat, "en", namespace);
  for (const allowlistedKey of intentionalEnglishLiteralKeys) {
    if (
      allowlistedKey.startsWith(`${namespace}:`) &&
      !englishModel.has(allowlistedKey.slice(namespace.length + 1))
    ) {
      errors.push(`intentional English literal allowlist contains stale key "${allowlistedKey}"`);
    }
  }
  for (const countNeutralKey of countNeutralKeys) {
    if (
      countNeutralKey.startsWith(`${namespace}:`) &&
      !englishModel.has(countNeutralKey.slice(namespace.length + 1))
    ) {
      errors.push(`count-neutral allowlist contains stale key "${countNeutralKey}"`);
    }
  }
  for (const [logicalKey, entry] of englishModel) {
    if (
      entry.kind === "simple" &&
      interpolationVariables(entry.value).some(
        (variable) => variable === "count" || variable === "formattedCount",
      ) &&
      !countNeutralKeys.has(`${namespace}:${logicalKey}`)
    ) {
      errors.push(
        `en/${namespace}: count-bearing translation "${logicalKey}" must define locale plural variants or be explicitly count-neutral`,
      );
    }
  }

  for (const locale of supportedLocales) {
    const flat = locale === "en" ? englishFlat : readCatalog(locale, namespace);
    const model = locale === "en" ? englishModel : modelCatalog(flat, locale, namespace);
    if (latinWordRestrictedLocales.has(locale)) {
      for (const [key, value] of flat) {
        const unexpectedWords = unexpectedLatinWords(
          value,
          intentionalLatinWordsByKey.get(`${namespace}:${key}`),
        );
        if (unexpectedWords.length > 0) {
          errors.push(
            `${locale}/${namespace}: unexpected Latin words at "${key}": [${unexpectedWords.join(", ")}]`,
          );
        }
      }
    }
    const englishKeys = [...englishModel.keys()].sort();
    const localeKeys = [...model.keys()].sort();
    if (!sameItems(englishKeys, localeKeys)) {
      const missing = englishKeys.filter((key) => !model.has(key));
      const extra = localeKeys.filter((key) => !englishModel.has(key));
      errors.push(
        `${locale}/${namespace}: logical key mismatch; missing [${missing.join(", ")}], extra [${extra.join(", ")}]`,
      );
    }

    for (const [logicalKey, englishEntry] of englishModel) {
      const localizedEntry = model.get(logicalKey);
      if (localizedEntry === undefined || localizedEntry.kind !== englishEntry.kind) {
        if (localizedEntry !== undefined) {
          errors.push(`${locale}/${namespace}: incompatible key kind at "${logicalKey}"`);
        }
        continue;
      }

      if (englishEntry.kind === "simple" && localizedEntry.kind === "simple") {
        const expectedVariables = interpolationVariables(englishEntry.value);
        const actualVariables = interpolationVariables(localizedEntry.value);
        if (!sameItems(expectedVariables, actualVariables)) {
          errors.push(
            `${locale}/${namespace}: interpolation mismatch at "${logicalKey}"; expected [${expectedVariables.join(", ")}], received [${actualVariables.join(", ")}]`,
          );
        }
        if (
          locale !== "en" &&
          localizedEntry.value === englishEntry.value &&
          !intentionalEnglishLiteralKeys.has(`${namespace}:${logicalKey}`)
        ) {
          errors.push(
            `${locale}/${namespace}: untranslated English value at "${logicalKey}" is not allowlisted`,
          );
        }
        continue;
      }

      if (englishEntry.kind === "plural" && localizedEntry.kind === "plural") {
        const expectedCategories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
        const actualCategories = [...localizedEntry.variants.keys()].sort();
        if (!sameItems([...expectedCategories].sort(), actualCategories)) {
          errors.push(
            `${locale}/${namespace}: plural variants for "${logicalKey}" must be [${expectedCategories.join(", ")}], received [${actualCategories.join(", ")}]`,
          );
        }
        const englishVariables = new Set(
          [...englishEntry.variants.values()].flatMap(interpolationVariables),
        );
        const expectedVariables = [...englishVariables].sort();
        for (const [category, value] of localizedEntry.variants) {
          const actualVariables = interpolationVariables(value);
          if (!sameItems(expectedVariables, actualVariables)) {
            errors.push(
              `${locale}/${namespace}: interpolation mismatch at "${logicalKey}_${category}"; expected [${expectedVariables.join(", ")}], received [${actualVariables.join(", ")}]`,
            );
          }
        }
      }
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) process.stderr.write(`localization: ${error}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(
    `Validated ${supportedLocales.length} locales across ${namespaces.length} namespaces.\n`,
  );
}
