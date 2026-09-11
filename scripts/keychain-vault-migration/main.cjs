const { spawnSync } = require("node:child_process");
const { createDecipheriv, timingSafeEqual } = require("node:crypto");
const { writeSync } = require("node:fs");

const electron = require("electron");

const MASTER_KEY_BYTES = 32;
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_NATIVE_AUTH_BYTES = 1024 * 1024;
const MAX_NATIVE_AUTH_CIPHERTEXT_BYTES = MAX_NATIVE_AUTH_BYTES + 64 * 1024;
const MAX_PROTECTED_KEY_BYTES = 64 * 1024;
const KEY_CHECK_AAD = Buffer.from("codex-switcher:vault:1:key-check", "utf8");
const KEY_CHECK_PLAINTEXT = Buffer.from("codex-switcher-vault-key-check-v1", "utf8");
const VALID_MODES = new Set([
  "probe",
  "rewrap",
  "wrap",
  "probe-native-auth",
  "rewrap-native-auth",
  "wrap-native-auth",
]);

class HelperFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireEnvironment(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
    throw new HelperFailure("INVALID_HELPER_CONFIGURATION");
  }
  return value;
}

function decodeCanonicalBase64(value, expectedBytes, maximumBytes = expectedBytes) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximumBytes * 2 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  const decoded = Buffer.from(value, "base64");
  if (
    decoded.length < expectedBytes ||
    decoded.length > maximumBytes ||
    decoded.toString("base64") !== value
  ) {
    decoded.fill(0);
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  return decoded;
}

function parseInput(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  return parsed;
}

async function readStandardInput() {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of process.stdin) {
    const value = Buffer.from(chunk);
    totalBytes += value.length;
    if (totalBytes > MAX_INPUT_BYTES) {
      value.fill(0);
      for (const existing of chunks) existing.fill(0);
      throw new HelperFailure("MIGRATION_INPUT_TOO_LARGE");
    }
    chunks.push(value);
  }
  const input = Buffer.concat(chunks);
  for (const chunk of chunks) chunk.fill(0);
  try {
    return input.toString("utf8");
  } finally {
    input.fill(0);
  }
}

