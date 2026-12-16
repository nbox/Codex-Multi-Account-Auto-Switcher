import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const projectRoot = path.resolve(import.meta.dirname, "../..");

describe("desktop packaging configuration", () => {
  it("prepares workspace contracts before compiling the desktop main process", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(projectRoot, "apps/desktop/package.json"), "utf8"),
    ) as { readonly scripts?: Record<string, string> };
    expect(manifest.scripts?.["build"]?.split(" && ").slice(0, 2)).toEqual([
      "corepack pnpm -w run build:contracts",
      "corepack pnpm run build:main",
    ]);
  });

  it.each([
    ["dist:mac", "--mac dmg --arm64 --x64"],
    ["dist:win", "--win nsis --x64"],
    ["pack:dir", "--dir"],
  ] as const)(
    "enters the desktop build before %s packaging and never publishes",
    async (script, target) => {
      const manifest = JSON.parse(
        await readFile(path.join(projectRoot, "apps/desktop/package.json"), "utf8"),
      ) as { readonly scripts?: Record<string, string> };
      expect(manifest.scripts?.[script]?.split(" && ")).toEqual([
        "corepack pnpm run build",
        `electron-builder --config electron-builder.config.mjs ${target} --publish never`,
      ]);
    },
  );

  it("includes only the three generated recovery CLI files", async () => {
    const configuration = (await import(
      pathToFileURL(path.join(projectRoot, "apps/desktop/electron-builder.config.mjs")).href
    )) as {
      readonly default: {
        readonly extraResources: readonly {
          readonly from: string;
          readonly to: string;
          readonly filter?: readonly string[];
        }[];
      };
    };
    const recovery = configuration.default.extraResources.find(
      (resource) => resource.to === "codex-routerctl",
    );

    expect(recovery?.from).toBe("build/codex-routerctl");
    expect(recovery?.filter).toEqual([
      "codex-routerctl",
      "codex-routerctl.cmd",
      "codex-routerctl.mjs",
    ]);
  });

  it("ships macOS first-launch help in the DMG without adding an executable", async () => {
    const desktopRoot = path.join(projectRoot, "apps/desktop");
    const { default: configuration } = (await import(
      pathToFileURL(path.join(desktopRoot, "electron-builder.config.mjs")).href
    )) as { readonly default: unknown };
    const shortcut = path.join(desktopRoot, "build", "First Launch Help.webloc");
    expect(configuration).toMatchObject({
      dmg: {
        title: "Install Codex Switcher ${shortVersion}${arch}",
        background: "build/dmg-background.png",
        contents: [
          { type: "file", y: 195 },
          { type: "link", path: "/Applications", y: 195 },
          { type: "file", path: shortcut, y: 258 },
        ],
      },
    });
    const shortcutSource = await readFile(shortcut, "utf8");
    expect(shortcutSource).toMatch(
      /<key>URL<\/key>\s*<string>https:\/\/support\.apple\.com\/en-nz\/102445#openanyway<\/string>/u,
    );
    for (const [fileName, width, height] of [
      ["dmg-background.png", 560, 384],
      ["dmg-background@2x.png", 1120, 768],
    ] as const) {
      const png = await readFile(path.join(desktopRoot, "build", fileName));
      expect(png.toString("ascii", 12, 16)).toBe("IHDR");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width, height]);
    }
  });

  it("defines ad-hoc-signed macOS and unsigned Windows targets from canonical metadata", async () => {
    const metadata = JSON.parse(
      await readFile(path.join(projectRoot, "release-metadata.json"), "utf8"),
    ) as Record<string, unknown>;
    const source = await readFile(
      path.join(projectRoot, "apps/desktop/electron-builder.config.mjs"),
      "utf8",
    );
    const [
      macIcon,
      windowsIcon,
      recoveryBuildSource,
      desktopManifest,
      desktopBootstrapSource,
      afterPackSource,
      developmentLauncherSource,
      developmentRuntimeSource,
      developmentStartSource,
    ] = await Promise.all([
      readFile(path.join(projectRoot, "apps/desktop/build/icon.icns")),
      readFile(path.join(projectRoot, "apps/desktop/build/icon.ico")),
      Promise.all([
        readFile(path.join(projectRoot, "apps/desktop/scripts/build-recovery-cli.mjs"), "utf8"),
        readFile(path.join(projectRoot, "apps/desktop/scripts/recovery-build-options.mjs"), "utf8"),
      ]).then((values) => values.join("\n")),
      readFile(path.join(projectRoot, "apps/desktop/package.json"), "utf8").then(
        (value) =>
          JSON.parse(value) as {
            readonly productName?: string;
            readonly scripts?: Record<string, string>;
          },
      ),
      readFile(path.join(projectRoot, "apps/desktop/main.cjs"), "utf8"),
      readFile(path.join(projectRoot, "apps/desktop/scripts/after-pack.cjs"), "utf8"),
      Promise.all([
        readFile(path.join(projectRoot, "scripts/prepare-macos-development-launcher.mjs"), "utf8"),
        readFile(
          path.join(projectRoot, "apps/desktop/development-launcher/electron-builder.config.mjs"),
          "utf8",
        ),
        readFile(path.join(projectRoot, "apps/desktop/development-launcher/main.cjs"), "utf8"),
        readFile(path.join(projectRoot, "apps/desktop/development-launcher/package.json"), "utf8"),
      ]).then((values) => values.join("\n")),
      Promise.all([
        readFile(path.join(projectRoot, "apps/desktop/scripts/build-development-main.mjs"), "utf8"),
        readFile(path.join(projectRoot, "scripts/prepare-macos-development-runtime.mjs"), "utf8"),
      ]).then((values) => values.join("\n")),
      readFile(path.join(projectRoot, "scripts/start-desktop-development.mjs"), "utf8"),
    ]);

    expect(["fixture", "production"]).toContain(metadata["mode"]);
    const distribution = metadata["distribution"] as Record<string, unknown>;
    expect(distribution).toMatchObject({
      unsigned: true,
      automaticUpdater: false,
    });
    expect(typeof distribution["publicReleaseEnabled"]).toBe("boolean");
    if (metadata["mode"] === "fixture") {
      expect(distribution["publicReleaseEnabled"]).toBe(false);
    }
    expect(source).toContain('arch: ["arm64", "x64"]');
    expect(source).toContain('target: "dmg"');
    expect(source).toContain('target: "nsis"');
    expect(source).toContain("executableName: product.bundleName");
    expect(source).toContain("executableName: product.executableName");
    const { default: configuration } = (await import(
      pathToFileURL(path.join(projectRoot, "apps/desktop/electron-builder.config.mjs")).href
    )) as { readonly default: unknown };
    expect(configuration).toMatchObject({
      appId: "com.codexswitcher.desktop",
      productName: "Codex Switcher",
      protocols: [{ name: "Codex Switcher", schemes: ["codex-switcher"] }],
      mac: { icon: "build/icon.icns" },
      dmg: { icon: "build/icon.icns" },
      win: { icon: "build/icon.ico" },
      nsis: { installerIcon: "build/icon.ico", uninstallerIcon: "build/icon.ico" },
    });
    expect(source).toContain("identity: null");
    expect(source).toContain('afterPack: "scripts/after-pack.cjs"');
    expect(source).toContain("writeUpdateInfo: false");
    expect(source).toContain("differentialPackage: false");
    expect(source).toContain("packElevateHelper: false");
    expect(source).toContain("deleteAppDataOnUninstall: false");
    expect(source).toContain('from: "build/codex-routerctl"');
    expect(source).toContain('to: "codex-routerctl"');
    expect(source).toContain('from: "build/licenses"');
    expect(source).toContain('to: "licenses"');
    expect(source).toContain('"main.cjs"');
    expect(source).not.toContain("keychain-vault-migration");
    expect(source).not.toContain("migrate-macos-development-keychain");
    expect(desktopManifest.scripts?.["build"]).toContain("build:recovery-cli");
    expect(desktopManifest.scripts?.["build"]).toContain("build:licenses");
    expect(desktopManifest.scripts?.["build"]).toContain("build:development-main");
    expect(desktopManifest.productName).toBe("Codex Switcher");
    const product = metadata["product"] as Record<string, unknown>;
    expect(product).toMatchObject({
      productName: "Codex Switcher",
      applicationId: "com.codexswitcher.desktop",
      bundleName: "Codex Multi-Account Auto-Switcher",
      executableName: "codex-multi-account-auto-switcher",
    });
    expect(desktopBootstrapSource).toContain("app.setName(SAFE_STORAGE_APPLICATION_NAME)");
    expect(desktopBootstrapSource).toContain('"Codex Switcher"');
    expect(desktopBootstrapSource).toContain('electron.app.setPath(\n    "userData"');
    expect(desktopBootstrapSource).toContain('"Codex Multi-Account Auto-Switcher"');
    expect(developmentLauncherSource).toContain('productName: "Codex Switcher"');
    expect(developmentLauncherSource).toContain('app.setName("Codex Switcher")');
    expect(developmentLauncherSource).toContain("com.codexswitcher.desktop.development.launcher");
    expect(developmentLauncherSource).toContain("npmRebuild: false");
    expect(developmentLauncherSource).not.toContain("electronDist");
    expect(developmentLauncherSource).toContain('"packageManager": "pnpm@10.34.5"');
    expect(developmentLauncherSource).toContain("registerWithLaunchServices !== false");
    expect(developmentLauncherSource).toContain("launcher-metadata.json");
    expect(developmentLauncherSource).toContain("lsregister");
    expect(developmentLauncherSource).toContain('schemes: ["codex-switcher-dev"]');
    expect(developmentLauncherSource).toContain(
      'CODEX_SWITCHER_PROTOCOL_SCHEME = "codex-switcher-dev"',
    );
    expect(developmentLauncherSource).toContain("afterPack:");
    expect(developmentLauncherSource).toContain("development-runtime.json");
    expect(developmentLauncherSource).toContain('["--verify", "--deep", "--strict"');
    expect(developmentRuntimeSource).toContain('external: ["electron"]');
    expect(developmentRuntimeSource).toContain('"Library", "Caches", "Codex Switcher"');
    expect(developmentRuntimeSource).toContain('"build", "development-runtime", "main"');
    expect(developmentStartSource).toContain("macosRuntime?.applicationDirectory");
    expect(developmentStartSource).toContain(
      'CODEX_SWITCHER_PROTOCOL_SCHEME = "codex-switcher-dev"',
    );
    expect(developmentStartSource).toContain('spawnSync("/usr/bin/open"');
    expect(developmentStartSource).toContain('"/usr/bin/pkill"');
    expect(developmentStartSource).toContain("the stalled development process was stopped");
    expect(recoveryBuildSource).toContain('format: "esm"');
    expect(recoveryBuildSource).toContain("bundle: true");
    expect(recoveryBuildSource).toContain("ELECTRON_RUN_AS_NODE=1 exec");
    expect(recoveryBuildSource).toContain('set "ELECTRON_RUN_AS_NODE=1"');
    expect(recoveryBuildSource).toContain("codex-routerctl.mjs");
    expect(source).not.toContain("codesign");
    expect(source).not.toContain("notarize");
    expect(afterPackSource).toContain('import("@electron/osx-sign")');
    expect(afterPackSource).toContain('identity: "-"');
    expect(afterPackSource).toContain("identityValidation: false");
    expect(afterPackSource).toContain('timestamp: "none"');
    expect(afterPackSource).toContain("strictVerify: true");
    expect(afterPackSource).not.toContain('"--deep"');
    expect(afterPackSource).not.toContain("security find-identity");
    expect(afterPackSource).not.toContain("notarytool");
    expect(macIcon.subarray(0, 4).toString("ascii")).toBe("icns");
    expect([...windowsIcon.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
  });
});
