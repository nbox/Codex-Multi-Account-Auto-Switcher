import { compareSemVer, parsePlainSemVer } from "@codex-switcher/core";
import {
  IPC_API_VERSION,
  type ManualUpgradeStatusResponse,
  type OpenManualUpgradePageResponse,
} from "@codex-switcher/shared-ipc";

import type { ManualUpgradeSource } from "./release-source.js";
import type { UpdatePreferenceStore, UpdatePreferences } from "./update-preference-store.js";

const MAX_RESPONSE_BYTES = 64 * 1024;

export interface LatestRelease {
  readonly version: string;
  readonly url: string;
}

export interface LatestReleaseClient {
  getLatest(owner: string, repository: string): Promise<LatestRelease>;
}

export interface ManualUpgradeActionsOptions {
  readonly currentVersion: string;
  readonly source: ManualUpgradeSource;
  readonly latestReleaseClient: LatestReleaseClient;
  readonly openExternal: (url: string) => Promise<void>;
  readonly platform?: NodeJS.Platform;
  readonly architecture?: string;
  readonly preferences?: UpdatePreferenceStore;
  readonly homebrewAvailable?: () => Promise<boolean>;
  readonly now?: () => Date;
}

export class GitHubLatestReleaseClient implements LatestReleaseClient {
  public constructor(private readonly request: typeof fetch = fetch) {}

  public async getLatest(owner: string, repository: string): Promise<LatestRelease> {
    const signal = AbortSignal.timeout(10_000);
    const response = await this.request(
      `https://api.github.com/repos/${owner}/${repository}/releases/latest`,
      {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "codex-multi-account-auto-switcher",
        },
        redirect: "error",
        signal,
      },
    );
    if (response.status === 403 || response.status === 429) {
      await response.body?.cancel();
      return this.#getLatestFromPublicPage(owner, repository, signal);
    }
    if (!response.ok) throw new Error(`Release check failed with HTTP ${response.status}`);
    const length = response.headers.get("content-length");
    if (length !== null && Number(length) > MAX_RESPONSE_BYTES) {
      throw new Error("Release response is too large");
    }
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
      throw new Error("Release response is too large");
    }
    const input: unknown = JSON.parse(text);
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new Error("Release response must be an object");
    }
    const release = input as Record<string, unknown>;
    const tag = release["tag_name"];
    const url = release["html_url"];
    if (typeof tag !== "string" || !tag.startsWith("v")) {
      throw new Error("Release response tag is invalid");
    }
    const version = parsePlainSemVer(tag.slice(1)).value;
    const expectedUrl = `https://github.com/${owner}/${repository}/releases/tag/v${version}`;
    if (url !== expectedUrl || release["draft"] !== false || release["prerelease"] !== false) {
      throw new Error("Release response identity is invalid");
    }
    return { version, url: expectedUrl };
  }

  async #getLatestFromPublicPage(
    owner: string,
    repository: string,
    signal: AbortSignal,
  ): Promise<LatestRelease> {
    const prefix = `https://github.com/${owner}/${repository}/releases/`;
    const response = await this.request(`${prefix}latest`, { redirect: "manual", signal });
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (![301, 302, 307, 308].includes(response.status) || location === null) {
      throw new Error(`Public release lookup failed with HTTP ${response.status}`);
    }
    // Read GitHub's canonical latest redirect; do not follow it or scrape HTML.
    const url = new URL(location, `${prefix}latest`).href;
    const tagPrefix = `${prefix}tag/v`;
    if (!url.startsWith(tagPrefix)) throw new Error("Public release redirect identity is invalid");
    const tagVersion = parsePlainSemVer(url.slice(tagPrefix.length));
    if (tagVersion.prerelease.length !== 0 || url !== `${tagPrefix}${tagVersion.value}`)
      throw new Error("Public release redirect tag is invalid");
    return { version: tagVersion.value, url };
  }
}

export class ManualUpgradeActions {
  readonly #currentVersion;
  readonly #source;
  readonly #latestReleaseClient;
  readonly #openExternal;
  readonly #platform;
  readonly #architecture;
  readonly #preferences;
  readonly #now;
  readonly #homebrewAvailable;
  #status: ManualUpgradeStatusResponse;

