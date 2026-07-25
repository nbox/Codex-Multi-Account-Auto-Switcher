export interface ReleaseMetadata {
  readonly schemaVersion: 1;
  readonly mode: "fixture" | "production";
  readonly github: {
    readonly owner: string;
    readonly repository: string;
    readonly defaultBranch: "main";
  };
  readonly homebrew: {
    readonly tapOwner: string;
    readonly tapRepository: string;
    readonly tapBranch: string;
    readonly caskSlug: string;
  };
  readonly product: {
    readonly productName: string;
    readonly applicationId: string;
    readonly bundleName: string;
    readonly executableName: string;
  };
  readonly version: {
    readonly manifestPath: "apps/desktop/package.json";
    readonly tagPrefix: "v";
  };
  readonly artifacts: {
    readonly macosArm64Dmg: string;
    readonly macosX64Dmg: string;
    readonly windowsX64Installer: string;
    readonly checksums: "SHA256SUMS.txt";
  };
  readonly releaseNotes: {
    readonly templatePath: string;
    readonly documentationPath: string;
  };
  readonly distribution: {
    readonly unsigned: true;
    readonly automaticUpdater: false;
    readonly publicReleaseEnabled: boolean;
  };
}

export interface ReleaseAsset {
  readonly name: string;
  readonly kind: "macos-arm64" | "macos-x64" | "windows-x64";
}

export interface PlannedAssets {
  readonly version: string;
  readonly assets: readonly ReleaseAsset[];
  readonly checksumsName: "SHA256SUMS.txt";
}
