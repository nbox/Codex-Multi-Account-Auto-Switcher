import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const packageDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryDirectory = path.resolve(packageDirectory, "..", "..");
const localesDirectory = path.join(packageDirectory, "src", "locales", "en");
const sourceDirectories = [
  path.join(repositoryDirectory, "apps", "desktop", "src", "main"),
  path.join(repositoryDirectory, "apps", "desktop", "src", "renderer"),
];
const namespaces = ["common", "renderer", "main"];
const pluralSuffixPattern = /_(zero|one|two|few|many|other)$/u;
const translationKeyPattern = /^(common|renderer|main):[A-Za-z0-9_.-]+$/u;

function flatten(value, prefix = "", result = []) {
  if (typeof value === "string") {
    result.push(prefix.replace(pluralSuffixPattern, ""));
    return result;
  }
  for (const [key, child] of Object.entries(value)) {
    flatten(child, prefix === "" ? key : `${prefix}.${key}`, result);
  }
  return result;
}

function sourceFiles(directory, result = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      sourceFiles(filePath, result);
    } else if (/\.(ts|tsx)$/u.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/u.test(entry.name)) {
      result.push(filePath);
    }
  }
  return result;
}

function templateSignature(node) {
  return node.head.text + node.templateSpans.map((span) => `\${}${span.literal.text}`).join("");
}

