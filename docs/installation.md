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

Only use Homebrew if the release lists a tap and an install command. Copy the full command from
that release. If no tap is listed, use the DMG instead.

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
3. Before connecting Codex, follow the sign-in setup below.

If Windows shows **Windows protected your PC**, the installer has no publisher signature. Only
after verifying its checksum, choose **More info → Run anyway** if available.

<details>
<summary>Windows: set up the Codex credential store</summary>

On Windows, both **Native manual** switching and an automatic-mode interface sign-in need this
setting. Set it before connecting Switcher.

1. Close ChatGPT/Codex.
2. Press **Win + R**, enter `notepad "%USERPROFILE%\.codex\config.toml"`, and press **Enter**.
3. Add the line below **above the first line beginning with `[`**. If
   `cli_auth_credentials_store` is already set at the top of the file, replace that setting
   instead of adding it twice.
4. Save the file, open Codex, and sign in again if asked.

```toml
cli_auth_credentials_store = "file"
```

</details>

After installation, continue with [Getting started](getting-started.md). If Switcher does not
open, see [Recovery](uninstall-and-recovery.md#if-switcher-wont-open) or
[восстановление на русском](recovery.ru.md).