function verifyKeyCheck(masterKey, keyCheck) {
  if (
    typeof keyCheck !== "object" ||
    keyCheck === null ||
    Array.isArray(keyCheck) ||
    keyCheck.version !== 1 ||
    keyCheck.algorithm !== "aes-256-gcm"
  ) {
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  const nonce = decodeCanonicalBase64(keyCheck.nonce, 12);
  const ciphertext = decodeCanonicalBase64(keyCheck.ciphertext, 1, 1024 * 1024);
  const authTag = decodeCanonicalBase64(keyCheck.authTag, 16);
  let plaintext;
  try {
    const decipher = createDecipheriv("aes-256-gcm", masterKey, nonce, { authTagLength: 16 });
    decipher.setAAD(KEY_CHECK_AAD);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (
      plaintext.length !== KEY_CHECK_PLAINTEXT.length ||
      !timingSafeEqual(plaintext, KEY_CHECK_PLAINTEXT)
    ) {
      throw new HelperFailure("VAULT_KEY_MISMATCH");
    }
  } catch (error) {
    if (error instanceof HelperFailure) throw error;
    throw new HelperFailure("VAULT_KEY_MISMATCH");
  } finally {
    nonce.fill(0);
    ciphertext.fill(0);
    authTag.fill(0);
    plaintext?.fill(0);
  }
}

function unwrapMasterKey(safeStorage, input) {
  const protectedMasterKey = decodeCanonicalBase64(
    input.protectedMasterKey,
    1,
    MAX_PROTECTED_KEY_BYTES,
  );
  let plaintext;
  try {
    try {
      plaintext = safeStorage.decryptString(protectedMasterKey);
    } catch {
      throw new HelperFailure("KEYCHAIN_UNWRAP_FAILED");
    }
    const masterKey = decodeCanonicalBase64(plaintext, MASTER_KEY_BYTES);
    try {
      verifyKeyCheck(masterKey, input.keyCheck);
      return plaintext;
    } finally {
      masterKey.fill(0);
    }
  } finally {
    protectedMasterKey.fill(0);
  }
}

function writeResult(result) {
  writeSync(process.stdout.fd, `${JSON.stringify(result)}\n`, "utf8");
}

function validateNativeAuth(raw) {
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MAX_NATIVE_AUTH_BYTES) {
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  const root =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : null;
  const tokens = root?.tokens;
  if (
    root?.auth_mode !== "chatgpt" ||
    typeof tokens !== "object" ||
    tokens === null ||
    Array.isArray(tokens) ||
    typeof tokens.access_token !== "string" ||
    tokens.access_token.length === 0 ||
    typeof tokens.refresh_token !== "string" ||
    tokens.refresh_token.length === 0 ||
    typeof tokens.id_token !== "string" ||
    tokens.id_token.length === 0 ||
    typeof tokens.account_id !== "string" ||
    tokens.account_id.length === 0
  ) {
    throw new HelperFailure("INVALID_MIGRATION_INPUT");
  }
  return raw;
}

function unwrapNativeAuth(safeStorage, input) {
  const ciphertext = decodeCanonicalBase64(input.ciphertext, 1, MAX_NATIVE_AUTH_CIPHERTEXT_BYTES);
  try {
    let plaintext;
    try {
      plaintext = safeStorage.decryptString(ciphertext);
    } catch {
      throw new HelperFailure("KEYCHAIN_UNWRAP_FAILED");
    }
    return validateNativeAuth(plaintext);
  } finally {
    ciphertext.fill(0);
  }
}

function wrapNativeAuth(safeStorage, input) {
  const plaintext = validateNativeAuth(input.plaintext);
  let ciphertext;
  try {
    try {
      ciphertext = safeStorage.encryptString(plaintext);
      if (safeStorage.decryptString(ciphertext) !== plaintext) {
        throw new HelperFailure("TARGET_KEYCHAIN_VERIFY_FAILED");
      }
    } catch (error) {
      if (error instanceof HelperFailure) throw error;
      throw new HelperFailure("TARGET_KEYCHAIN_WRAP_FAILED");
    }
    writeResult({ state: "wrapped", ciphertext: ciphertext.toString("base64") });
  } finally {
    ciphertext?.fill(0);
  }
}

function rewrapNativeAuth(safeStorage, input) {
  const plaintext = unwrapNativeAuth(safeStorage, input);
  const targetApplicationName = requireEnvironment(
    "CODEX_SWITCHER_KEYCHAIN_MIGRATION_TARGET_APP_NAME",
  );
  const environment = {
    ...process.env,
    CODEX_SWITCHER_KEYCHAIN_MIGRATION_MODE: "wrap-native-auth",
    CODEX_SWITCHER_KEYCHAIN_MIGRATION_APP_NAME: targetApplicationName,
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  const wrapped = spawnSync(process.execPath, [__dirname], {
    env: environment,
    input: JSON.stringify({ plaintext }),
    encoding: "utf8",
    maxBuffer: MAX_INPUT_BYTES,
    timeout: 5 * 60 * 1000,
  });
  if (wrapped.error !== undefined || wrapped.status !== 0) {
    throw new HelperFailure("TARGET_KEYCHAIN_WRAP_FAILED");
  }
  const result = parseInput(wrapped.stdout.trim());
  const ciphertext = decodeCanonicalBase64(result.ciphertext, 1, MAX_NATIVE_AUTH_CIPHERTEXT_BYTES);
  try {
    writeResult({ state: "wrapped", ciphertext: result.ciphertext });
  } finally {
    ciphertext.fill(0);
  }
}

function wrapMasterKey(safeStorage, input) {
  const masterKey = decodeCanonicalBase64(input.masterKey, MASTER_KEY_BYTES);
  try {
    let protectedMasterKey;
    try {
      protectedMasterKey = safeStorage.encryptString(input.masterKey);
      const roundTrip = safeStorage.decryptString(protectedMasterKey);
      if (roundTrip !== input.masterKey) throw new HelperFailure("TARGET_KEYCHAIN_VERIFY_FAILED");
    } catch (error) {
      if (error instanceof HelperFailure) throw error;
      throw new HelperFailure("TARGET_KEYCHAIN_WRAP_FAILED");
    }
    try {
      writeResult({
        state: "wrapped",
        protectedMasterKey: protectedMasterKey.toString("base64"),
      });
    } finally {
      protectedMasterKey.fill(0);
    }
  } finally {
    masterKey.fill(0);
  }
}

function rewrapMasterKey(safeStorage, input) {
  const plaintext = unwrapMasterKey(safeStorage, input);
  const targetApplicationName = requireEnvironment(
    "CODEX_SWITCHER_KEYCHAIN_MIGRATION_TARGET_APP_NAME",
  );
  const environment = {
    ...process.env,
    CODEX_SWITCHER_KEYCHAIN_MIGRATION_MODE: "wrap",
    CODEX_SWITCHER_KEYCHAIN_MIGRATION_APP_NAME: targetApplicationName,
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  const wrapped = spawnSync(process.execPath, [__dirname], {
    env: environment,
    input: JSON.stringify({ masterKey: plaintext }),
    encoding: "utf8",
    maxBuffer: MAX_INPUT_BYTES,
    timeout: 5 * 60 * 1000,
  });
  if (wrapped.error !== undefined || wrapped.status !== 0) {
    throw new HelperFailure("TARGET_KEYCHAIN_WRAP_FAILED");
  }
  const result = parseInput(wrapped.stdout.trim());
  const protectedMasterKey = decodeCanonicalBase64(
    result.protectedMasterKey,
    1,
    MAX_PROTECTED_KEY_BYTES,
  );
  try {
    writeResult({ state: "wrapped", protectedMasterKey: result.protectedMasterKey });
  } finally {
    protectedMasterKey.fill(0);
  }
}

async function main() {
  const mode = requireEnvironment("CODEX_SWITCHER_KEYCHAIN_MIGRATION_MODE");
  if (!VALID_MODES.has(mode)) throw new HelperFailure("INVALID_HELPER_CONFIGURATION");
  const applicationName = requireEnvironment("CODEX_SWITCHER_KEYCHAIN_MIGRATION_APP_NAME");
  electron.app.setName(applicationName);
  await electron.app.whenReady();
  if (!electron.safeStorage.isEncryptionAvailable()) {
    throw new HelperFailure("KEYCHAIN_UNAVAILABLE");
  }
  const input = parseInput(await readStandardInput());
  if (mode === "probe-native-auth") {
    void unwrapNativeAuth(electron.safeStorage, input);
    writeResult({ state: "ready" });
    return;
  }
  if (mode === "wrap-native-auth") {
    wrapNativeAuth(electron.safeStorage, input);
    return;
  }
  if (mode === "rewrap-native-auth") {
    rewrapNativeAuth(electron.safeStorage, input);
    return;
  }
  if (mode === "probe") {
    const plaintext = unwrapMasterKey(electron.safeStorage, input);
    writeResult({ state: "ready" });
    void plaintext;
    return;
  }
  if (mode === "wrap") {
    wrapMasterKey(electron.safeStorage, input);
    return;
  }
  rewrapMasterKey(electron.safeStorage, input);
}

void main().then(
  () => electron.app.exit(0),
  (error) => {
    const code = error instanceof HelperFailure ? error.code : "KEYCHAIN_MIGRATION_FAILED";
    writeSync(process.stderr.fd, `${JSON.stringify({ state: "error", code })}\n`, "utf8");
    electron.app.exit(2);
  },
);