  public constructor(options: ManualUpgradeActionsOptions) {
    this.#currentVersion = parsePlainSemVer(options.currentVersion);
    this.#source = options.source;
    this.#latestReleaseClient = options.latestReleaseClient;
    this.#openExternal = options.openExternal;
    this.#platform = options.platform ?? process.platform;
    this.#architecture = options.architecture ?? process.arch;
    this.#preferences = options.preferences;
    this.#homebrewAvailable = options.homebrewAvailable ?? (() => Promise.resolve(false));
    this.#now = options.now ?? (() => new Date());
    const preferences = this.#readPreferences();
    this.#status = {
      apiVersion: IPC_API_VERSION,
      supported: options.source.enabled,
      currentVersion: this.#currentVersion.value,
      latestVersion: null,
      updateAvailable: false,
      downloadUrl: null,
      homebrewUpgradeCommand: null,
      skippedVersion: preferences.skippedVersion,
      updatesDisabled: preferences.updatesDisabled,
      checkedAt: null,
    };
  }

  public get(): ManualUpgradeStatusResponse {
    return this.#status;
  }

  public async check(): Promise<ManualUpgradeStatusResponse> {
    if (!this.#source.enabled) return this.#status;
    const [latest, homebrewAvailable] = await Promise.all([
      this.#latestReleaseClient.getLatest(this.#source.owner, this.#source.repository),
      this.#platform === "darwin" && this.#source.homebrew !== undefined
        ? this.#homebrewAvailable().catch(() => false)
        : Promise.resolve(false),
    ]);
    const latestVersion = parsePlainSemVer(latest.version);
    const preferences = this.#readPreferences();
    const updateAvailable =
      compareSemVer(latestVersion, this.#currentVersion) > 0 &&
      !preferences.updatesDisabled &&
      preferences.skippedVersion !== latestVersion.value;
    this.#status = {
      apiVersion: IPC_API_VERSION,
      supported: true,
      currentVersion: this.#currentVersion.value,
      latestVersion: latestVersion.value,
      updateAvailable,
      downloadUrl: this.#downloadUrl(latestVersion.value),
      homebrewUpgradeCommand: this.#homebrewCommand(homebrewAvailable),
      skippedVersion: preferences.skippedVersion,
      updatesDisabled: preferences.updatesDisabled,
      checkedAt: this.#now().toISOString(),
    };
    return this.#status;
  }

  public async setPreferences(input: {
    readonly version: string;
    readonly skipVersion: boolean;
    readonly disableUpdates: boolean;
  }): Promise<ManualUpgradeStatusResponse> {
    const version = parsePlainSemVer(input.version).value;
    const preferences: UpdatePreferences = {
      skippedVersion: input.skipVersion ? version : null,
      updatesDisabled: input.disableUpdates,
    };
    if (this.#preferences !== undefined) await this.#preferences.write(preferences);
    this.#status = {
      ...this.#status,
      skippedVersion: preferences.skippedVersion,
      updatesDisabled: preferences.updatesDisabled,
      updateAvailable:
        this.#status.latestVersion !== null &&
        this.#status.latestVersion !== preferences.skippedVersion &&
        !preferences.updatesDisabled &&
        compareSemVer(parsePlainSemVer(this.#status.latestVersion), this.#currentVersion) > 0,
    };
    return this.#status;
  }

  public async openReleasePage(): Promise<OpenManualUpgradePageResponse> {
    if (!this.#source.enabled) throw new Error("Public release page is not configured");
    await this.#openExternal(
      `https://github.com/${this.#source.owner}/${this.#source.repository}/releases/latest`,
    );
    return { apiVersion: IPC_API_VERSION, opened: true };
  }

  public async openDownload(): Promise<OpenManualUpgradePageResponse> {
    if (this.#status.downloadUrl === null) {
      throw new Error("No compatible installer is available");
    }
    await this.#openExternal(this.#status.downloadUrl);
    return { apiVersion: IPC_API_VERSION, opened: true };
  }

  #readPreferences(): UpdatePreferences {
    return this.#preferences?.read() ?? { skippedVersion: null, updatesDisabled: false };
  }

  #downloadUrl(version: string): string | null {
    const artifacts = this.#source.artifacts;
    if (artifacts === undefined) return null;
    const template =
      this.#platform === "darwin" && this.#architecture === "arm64"
        ? artifacts.macosArm64Dmg
        : this.#platform === "darwin" && this.#architecture === "x64"
          ? artifacts.macosX64Dmg
          : this.#platform === "win32" && this.#architecture === "x64"
            ? artifacts.windowsX64Installer
            : null;
    return template === null
      ? null
      : "https://github.com/" +
          this.#source.owner +
          "/" +
          this.#source.repository +
          "/releases/download/v" +
          version +
          "/" +
          template.replaceAll("$" + "{version}", version);
  }

  #homebrewCommand(available: boolean): string | null {
    const homebrew = this.#source.homebrew;
    if (!available || this.#platform !== "darwin" || homebrew === undefined) return null;
    return `brew upgrade --cask ${homebrew.tapOwner}/${homebrew.tapRepository}/${homebrew.caskSlug}`;
  }
}
