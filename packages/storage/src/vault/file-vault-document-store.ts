import { chmod, lstat, readFile } from "node:fs/promises";
import path from "node:path";

import {
  atomicWriteFile,
  ensurePrivateDirectory,
  UnsafeFilePathError,
  withFileOperationRetry,
} from "@codex-switcher/platform-node";

import type { VaultDocument, VaultDocumentStore } from "./vault-document.js";

const MAX_VAULT_DOCUMENT_BYTES = 16 * 1024 * 1024;

export interface FileVaultDocumentStoreOptions {
  readonly platform?: string;
  readonly signal?: AbortSignal;
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

export class FileVaultDocumentStore implements VaultDocumentStore {
  public constructor(
    public readonly path: string,
    private readonly options: FileVaultDocumentStoreOptions = {},
  ) {}

  public async load(): Promise<unknown> {
    if (this.path.includes("\0") || this.path.trim().length === 0 || !path.isAbsolute(this.path)) {
      throw new UnsafeFilePathError("Vault path must be a non-empty absolute path");
    }

    let fileStat;
    try {
      fileStat = await withFileOperationRetry(() => lstat(this.path), {
        ...(this.options.signal === undefined ? {} : { signal: this.options.signal }),
      });
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return null;
      throw error;
    }
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new UnsafeFilePathError("Vault path must be a regular file");
    }
    if (fileStat.size > MAX_VAULT_DOCUMENT_BYTES) {
      throw new RangeError("Vault document exceeds the supported size limit");
    }

    await ensurePrivateDirectory(path.dirname(this.path), {
      ...(this.options.platform === undefined ? {} : { platform: this.options.platform }),
      ...(this.options.signal === undefined ? {} : { signal: this.options.signal }),
    });
    if ((this.options.platform ?? process.platform) !== "win32") {
      await withFileOperationRetry(() => chmod(this.path, 0o600), {
        ...(this.options.signal === undefined ? {} : { signal: this.options.signal }),
      });
    }

    const raw = await withFileOperationRetry(() => readFile(this.path, "utf8"), {
      ...(this.options.signal === undefined ? {} : { signal: this.options.signal }),
    });
    if (Buffer.byteLength(raw, "utf8") > MAX_VAULT_DOCUMENT_BYTES) {
      throw new RangeError("Vault document exceeds the supported size limit");
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  }

  public save(document: VaultDocument): Promise<void> {
    const payload = `${JSON.stringify(document)}\n`;
    if (Buffer.byteLength(payload, "utf8") > MAX_VAULT_DOCUMENT_BYTES) {
      return Promise.reject(new RangeError("Vault document exceeds the supported size limit"));
    }
    return atomicWriteFile(this.path, payload, {
      fileMode: 0o600,
      directoryMode: 0o700,
      ...(this.options.platform === undefined ? {} : { platform: this.options.platform }),
      ...(this.options.signal === undefined ? {} : { signal: this.options.signal }),
    });
  }
}