function calledFunctionName(expression) {
  if (ts.isIdentifier(expression) || ts.isPrivateIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

function appScreenKeys(routes) {
  const keys = new Set();
  for (const route of routes) {
    for (const field of ["title", "description"]) {
      keys.add(`renderer:app.screen.${route}.${field}`);
    }
  }
  return keys;
}

const routes = [
  "dashboard",
  "integration",
  "usage",
  "storage",
  "versions",
  "diagnostics",
  "settings",
];
const appScreens = appScreenKeys(routes);

const dynamicKeyGroups = new Map();
function dynamic(signature, keys) {
  dynamicKeyGroups.set(signature, new Set(keys));
}

dynamic(
  "common:navigation.${}",
  routes.map((route) => `common:navigation.${route}`),
);
dynamic("common:status.${}", ["common:status.standard", "common:status.compatibility"]);
dynamic(
  "main:notifications.window.${}",
  ["short", "weekly", "monthly", "other"].map((kind) => `main:notifications.window.${kind}`),
);
dynamic(
  "main:tray.routerState.${}",
  ["stopped", "starting", "running", "stopping", "error"].map(
    (state) => `main:tray.routerState.${state}`,
  ),
);
dynamic(
  "renderer:app.integrationMode.${}",
  ["automatic-router", "native-manual"].map((mode) => `renderer:app.integrationMode.${mode}`),
);
dynamic(
  "renderer:integration.mode.description.${}",
  ["automatic-router", "native-manual"].map(
    (mode) => `renderer:integration.mode.description.${mode}`,
  ),
);
dynamic(
  "renderer:app.screen.${}.title",
  routes.map((route) => `renderer:app.screen.${route}.title`),
);
dynamic(
  "renderer:app.screen.${}.description",
  routes.map((route) => `renderer:app.screen.${route}.description`),
);
dynamic(
  "${}.title",
  [...appScreens].filter((key) => key.endsWith(".title")),
);
dynamic(
  "renderer:accounts.status.${}",
  [
    "unknown",
    "ready",
    "refreshing",
    "cooldown",
    "quota-exhausted",
    "reauth-required",
    "disabled",
    "error",
  ].map((status) => `renderer:accounts.status.${status}`),
);
dynamic(
  "renderer:accounts.issue.${}",
  [
    "unknown",
    "credential-missing",
    "refresh-rejected",
    "authentication-rejected",
    "entitlement-required",
    "network-unavailable",
    "service-unavailable",
    "response-invalid",
    "request-timeout",
  ].map((issue) => `renderer:accounts.issue.${issue}`),
);
dynamic(
  "renderer:routing.strategyDescription.${}",
  ["active-first", "quota-aware", "round-robin"].map(
    (strategy) => `renderer:routing.strategyDescription.${strategy}`,
  ),
);
dynamic(
  "renderer:integration.routing.pool.${}",
  ["compatible", "paid", "free", "free-first", "custom"].map(
    (mode) => `renderer:integration.routing.pool.${mode}`,
  ),
);
dynamic(
  "renderer:integration.routing.poolHint.${}",
  ["compatible", "paid", "free", "free-first", "custom"].map(
    (mode) => `renderer:integration.routing.poolHint.${mode}`,
  ),
);
for (const field of ["status", "statusDetail"]) {
  dynamic(
    `renderer:integration.routing.${field}.\${}`,
    ["saved", "pinned", "active"].map((state) => `renderer:integration.routing.${field}.${state}`),
  );
}
const integrationStatuses = [
  "not-connected",
  "connected-and-healthy",
  "connected-router-stopped",
  "configuration-drift",
  "bound-but-unmanaged",
  "repair-required",
];
for (const field of ["status", "detail"]) {
  dynamic(
    `renderer:integration.${field}.\${}`,
    integrationStatuses.map((status) => `renderer:integration.${field}.${status}`),
  );
}
dynamic(
  "renderer:integration.cliState.${}",
  ["ambiguous", "invalid-override", "not-found", "not-checked"].map(
    (state) => `renderer:integration.cliState.${state}`,
  ),
);
dynamic(
  "renderer:quota.assessment.${}",
  ["contradictory", "fresh", "low-confidence", "missing", "stale"].map(
    (assessment) => `renderer:quota.assessment.${assessment}`,
  ),
);
dynamic(
  "renderer:quota.window.${}",
  ["short", "weekly", "monthly", "other"].map((kind) => `renderer:quota.window.${kind}`),
);
dynamic(
  "renderer:quota.state.${}",
  ["available", "contradictory", "exhausted", "unknown"].map(
    (state) => `renderer:quota.state.${state}`,
  ),
);
dynamic(
  "renderer:storage.backupKind.${}",
  ["cleanup-recovery", "provider-retag", "integration-config"].map(
    (kind) => `renderer:storage.backupKind.${kind}`,
  ),
);
dynamic(
  "renderer:storage.subagentKind.${}",
  ["spawned", "guardian", "review", "compact", "memory", "other"].map(
    (kind) => `renderer:storage.subagentKind.${kind}`,
  ),
);
dynamic(
  "renderer:usage.range.${}",
  ["today", "7d", "30d", "custom"].map((range) => `renderer:usage.range.${range}`),
);

const catalogKeys = new Set(
  namespaces.flatMap((namespace) => {
    const catalog = JSON.parse(
      readFileSync(path.join(localesDirectory, `${namespace}.json`), "utf8"),
    );
    return flatten(catalog).map((key) => `${namespace}:${key}`);
  }),
);
const usedKeys = new Set();
const observedDynamicSignatures = new Set();

for (const filePath of sourceDirectories.flatMap((directory) => sourceFiles(directory))) {
  const source = readFileSync(filePath, "utf8");
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  function visit(node) {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      translationKeyPattern.test(node.text)
    ) {
      usedKeys.add(node.text);
    }

    if (ts.isCallExpression(node)) {
      const functionName = calledFunctionName(node.expression)?.replace(/^#/, "");
      const firstArgument = node.arguments[0];
      if (
        (functionName === "t" || functionName === "translate") &&
        firstArgument !== undefined &&
        ts.isTemplateExpression(firstArgument)
      ) {
        observedDynamicSignatures.add(templateSignature(firstArgument));
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

const errors = [];
for (const signature of observedDynamicSignatures) {
  if (!dynamicKeyGroups.has(signature)) {
    errors.push(`dynamic translation expression "${signature}" has no exact key-domain mapping`);
  }
}
for (const [signature, keys] of dynamicKeyGroups) {
  if (!observedDynamicSignatures.has(signature)) {
    errors.push(
      `dynamic key-domain mapping "${signature}" is stale or has no production call site`,
    );
  }
  for (const key of keys) usedKeys.add(key);
}
for (const key of usedKeys) {
  if (!catalogKeys.has(key)) errors.push(`production code references missing key "${key}"`);
}

const unusedKeys = [...catalogKeys].filter((key) => !usedKeys.has(key)).sort();
if (unusedKeys.length > 0) {
  errors.push(`unused translation keys:\n  ${unusedKeys.join("\n  ")}`);
}

if (errors.length > 0) {
  for (const error of errors) process.stderr.write(`localization usage: ${error}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Validated production usage of all ${catalogKeys.size} translation keys.\n`);
}
