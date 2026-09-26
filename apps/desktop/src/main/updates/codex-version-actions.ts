import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { CodexCliDiscoveryResult } from "@codex-switcher/codex-integration";
import {
  discoverMacCodexDesktopApp,
  type MacCodexDesktopDiscoveryResult,
} from "../integration/codex-desktop-app-discovery.js";
import {
  IPC_API_VERSION,
  type CodexVersionRelease,
  type CodexVersionsResponse,
  type OpenCodexVersionDownloadResponse,
} from "@codex-switcher/shared-ipc";

const MACOS_ARM64_FEED = "https://persistent.oaistatic.com/codex-app-prod/appcast.xml";
const MACOS_X64_FEED = "https://persistent.oaistatic.com/codex-app-prod/appcast-x64.xml";
const WINDOWS_UPDATE_FEED =
  "https://persistent.oaistatic.com/codex-app-prod/windows-store-update.json";
const WINDOWS_STORE_PAGE = "https://apps.microsoft.com/detail/9PLM9XGG6VKS";
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_RELEASES = 32;
const DEFAULT_CACHE_TTL_MS = 10 * 60_000;
const execFileAsync = promisify(execFile);

type SupportedPlatform = "darwin" | "win32";
type SupportedArchitecture = "arm64" | "x64";

interface CodexVersionArtifact extends CodexVersionRelease {
  readonly downloadUrl: string;
}

export interface CodexVersionSourceSnapshot {
  readonly releases: readonly CodexVersionArtifact[];
}

export interface CodexVersionSource {
  read(
    platform: SupportedPlatform,
    architecture: SupportedArchitecture,
  ): Promise<CodexVersionSourceSnapshot>;
}

export interface CodexVersionActionsOptions {
  readonly platform: NodeJS.Platform;
  readonly architecture: string;
  readonly source: CodexVersionSource;
  readonly readInstalledVersion: () => Promise<string | null>;
  readonly openExternal: (url: string) => Promise<void>;
  readonly now?: () => Date;
  readonly cacheTtlMs?: number;
}

function supportedPlatform(platform: NodeJS.Platform): SupportedPlatform | null {
  return platform === "darwin" || platform === "win32" ? platform : null;
}

function supportedArchitecture(architecture: string): SupportedArchitecture | null {
  return architecture === "arm64" || architecture === "x64" ? architecture : null;
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function tagText(value: string, tag: string): string | undefined {
  const match = value.match(new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, "u"));
  return match?.[1] === undefined ? undefined : decodeXml(match[1].trim());
}

function attributes(value: string): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const match of value.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/gu)) {
    const key = match[1];
    const attributeValue = match[2];
    if (key !== undefined && attributeValue !== undefined) result[key] = decodeXml(attributeValue);
  }
  return result;
}

function timestamp(value: string | undefined): string | null {
  if (value === undefined) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function byteLength(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function httpsUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 2_048) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function parseMacosCodexAppcast(xml: string): CodexVersionSourceSnapshot {
  const releases = new Map<string, CodexVersionArtifact>();
  for (const itemMatch of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gu)) {
    if (releases.size >= MAX_RELEASES) break;
    const item = itemMatch[1];
    if (item === undefined) continue;
    const version = tagText(item, "sparkle:shortVersionString") ?? tagText(item, "title");
    if (version === undefined || !/^\d{2}\.\d{3}\.\d{4,6}$/u.test(version)) continue;
    const enclosureTags = item.match(/<enclosure\s+[^>]*\/?\s*>/gu) ?? [];
    const enclosure = enclosureTags
      .map((tag) => attributes(tag))
      .find((candidate) => candidate["sparkle:deltaFrom"] === undefined);
    const downloadUrl = httpsUrl(enclosure?.["url"]);
    if (downloadUrl === undefined) continue;
    releases.set(version, {
      version,
      publishedAt: timestamp(tagText(item, "pubDate")),
      sizeBytes: byteLength(enclosure?.["length"]),
      latest: false,
      downloadAvailable: true,
      downloadUrl,
    });
  }
  const sorted = [...releases.values()].sort((left, right) => {
    const leftTime = left.publishedAt === null ? 0 : Date.parse(left.publishedAt);
    const rightTime = right.publishedAt === null ? 0 : Date.parse(right.publishedAt);
    return rightTime - leftTime;
  });
  return {
    releases: sorted.map((release, index) => ({ ...release, latest: index === 0 })),
  };
}

