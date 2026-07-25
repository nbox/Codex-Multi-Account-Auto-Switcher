# Manual updates

The application never downloads or installs an update automatically.

**Settings → Updates → Check** compares the installed version with the latest stable GitHub
Release. **Release page** opens the verified project release page in the default browser. The
application does not receive a download URL or installer payload through renderer IPC.

## Upgrade with Homebrew

```sh
brew update
brew upgrade --cask codex-multi-account-auto-switcher
```

Quit the application before upgrading, then start it and verify **Accounts**, **Routing**, and
**Integration**.

## Upgrade from a direct download

1. Leave the existing application data in place.
2. Quit Codex Multi-Account Auto-Switcher.
3. Open the [Latest Release](../../releases/latest) and download the artifact for the same operating
   system and architecture.
4. Verify it against `SHA256SUMS.txt`.
5. Replace the macOS application or run the Windows installer.
6. Start the application and check **Accounts**, **Routing**, and **Integration**.

Account metadata, encrypted credentials, quota history, routing history, preferences, and the
managed Codex binding live outside the application bundle. A normal upgrade does not delete them.
Database migrations are transactional.

## Rollback after a failed upgrade

1. Quit the new version.
2. Reinstall the previously working artifact only if its release notes confirm that it supports
   the current local database schema.
3. Do not delete the application-data directory.
4. Start the previous version and inspect **Diagnostics**.
5. If Codex is not connected, use **Integration → Repair** or the recovery CLI.

Do not use a destructive uninstall or Homebrew `--zap` when preserving data for rollback.

If a new release requires an irreversible data migration, its release notes must say so. Do not
downgrade across such a release until a documented recovery path is available.
