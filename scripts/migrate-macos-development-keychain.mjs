#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fileConstants } from "node:fs";
import { chmod, lstat, open, readFile, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CURRENT_SAFE_STORAGE_APPLICATION_NAME = "Codex Switcher";
export const LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME = "codex-multi-account-auto-switcher";

const MAX_VAULT_BYTES = 16 * 1024 * 1024;
const MAX_NATIVE_AUTH_MODE_BYTES = 2 * 1024 * 1024;
const MAX_NATIVE_AUTH_CIPHERTEXT_BYTES = 1024 * 1024 + 64 * 1024;
const MAX_HELPER_OUTPUT_BYTES = 2 * 1024 * 1024;

export class DevelopmentKeychainMigrationError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "DevelopmentKeychainMigrationError";
    this.code = code;
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCanonicalBase64(value, maximumBytes) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximumBytes * 2 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    return false;
  }
  const decoded = Buffer.from(value, "base64");
  const valid = decoded.length <= maximumBytes && decoded.toString("base64") === value;
  decoded.fill(0);
  return valid;
}

export function parseMigrationVaultDocument(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_VAULT",
      "The credential vault is not valid JSON; no data was changed.",
    );
  }
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== 1 ||
    parsed.keyVersion !== 1 ||
    !isCanonicalBase64(parsed.protectedMasterKey, 64 * 1024) ||
    !isRecord(parsed.keyCheck) ||
    !isRecord(parsed.records)
  ) {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_VAULT",
      "The credential vault has an unsupported structure; no data was changed.",
    );
  }
  return parsed;
}

function helperInput(document) {
  return {
    protectedMasterKey: document.protectedMasterKey,
    keyCheck: document.keyCheck,
  };
}

export async function prepareKeychainMigration(document, invokeHelper) {
  try {
    await invokeHelper("probe", CURRENT_SAFE_STORAGE_APPLICATION_NAME, helperInput(document));
    return { state: "already-migrated" };
  } catch {
    // The current identity cannot authenticate the existing vault. The legacy identity is tried next.
  }

  const wrapped = await invokeHelper(
    "rewrap",
    LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME,
    helperInput(document),
  );
  if (!isCanonicalBase64(wrapped.protectedMasterKey, 64 * 1024)) {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_HELPER_RESULT",
      "The migration helper returned an invalid protected key; no data was changed.",
    );
  }
  return {
    state: "migration-required",
    document: { ...document, protectedMasterKey: wrapped.protectedMasterKey },
  };
}

export function parseNativeAuthModeDocument(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_NATIVE_AUTH_MODE",
      "The native auth mode state is not valid JSON; no data was changed.",
    );
  }
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== 1 ||
    (parsed.mode !== "automatic-router" && parsed.mode !== "native-manual") ||
    (parsed.activeAccountId !== null && typeof parsed.activeAccountId !== "string") ||
    (parsed.originalAuthCiphertext !== null &&
      !isCanonicalBase64(parsed.originalAuthCiphertext, MAX_NATIVE_AUTH_CIPHERTEXT_BYTES)) ||
    (parsed.installedAuthSha256 !== null &&
      (typeof parsed.installedAuthSha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(parsed.installedAuthSha256))) ||
    (parsed.operation !== null &&
      parsed.operation !== "installing" &&
      parsed.operation !== "restoring" &&
      parsed.operation !== "removing-active") ||
    typeof parsed.updatedAt !== "string"
  ) {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_NATIVE_AUTH_MODE",
      "The native auth mode state has an unsupported structure; no data was changed.",
    );
  }
  return parsed;
}

function nativeAuthHelperInput(document) {
  return { ciphertext: document.originalAuthCiphertext };
}

export async function prepareNativeAuthBackupMigration(document, invokeHelper) {
  if (document.originalAuthCiphertext === null) return { state: "not-required" };
  try {
    await invokeHelper(
      "probe-native-auth",
      CURRENT_SAFE_STORAGE_APPLICATION_NAME,
      nativeAuthHelperInput(document),
    );
    return { state: "already-migrated" };
  } catch {
    // The current identity cannot authenticate the native baseline. Try the legacy identity.
  }

  const wrapped = await invokeHelper(
    "rewrap-native-auth",
    LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME,
    nativeAuthHelperInput(document),
  );
  if (!isCanonicalBase64(wrapped.ciphertext, MAX_NATIVE_AUTH_CIPHERTEXT_BYTES)) {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_HELPER_RESULT",
      "The migration helper returned an invalid native auth ciphertext; no data was changed.",
    );
  }
  return {
    state: "migration-required",
    document: { ...document, originalAuthCiphertext: wrapped.ciphertext },
  };
}