export function parseWindowsCodexUpdate(value: unknown): CodexVersionSourceSnapshot {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Windows Codex update metadata must be an object");
  }
  const record = value as Record<string, unknown>;
  const version = record["buildVersion"];
  const productId = record["storeProductId"];
  if (
    typeof version !== "string" ||
    !/^\d{2}\.\d{3}\.\d{4,6}\.\d+$/u.test(version) ||
    productId !== "9PLM9XGG6VKS"
  ) {
    throw new Error("Windows Codex update metadata is invalid");
  }
  return {
    releases: [
      {
        version,
        publishedAt: null,
        sizeBytes: null,
        latest: true,
        downloadAvailable: true,
        downloadUrl: WINDOWS_STORE_PAGE,
      },
    ],
  };
}

async function boundedBody(response: Response): Promise<string> {
  if (!response.ok) throw new Error(`Codex version check failed with HTTP ${response.status}`);
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && Number(declaredLength) > MAX_RESPONSE_BYTES) {
    throw new Error("Codex version response is too large");
  }
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") > MAX_RESPONSE_BYTES) {
    throw new Error("Codex version response is too large");
  }
  return body;
}

export class OpenAiCodexVersionSource implements CodexVersionSource {
  public constructor(private readonly request: typeof fetch = fetch) {}

