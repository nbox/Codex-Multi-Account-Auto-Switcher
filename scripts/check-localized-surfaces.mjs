import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererRoot = path.join(projectRoot, "apps", "desktop", "src", "renderer");
const mainRoot = path.join(projectRoot, "apps", "desktop", "src", "main");
const errors = [];
const userTextPattern = /\p{L}{2,}/u;

function sourceFiles(directory) {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      result.push(...sourceFiles(entryPath));
    } else if (
      /\.(?:ts|tsx)$/u.test(entry.name) &&
      !/\.test\.(?:ts|tsx)$/u.test(entry.name) &&
      entry.name !== "global.d.ts"
    ) {
      result.push(entryPath);
    }
  }
  return result;
}

function lineAndColumn(sourceFile, node) {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return `${path.relative(projectRoot, sourceFile.fileName)}:${position.line + 1}:${position.character + 1}`;
}

function literalText(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  return null;
}

function reportLiteral(sourceFile, node, context) {
  const text = literalText(node);
  if (text !== null && userTextPattern.test(text)) {
    errors.push(
      `${lineAndColumn(sourceFile, node)}: hard-coded ${context}: ${JSON.stringify(text)}`,
    );
  }
}

function propertyName(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  return null;
}

function inspectObjectForProperties(sourceFile, node, names, context) {
  if (ts.isArrayLiteralExpression(node)) {
    for (const element of node.elements) {
      inspectObjectForProperties(sourceFile, element, names, context);
    }
    return;
  }
  if (!ts.isObjectLiteralExpression(node)) return;
  for (const property of node.properties) {
    if (ts.isPropertyAssignment(property)) {
      const name = propertyName(property.name);
      if (name !== null && names.has(name)) {
        reportLiteral(sourceFile, property.initializer, context);
      }
      inspectObjectForProperties(sourceFile, property.initializer, names, context);
    }
  }
}

function callName(node) {
  if (ts.isIdentifier(node.expression)) return node.expression.text;
  if (ts.isPropertyAccessExpression(node.expression)) return node.expression.name.text;
  return null;
}

function inspectRenderer(sourceFile) {
  function visit(node) {
    if (ts.isJsxText(node) && userTextPattern.test(node.text)) {
      errors.push(
        `${lineAndColumn(sourceFile, node)}: hard-coded JSX text: ${JSON.stringify(node.text.trim())}`,
      );
    }
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(sourceFile);
      if (
        ["alt", "aria-label", "placeholder", "title"].includes(name) &&
        node.initializer !== undefined &&
        ts.isStringLiteral(node.initializer)
      ) {
        reportLiteral(sourceFile, node.initializer, `${name} attribute`);
      }
    }
    if (ts.isCallExpression(node)) {
      const name = callName(node);
      if (["alert", "confirm", "setError", "setMessage", "setNotice"].includes(name ?? "")) {
        for (const argument of node.arguments) {
          reportLiteral(sourceFile, argument, `${name} message`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
}

function inspectMain(sourceFile) {
  function visit(node) {
    if (ts.isNewExpression(node)) {
      const name = node.expression.getText(sourceFile);
      const object = node.arguments?.[0];
      if (name === "Notification" && object !== undefined) {
        inspectObjectForProperties(
          sourceFile,
          object,
          new Set(["title", "body"]),
          "notification text",
        );
      }
      if (name === "BrowserWindow" && object !== undefined) {
        inspectObjectForProperties(sourceFile, object, new Set(["title"]), "window title");
      }
    }
    if (ts.isCallExpression(node)) {
      const name = callName(node);
      if (name === "showErrorBox") {
        for (const argument of node.arguments) reportLiteral(sourceFile, argument, "dialog text");
      }
      if (name === "setToolTip") {
        for (const argument of node.arguments) reportLiteral(sourceFile, argument, "tray tooltip");
      }
      if (["showMessageBox", "showOpenDialog", "showSaveDialog"].includes(name ?? "")) {
        const object = node.arguments.at(-1);
        if (object !== undefined) {
          inspectObjectForProperties(
            sourceFile,
            object,
            new Set(["buttonLabel", "detail", "message", "name", "title"]),
            "dialog text",
          );
        }
      }
      if (name === "buildFromTemplate") {
        const template = node.arguments[0];
        if (template !== undefined) {
          inspectObjectForProperties(sourceFile, template, new Set(["label"]), "menu label");
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
}

for (const filePath of sourceFiles(rendererRoot)) {
  const sourceFile = ts.createSourceFile(
    filePath,
    readFileSync(filePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  inspectRenderer(sourceFile);
}

for (const filePath of sourceFiles(mainRoot)) {
  const sourceFile = ts.createSourceFile(
    filePath,
    readFileSync(filePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  inspectMain(sourceFile);
}

if (errors.length > 0) {
  for (const error of errors) process.stderr.write(`localization: ${error}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write("Validated localized renderer and Electron surfaces.\n");
}
