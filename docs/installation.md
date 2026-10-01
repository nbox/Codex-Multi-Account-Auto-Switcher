# Installation

Version 1 targets macOS 26 Tahoe (arm64 and x64) and Windows 11 x64, matching the current Codex CLI
support policy. macOS application bundles use an ad-hoc integrity signature without an Apple
Developer ID and are not notarized. Windows installers are unsigned.

## Before installing

1. Install a current Codex CLI release supported by your operating system.
2. Open the [Latest Release](../../releases/latest).
3. Download the platform artifact and `SHA256SUMS.txt`.
4. Verify the checksum before opening the artifact.

On macOS:

```sh
shasum -a 256 -c SHA256SUMS.txt
```

On Windows PowerShell, compare:

```powershell
Get-FileHash .\codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
```

## Homebrew

Use the tap command shown in the Latest Release, then install:

```sh
brew install --cask codex-multi-account-auto-switcher
```

The application bundle is ad-hoc signed during packaging. The Cask visibly removes
`com.apple.quarantine` only from that installed bundle; it does not add a trusted certificate,
notarize the application, or modify another application. Homebrew also exposes the bundled
recovery command as `codex-routerctl`.

Start the application:

```sh
open -a "Codex Multi-Account Auto-Switcher"
```

## Direct macOS download

Choose the artifact that matches the Mac:

- Apple Silicon: `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`
- Intel: `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`

After verifying the checksum, open the DMG and copy the application to `/Applications`. Direct
downloads do not run the Homebrew postflight. If Gatekeeper blocks first launch:

1. In Finder, Control-click the application and choose **Open**, then confirm **Open**; or
2. Open **System Settings → Privacy & Security**, find the blocked-application notice, and choose
   **Open Anyway**.

Only bypass Gatekeeper after the checksum matches the release. The application remains unsigned
by a trusted publisher; the existing ad-hoc signature does not establish publisher identity. As
an alternative to the two UI options above, remove quarantine only from the verified installed
bundle:

```sh
xattr -dr com.apple.quarantine "/Applications/Codex Multi-Account Auto-Switcher.app"
```

## Windows

Download `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe`, verify its checksum,
and run it. Because the installer is unsigned, Windows may show **Windows protected your PC**.
After confirming the checksum, choose **More info → Run anyway**.

The installer is per-user, creates Start menu and optional desktop shortcuts, and preserves
application data when uninstalled.

On Windows, both **Native manual** switching and an automatic-mode interface sign-in require the
Codex file credential store. Configure it before connecting or switching accounts. Add this line
to `%USERPROFILE%\.codex\config.toml`:

```toml
cli_auth_credentials_store = "file"
```

Restart Codex after saving the file. Automatic requests use the local router, but native features
such as dictation still depend on Codex's own sign-in. Switcher cannot safely manage a credential
kept only in an unsupported keyring; a blocked action should be resolved through its displayed
guidance, not by deleting account data.

After installation, continue with [Getting started](getting-started.md).