  public async read(
    platform: SupportedPlatform,
    architecture: SupportedArchitecture,
  ): Promise<CodexVersionSourceSnapshot> {
    if (platform === "win32") {
      const response = await this.request(WINDOWS_UPDATE_FEED, {
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      return parseWindowsCodexUpdate(JSON.parse(await boundedBody(response)) as unknown);
    }
    const response = await this.request(
      architecture === "arm64" ? MACOS_ARM64_FEED : MACOS_X64_FEED,
      { redirect: "error", signal: AbortSignal.timeout(10_000) },
    );
    const snapshot = parseMacosCodexAppcast(await boundedBody(response));
    if (snapshot.releases.length === 0) throw new Error("Codex update feed has no releases");
    return snapshot;
  }
}

export class CodexVersionActions {
  readonly #platform;
  readonly #architecture;
  readonly #source;
  readonly #readInstalledVersion;
  readonly #openExternal;
  readonly #now;
  readonly #cacheTtlMs;
  #cached: {
    readonly response: CodexVersionsResponse;
    readonly artifacts: ReadonlyMap<string, string>;
  } | null = null;
  #inflight: Promise<CodexVersionsResponse> | null = null;

  public constructor(options: CodexVersionActionsOptions) {
    this.#platform = supportedPlatform(options.platform);
    this.#architecture = supportedArchitecture(options.architecture);
    this.#source = options.source;
    this.#readInstalledVersion = options.readInstalledVersion;
    this.#openExternal = options.openExternal;
    this.#now = options.now ?? (() => new Date());
    this.#cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  public list(forceRefresh = false): Promise<CodexVersionsResponse> {
    if (!forceRefresh && this.#cached !== null) {
      const age = this.#now().getTime() - Date.parse(this.#cached.response.checkedAt);
      if (age >= 0 && age < this.#cacheTtlMs) return Promise.resolve(this.#cached.response);
    }
    if (this.#inflight !== null) return this.#inflight;
    const operation = this.#load().finally(() => {
      if (this.#inflight === operation) this.#inflight = null;
    });
    this.#inflight = operation;
    return operation;
  }

  async #load(): Promise<CodexVersionsResponse> {
    if (this.#platform === null || this.#architecture === null) {
      return {
        apiVersion: IPC_API_VERSION,
        platform: "unsupported",
        architecture: "unsupported",
        installedVersion: await this.#readInstalledVersion().catch(() => null),
        latestVersion: null,
        checkedAt: this.#now().toISOString(),
        fromCache: false,
        historyAvailable: false,
        releases: [],
      };
    }
    try {
      const [snapshot, installedVersion] = await Promise.all([
        this.#source.read(this.#platform, this.#architecture),
        this.#readInstalledVersion().catch(() => null),
      ]);
      const releases = snapshot.releases.slice(0, MAX_RELEASES);
      const response: CodexVersionsResponse = {
        apiVersion: IPC_API_VERSION,
        platform: this.#platform,
        architecture: this.#architecture,
        installedVersion,
        latestVersion: releases.find((release) => release.latest)?.version ?? null,
        checkedAt: this.#now().toISOString(),
        fromCache: false,
        historyAvailable: releases.length > 1,
        releases: releases.map((release) => ({
          version: release.version,
          publishedAt: release.publishedAt,
          sizeBytes: release.sizeBytes,
          latest: release.latest,
          downloadAvailable: release.downloadAvailable,
        })),
      };
      this.#cached = {
        response,
        artifacts: new Map(releases.map((release) => [release.version, release.downloadUrl])),
      };
      return response;
    } catch (error) {
      if (this.#cached !== null) return { ...this.#cached.response, fromCache: true };
      throw error;
    }
  }

  public async openDownload(version: string): Promise<OpenCodexVersionDownloadResponse> {
    if (this.#cached === null) await this.list(false);
    const downloadUrl = this.#cached?.artifacts.get(version);
    if (downloadUrl === undefined) throw new Error("Codex version is not available for download");
    await this.#openExternal(downloadUrl);
    return { apiVersion: IPC_API_VERSION, opened: true };
  }
}

export interface InstalledCodexVersionReaderOptions {
  readonly platform: NodeJS.Platform;
  readonly discover: () => CodexCliDiscoveryResult;
  readonly discoverDesktop?: () => MacCodexDesktopDiscoveryResult;
  readonly run?: (executable: string, arguments_: readonly string[]) => Promise<string>;
}

async function runVersionCommand(
  executable: string,
  arguments_: readonly string[],
): Promise<string> {
  const result = await execFileAsync(executable, [...arguments_], {
    timeout: 3_000,
    maxBuffer: 4_096,
    windowsHide: true,
  });
  return result.stdout.trim();
}

export function createInstalledCodexVersionReader(
  options: InstalledCodexVersionReaderOptions,
): () => Promise<string | null> {
  const run = options.run ?? runVersionCommand;
  return async () => {
    try {
      if (options.platform === "darwin") {
        const desktop = (options.discoverDesktop ?? discoverMacCodexDesktopApp)();
        if (desktop.status !== "found") return null;
        const infoPlist = path.join(desktop.target.applicationPath, "Contents", "Info.plist");
        const version = await run("/usr/bin/plutil", [
          "-extract",
          "CFBundleShortVersionString",
          "raw",
          "-o",
          "-",
          infoPlist,
        ]);
        return version.length > 0 && version.length <= 64 ? version : null;
      }
      if (options.platform === "win32") {
        const discovery = options.discover();
        if (discovery.status !== "found" || discovery.candidate.source !== "desktop-bundle") {
          return null;
        }
        const applicationDirectory = path.win32.dirname(
          path.win32.dirname(discovery.candidate.path),
        );
        const executablePath = path.win32.join(
          applicationDirectory,
          `${path.win32.basename(applicationDirectory)}.exe`,
        );
        const version = await run("powershell.exe", [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "(Get-Item -LiteralPath $args[0]).VersionInfo.ProductVersion",
          executablePath,
        ]);
        return version.length > 0 && version.length <= 64 ? version : null;
      }
    } catch {
      return null;
    }
    return null;
  };
}
