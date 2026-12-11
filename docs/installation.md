# Installation

Switcher runs on macOS 26 Tahoe (Apple Silicon and Intel) and Windows 11 x64.

## Before installing

1. Install and open [Codex](https://openai.com/codex/), then sign in. Switcher can use the CLI
   bundled with the desktop app. A separate CLI is not a first-use requirement. If Switcher
   cannot find Codex, update the desktop app and open it once before trying again.
2. Open [Latest Release](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest).
3. Under **Assets**, download `SHA256SUMS.txt` and the installer matching your computer:

   | Computer               | File ending             |
   | ---------------------- | ----------------------- |
   | Mac with Apple Silicon | `macos-arm64.dmg`       |
   | Mac with Intel         | `macos-x64.dmg`         |
   | Windows 11 x64         | `windows-x64-setup.exe` |

   If you are not sure which Mac you have, choose **Apple menu → About This Mac**. An Apple
   **Chip** means Apple Silicon; an Intel **Processor** means Intel.

4. Verify the installer using the steps below, then follow [Mac](#direct-macos-download) or
   [Windows](#windows).

<details>
<summary>How to verify the downloaded installer</summary>

Save the installer and `SHA256SUMS.txt` from the same release in the same folder. The commands
below check only the installer you choose, even if other versions are in that folder.

On Mac, open **Terminal** from **Applications → Utilities**, paste this block, and choose your DMG:

```sh
(
  set -eu
  installer="$(osascript -e 'POSIX path of (choose file with prompt "Choose the Switcher DMG")')"
  cd -- "${installer%/*}"
  name="${installer##*/}"
  row="$(awk -v name="$name" '$2 == name { print; count++ } END { if (count != 1) exit 1 }' SHA256SUMS.txt)" ||
    { printf '%s\n' 'No unique checksum for this file. Download both files again.' >&2; exit 1; }
  printf '%s\n' "$row" | shasum -a 256 -c
)
```

On Windows, right-click the EXE in File Explorer and choose **Copy as path**. Open **Windows
PowerShell** from the Start menu, paste the block below, then paste the copied path at the prompt:

```powershell
$installer = (Read-Host 'Paste the path to the Switcher installer').Trim().Trim('"')
$file = Get-Item -LiteralPath $installer -ErrorAction Stop
$manifest = Join-Path $file.DirectoryName 'SHA256SUMS.txt'
$rows = @(Get-Content -LiteralPath $manifest -ErrorAction Stop | Where-Object {
    $_ -cmatch '^([0-9a-f]{64}) {2}(.+)$' -and $Matches[2] -ceq $file.Name
})
if ($rows.Count -ne 1) { throw 'No unique checksum for this file. Download both files again.' }
if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ine $rows[0].Substring(0, 64)) {
    throw 'Checksum mismatch. Do not run this installer.'
}
Write-Output "$($file.Name): OK"
```

Continue only if the command ends with `OK`. If it fails, do not open the installer. Download both
files again from the same release.

</details>

## Homebrew

If you don't have [Homebrew](https://brew.sh/), install it first and follow its Terminal setup
instructions. The Cask installs the same ad-hoc-signed Mac app from GitHub Releases. It removes the
download quarantine from that bundle only; it does not add a trusted signature or notarization.
Open **Terminal** from **Applications → Utilities** and run:

```sh
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

Homebrew also makes the bundled recovery tool available as `codex-routerctl`.

Open **Codex Multi-Account Auto-Switcher** from **Applications** after installation.

## Direct macOS download

1. Open the verified DMG.
2. Drag **Codex Multi-Account Auto-Switcher** into **Applications**.
3. Open **Applications** in Finder and launch Switcher from there.

<details>
<summary>Mac says it cannot verify the app</summary>

The app is not notarized and its ad-hoc signature does not identify a trusted publisher. If the
checksum matches, try opening it once, then go to **System Settings → Privacy & Security**. Find
the notice about Switcher, click **Open Anyway**, and confirm. Do not turn off system-wide
protection.

</details>

## Windows

1. Open the verified `windows-x64-setup.exe`.
2. Follow the installer and open Switcher from the Start menu.
3. Add an account and open **Codex integration**. When the Windows profile needs one-time setup,
   confirm local file storage and click **Set up and connect**. Switcher sets up the profile and
   reopens Codex. For a profile already set up, use **Connect Codex**.

If Windows shows **Windows protected your PC**, the installer has no publisher signature. Only
after verifying its checksum, choose **More info → Run anyway** if available.

<details>
<summary>Windows: what changes during sign-in setup</summary>

On Windows, both **Native manual** switching and an automatic-mode interface sign-in use the
Codex file credential store. With your consent, Switcher sets `cli_auth_credentials_store = "file"`
in your user profile. This setting stays in the user profile after successful setup.
Codex stores its sign-in in `auth.json` without encryption; treat that file like a password.
Switcher does not copy data out of Windows Credential Manager or override an administrator-enforced store.

</details>

After installation, continue with [Getting started](getting-started.md). If Switcher does not
open, see [Recovery](uninstall-and-recovery.md#if-switcher-wont-open) or
[восстановление на русском](recovery.ru.md).
