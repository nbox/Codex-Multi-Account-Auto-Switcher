${releaseMarker}

# Codex Multi-Account Auto-Switcher ${version}

${summary}

## Downloads

- [macOS Apple Silicon](${macosArm64Url})
- [macOS Intel](${macosX64Url})
- [Windows x64](${windowsX64Url})
- [SHA256SUMS.txt](${checksumsUrl})
- [Source code for this release](${sourceUrl})

## Install and first use

On Mac, verify the checksum and drag Switcher from the DMG into **Applications**. On Windows,
verify the checksum and run the EXE.

Open Switcher, choose **Dashboard → Add account**, and sign in through your browser. Open
**Codex integration** to connect. On Windows, **Set up and connect** also configures file-based
sign-in after you consent.

[Get started with Switcher](${documentationUrl}).

### Homebrew (macOS)

If Homebrew is installed, run this in Terminal to install the version available in the [Switcher tap](${homebrewInstructionsUrl}):

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## Important

The macOS build has an ad-hoc signature and is not notarized. The Windows installer is unsigned.
Verify `SHA256SUMS.txt` before following any Gatekeeper or SmartScreen prompt.

## Changes

${changes}
