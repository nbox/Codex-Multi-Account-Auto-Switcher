# Installation

Switcher runs on macOS 26 Tahoe (Apple Silicon and Intel) and Windows 11 x64.

## Before installing

1. Install and open ChatGPT/Codex, then sign in. If Switcher cannot find Codex CLI, install a
   current Codex CLI release for your system.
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

Save both files in your Downloads folder. If you saved them elsewhere, open that folder in
Terminal or PowerShell instead of changing to Downloads.

On Mac, open **Terminal** from **Applications → Utilities** and run:

```sh
cd ~/Downloads
shasum -a 256 codex-multi-account-auto-switcher-*-macos-*.dmg
cat SHA256SUMS.txt
```

On Windows, open **Windows PowerShell** from the Start menu and run:

```powershell
Set-Location "$HOME\Downloads"
Get-FileHash .\codex-multi-account-auto-switcher-*-windows-x64-setup.exe -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
```

Compare the two hashes for the **same file name**. Uppercase and lowercase letters are
equivalent. If they differ, do not open the installer; download both files again from the same
release.

</details>

## Homebrew

Open **Terminal** from **Applications → Utilities** and run:

```sh
brew tap nbox/tap
brew trust --cask nbox/tap/codex-multi-account-auto-switcher
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

If your Homebrew version has no `brew trust` command, skip that line.

The application bundle is ad-hoc signed during packaging. The Cask visibly removes
`com.apple.quarantine` only from that installed bundle; it does not add a trusted certificate,
notarize the application, or modify another application. Homebrew also exposes the bundled
recovery command as `codex-routerctl`.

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
