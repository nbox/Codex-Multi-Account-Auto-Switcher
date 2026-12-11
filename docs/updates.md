# Manual updates

Open **Settings → Updates → Check**. If a newer version is available, click **Release page**.
Switcher does not download or install updates automatically. If you installed with Homebrew,
use [the Homebrew steps](#upgrade-with-homebrew) instead.

To check or download a version of **Codex itself**, open **Codex versions** in Switcher.

## Upgrade from a direct download

1. Finish or pause Codex work that uses Switcher. Quit Switcher from the menu bar or system tray.
2. From [Latest Release](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest),
   download the installer for the same system and CPU and download `SHA256SUMS.txt`.
3. [Verify the installer](installation.md#before-installing).
4. On Mac, open the DMG and drag Switcher into **Applications**. Choose **Replace**. On Windows,
   run the new installer.
5. Open Switcher. Check that your accounts appear in **Dashboard**. If you use automatic
   switching, check **Codex integration** and send a short message in Codex.

A normal update keeps your accounts, saved sign-in, and settings. Do not uninstall or delete
application data first.

## Upgrade with Homebrew

Only follow these steps if you already installed Switcher from the project's Homebrew tap.

1. Finish or pause Codex work that uses Switcher. Quit Switcher from the menu bar.
2. Open **Terminal** from **Applications → Utilities** and run:

   ```sh
   brew update
   brew upgrade --cask nbox/tap/codex-multi-account-auto-switcher
   ```

3. Open Switcher from Applications. Check your accounts and, if you use automatic switching,
   send a short message in Codex.

## Rollback after a failed upgrade

1. Quit the new version.
2. Check the release notes before reinstalling the previous version. If they don't confirm
   that it can read your current Switcher data, stop and use the recovery guide below.
3. Open the previous version. If Codex no longer connects or Switcher cannot open, follow
   [Recovery](uninstall-and-recovery.md) or [восстановление на русском](recovery.ru.md).

Do not use a destructive uninstall or Homebrew `--zap` when preserving data for rollback.

If a new release requires an irreversible data migration, its release notes must say so. Do not
downgrade across such a release until a documented recovery path is available.
