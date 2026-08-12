const { readdirSync } = require("node:fs");
const path = require("node:path");

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;

  const appName = readdirSync(context.appOutDir).find((entry) => entry.endsWith(".app"));
  if (appName === undefined) {
    throw new Error(`Packaged macOS application is missing from ${context.appOutDir}`);
  }

  const appPath = path.join(context.appOutDir, appName);
  const { signAsync } = await import("@electron/osx-sign");
  await signAsync({
    app: appPath,
    identity: "-",
    identityValidation: false,
    optionsForFile: () => ({
      hardenedRuntime: false,
      timestamp: "none",
    }),
    platform: "darwin",
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    strictVerify: true,
  });
};