function sameFileIdentity(left, right) {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

async function writeDocumentAtomically(targetPath, payload, expectedStat, label) {
  const currentStat = await lstat(targetPath);
  if (
    !currentStat.isFile() ||
    currentStat.isSymbolicLink() ||
    !sameFileIdentity(currentStat, expectedStat)
  ) {
    throw new DevelopmentKeychainMigrationError(
      "MIGRATION_SOURCE_CHANGED",
      `The ${label} changed while migration was running; no overwrite was attempted.`,
    );
  }
  const temporaryPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${String(process.pid)}.${randomUUID()}.tmp`,
  );
  let handle;
  try {
    handle = await open(
      temporaryPath,
      fileConstants.O_CREAT | fileConstants.O_EXCL | fileConstants.O_WRONLY,
      0o600,
    );
    await handle.writeFile(payload, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await chmod(temporaryPath, 0o600);
    const beforeRename = await lstat(targetPath);
    if (!sameFileIdentity(beforeRename, expectedStat)) {
      throw new DevelopmentKeychainMigrationError(
        "MIGRATION_SOURCE_CHANGED",
        `The ${label} changed while migration was running; no overwrite was attempted.`,
      );
    }
    await rename(temporaryPath, targetPath);
  } finally {
    await handle?.close().catch(() => undefined);
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

function parseHelperError(stderr) {
  const lines = stderr.trim().split(/\r?\n/u).reverse();
  for (const line of lines) {
    try {
      const value = JSON.parse(line);
      if (isRecord(value) && typeof value.code === "string") return value.code;
    } catch {
      // Ignore Electron diagnostics and keep only the helper's structured final error.
    }
  }
  return "KEYCHAIN_HELPER_FAILED";
}

function runElectronHelper(electronExecutable, helperDirectory, mode, applicationName, input) {
  return new Promise((resolve, reject) => {
    const environment = {
      ...process.env,
      CODEX_SWITCHER_KEYCHAIN_MIGRATION_MODE: mode,
      CODEX_SWITCHER_KEYCHAIN_MIGRATION_APP_NAME: applicationName,
      CODEX_SWITCHER_KEYCHAIN_MIGRATION_TARGET_APP_NAME: CURRENT_SAFE_STORAGE_APPLICATION_NAME,
    };
    delete environment.ELECTRON_RUN_AS_NODE;
    const child = spawn(electronExecutable, [helperDirectory], {
      env: environment,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const clearOutput = () => {
      for (const chunk of stdout) chunk.fill(0);
      for (const chunk of stderr) chunk.fill(0);
      stdout.length = 0;
      stderr.length = 0;
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      clearOutput();
      reject(error);
    };
    child.once("error", fail);
    child.stdout.on("data", (chunk) => {
      const value = Buffer.from(chunk);
      stdoutBytes += value.length;
      if (stdoutBytes > MAX_HELPER_OUTPUT_BYTES) {
        fail(
          new DevelopmentKeychainMigrationError(
            "HELPER_OUTPUT_TOO_LARGE",
            "The migration helper produced an unexpected amount of output.",
          ),
        );
        return;
      }
      stdout.push(value);
    });
    child.stderr.on("data", (chunk) => {
      const value = Buffer.from(chunk);
      stderrBytes += value.length;
      if (stderrBytes > MAX_HELPER_OUTPUT_BYTES) {
        fail(
          new DevelopmentKeychainMigrationError(
            "HELPER_OUTPUT_TOO_LARGE",
            "The migration helper produced an unexpected amount of output.",
          ),
        );
        return;
      }
      stderr.push(value);
    });
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      const standardOutput = Buffer.concat(stdout).toString("utf8");
      const standardError = Buffer.concat(stderr).toString("utf8");
      clearOutput();
      if (code !== 0) {
        const helperCode = parseHelperError(standardError);
        reject(
          new DevelopmentKeychainMigrationError(
            helperCode,
            `The Keychain migration helper failed (${helperCode}). No vault data was changed.`,
          ),
        );
        return;
      }
      try {
        const result = JSON.parse(standardOutput.trim());
        if (!isRecord(result)) throw new TypeError("Invalid helper response");
        resolve(result);
      } catch {
        reject(
          new DevelopmentKeychainMigrationError(
            "INVALID_HELPER_RESULT",
            "The migration helper returned invalid data. No vault data was changed.",
          ),
        );
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

async function routerIsRunning() {
  const configuredPort = Number.parseInt(process.env.CODEX_SWITCHER_ROUTER_PORT ?? "1456", 10);
  const port = Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : 1456;
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/health`, {
      signal: AbortSignal.timeout(750),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function readMigrationDocument(filePath, maximumBytes, label, parser, required) {
  let fileStat;
  try {
    fileStat = await lstat(filePath);
  } catch (error) {
    if (!required && error?.code === "ENOENT") return null;
    throw error;
  }
  if (
    !fileStat.isFile() ||
    fileStat.isSymbolicLink() ||
    fileStat.size <= 0 ||
    fileStat.size > maximumBytes
  ) {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_MIGRATION_SOURCE",
      `The ${label} is not a supported regular file; no data was changed.`,
    );
  }
  const raw = await readFile(filePath, "utf8");
  if (Buffer.byteLength(raw, "utf8") > maximumBytes) {
    throw new DevelopmentKeychainMigrationError(
      "INVALID_MIGRATION_SOURCE",
      `The ${label} exceeds the supported size; no data was changed.`,
    );
  }
  return { path: filePath, stat: fileStat, raw, document: parser(raw), label };
}

async function migrateLocalDevelopmentVault() {
  if (process.platform !== "darwin") {
    throw new DevelopmentKeychainMigrationError(
      "UNSUPPORTED_PLATFORM",
      "This one-time development migration is available only on macOS.",
    );
  }
  if (process.argv.length > 2) {
    throw new DevelopmentKeychainMigrationError(
      "UNEXPECTED_ARGUMENT",
      "This migration does not accept paths or other command-line arguments.",
    );
  }
  if (await routerIsRunning()) {
    throw new DevelopmentKeychainMigrationError(
      "APPLICATION_RUNNING",
      "Quit Codex Switcher from the tray before running the Keychain migration.",
    );
  }
  const workspaceRoot = path.resolve(import.meta.dirname, "..");
  const desktopDirectory = path.join(workspaceRoot, "apps", "desktop");
  const requireFromDesktop = createRequire(path.join(desktopDirectory, "package.json"));
  const electronExecutable = requireFromDesktop("electron");
  if (typeof electronExecutable !== "string" || !path.isAbsolute(electronExecutable)) {
    throw new DevelopmentKeychainMigrationError(
      "ELECTRON_UNAVAILABLE",
      "The workspace Electron executable could not be resolved.",
    );
  }
  const helperDirectory = path.join(import.meta.dirname, "keychain-vault-migration");
  const dataDirectory = path.join(
    os.homedir(),
    "Library",
    "Application Support",
    "Codex Multi-Account Auto-Switcher",
  );
  const vaultSource = await readMigrationDocument(
    path.join(dataDirectory, "credentials.vault.json"),
    MAX_VAULT_BYTES,
    "credential vault",
    parseMigrationVaultDocument,
    true,
  );
  const nativeAuthSource = await readMigrationDocument(
    path.join(dataDirectory, "native-auth-mode.json"),
    MAX_NATIVE_AUTH_MODE_BYTES,
    "native auth mode state",
    parseNativeAuthModeDocument,
    false,
  );
  const invokeHelper = (mode, applicationName, input) =>
    runElectronHelper(electronExecutable, helperDirectory, mode, applicationName, input);
  const preparedVault = await prepareKeychainMigration(vaultSource.document, invokeHelper);
  const preparedNativeAuth =
    nativeAuthSource === null
      ? { state: "not-required" }
      : await prepareNativeAuthBackupMigration(nativeAuthSource.document, invokeHelper);
  const migrations = [];
  if (preparedVault.state === "migration-required") {
    migrations.push({
      ...vaultSource,
      migratedDocument: preparedVault.document,
      helperMode: "probe",
      helperInput: helperInput(preparedVault.document),
    });
  }
  if (nativeAuthSource !== null && preparedNativeAuth.state === "migration-required") {
    migrations.push({
      ...nativeAuthSource,
      migratedDocument: preparedNativeAuth.document,
      helperMode: "probe-native-auth",
      helperInput: nativeAuthHelperInput(preparedNativeAuth.document),
    });
  }
  if (migrations.length === 0) {
    process.stdout.write(
      "The local credential vault and native auth backup already use Codex Switcher Safe Storage.\n",
    );
    return;
  }
  const written = [];
  try {
    for (const migration of migrations) {
      await writeDocumentAtomically(
        migration.path,
        `${JSON.stringify(migration.migratedDocument)}\n`,
        migration.stat,
        migration.label,
      );
      written.push({ ...migration, migratedStat: await lstat(migration.path) });
    }
    for (const migration of migrations) {
      await invokeHelper(
        migration.helperMode,
        CURRENT_SAFE_STORAGE_APPLICATION_NAME,
        migration.helperInput,
      );
    }
  } catch (migrationError) {
    const rollbackErrors = [];
    for (const migration of written.reverse()) {
      try {
        await writeDocumentAtomically(
          migration.path,
          migration.raw,
          migration.migratedStat,
          migration.label,
        );
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [migrationError, ...rollbackErrors],
        "Keychain migration failed and one or more original files could not be restored.",
        { cause: migrationError },
      );
    }
    throw new DevelopmentKeychainMigrationError(
      "POST_MIGRATION_VERIFY_FAILED",
      "The new Keychain identity could not reopen every migrated secret. The original files were restored.",
      { cause: migrationError },
    );
  }
  process.stdout.write(
    "The local credential vault and native auth backup now use Codex Switcher Safe Storage. The old Keychain item was left unchanged for manual cleanup after verification.\n",
  );
}

const invokedPath = process.argv[1] === undefined ? null : pathToFileURL(process.argv[1]).href;
if (invokedPath === import.meta.url) {
  migrateLocalDevelopmentVault().catch((error) => {
    const message =
      error instanceof DevelopmentKeychainMigrationError
        ? error.message
        : "The local Keychain migration failed. No secret data was printed.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
