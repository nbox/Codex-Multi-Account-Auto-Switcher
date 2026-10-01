# Uninstall and recovery

## Before uninstalling

Open **Integration** and choose **Disconnect**. This restores the Codex configuration that existed
before the application connected it and reverses any chat-provider migration. If the desktop UI
cannot start, fully quit Codex Desktop and every Codex CLI process, then run:

```sh
codex-routerctl history-status
codex-routerctl history-reverse --yes
codex-routerctl disconnect
codex-routerctl doctor
```

If disconnect reports configuration drift, run the non-destructive doctor first and then use the
appropriate **Repair** action.

From a source checkout with dependencies installed, the equivalent commands are:

```sh
corepack pnpm recovery:status
corepack pnpm recovery:doctor
corepack pnpm recovery:history:status
corepack pnpm recovery:history:assess
corepack pnpm recovery:history:reverse
corepack pnpm recovery:disconnect
```

For a direct macOS installation, replace `codex-routerctl` with:

```text
/Applications/Codex Multi-Account Auto-Switcher.app/Contents/Resources/codex-routerctl/codex-routerctl
```

On Windows, the launcher is
`resources\codex-routerctl\codex-routerctl.cmd` inside the installed application directory.

## macOS

Quit the application, then remove it from `/Applications`. A normal Homebrew uninstall also keeps
application data:

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

Use `--zap` only when intentionally deleting local accounts, encrypted credentials, history,
preferences, logs, and saved state.

Before uninstalling, also review **Storage → Recovery snapshots**. Cleanup snapshots stored in an
external folder are not part of the application data directory and are not removed by Homebrew,
the Windows uninstaller, or `--zap`.

## Windows

Quit the application and uninstall it from **Installed apps**. The NSIS uninstaller is explicitly
configured to preserve application data. Delete the application-data directory separately only
when a complete data removal is intended.

## Recovery commands

Repair never requires account credentials in the renderer. Use **Integration → Repair** or:

```sh
codex-routerctl status
codex-routerctl doctor
codex-routerctl repair
```

Available commands:

- `status`: report the managed binding and router state as JSON.
- `doctor`: add redacted Codex CLI discovery information.
- `disconnect`: restore the saved native Codex configuration.
- `repair`: restore a damaged or orphaned managed binding to a safe state.
- `export`: print a redacted diagnostic JSON document.
- `export --output /absolute/path/report.json`: save that document with private permissions.
- `history-status`: report aggregate native/product chat-provider counts and recovery state.
- `history-assess`: validate the interrupted journal, referenced backup, provider consistency,
  SQLite integrity, and files changed since the backup without writing anything.
- `history-preview`: preview the native-to-product migration without writing.
- `history-apply --yes`: migrate matching chat metadata after Codex is fully closed.
- `history-reverse --yes`: return product-tagged chat metadata to the native provider.
- `history-adopt --yes`: when `history-assess` reports `adoptable: true`, keep the verified current
  history, retain the backup, and remove only the interrupted transaction journal.
- `history-restore --yes`: restore the exact checksum-verified backup for an interrupted operation,
  or the latest verified backup when no transaction is active. This exact restore can replace
  local chats appended after the backup was created.

History commands never print chat titles, prompts, session identifiers, or local paths. Write
commands refuse to run unless the exact detected Codex Desktop and Codex CLI executables are
closed. They update only `model_provider` metadata, create a private backup first, verify JSONL and
SQLite results, and roll back automatically on failure.

Switcher retains one verified rollback snapshot because only the latest snapshot can be restored.
Session JSONL files are snapshotted with filesystem links before their paths are atomically
replaced, avoiding duplicate multi-gigabyte copies; SQLite files and sidecars are copied because
SQLite updates them in place. Before a history mutation, Switcher removes only its own strictly
identified incomplete snapshots, prunes older verified snapshots, and checks that enough space
remains for the largest rewrite plus a safety reserve. An `insufficient-storage` failure happens
before chat metadata is changed.

The CLI `connect` command is intended for a running managed router and requires explicit consent
plus process-environment connection credentials. Prefer **Integration → Connect Codex** for normal
use.

## Common failures

### Codex keeps reconnecting or the chat list looks empty after connecting

Do not delete `~/.codex`, Codex databases, or session files.

1. Start Switcher and verify that its router is running. From a source checkout, use
   `npm run dev`; this starts an independent development process that survives a Codex
   restart.
2. If Switcher cannot start or the router remains unavailable, restore the native configuration
   with `codex-routerctl disconnect` or `corepack pnpm recovery:disconnect`.
3. Fully quit and reopen Codex.

A stopped router explains repeated reconnect attempts while the managed provider is active.
Separately, current Codex Desktop builds can filter the visible chat list by `model_provider`, so
native-provider chats may look absent while the managed provider is selected. Use the explicit
**Make existing chats visible and restart Codex** action on the Integration screen. It closes
Codex gracefully, creates a private backup, changes only the provider metadata, verifies the
result, and reopens Codex.

To return to the native provider, prefer **Disconnect / restore native configuration and chats**.
Without the UI, fully close Codex, run `codex-routerctl history-reverse --yes`, then
`codex-routerctl disconnect`, and reopen Codex.

If Codex does not finish its graceful shutdown in time, Switcher still restores the native
configuration atomically but leaves chat metadata unchanged. The Integration screen reports the
exact desktop outcome and keeps the chat-only recovery action available. Fully close Codex, retry
that action, and then reopen Codex; Switcher never force-quits the application.

Restoring the native provider from automatic mode does not transfer the currently routed account.
Managed interface sign-ins and **Native manual** switches install a complete credential while
Codex is stopped and keep a protected rollback value. Returning to automatic mode restores the
native baseline as part of the guarded transition and then installs the selected interface account.
Recovery may refresh a credential rather than restore its original bytes. If the mode
panel reports that recovery is required, choose **Automatic switching** to run that encrypted
rollback before attempting any manual edit.

If `history-status` reports `repairRequired`, do not edit JSONL or SQLite manually. First run the
read-only `codex-routerctl history-assess`. If it reports `adoptable: true`, fully close Codex and
run `codex-routerctl history-adopt --yes`; this preserves chats appended after the backup. Use
`history-restore --yes` only when safe adoption is unavailable and you accept that post-backup
local history can be replaced. Recheck `history-status` before choosing apply or reverse again. An
invalid journal or missing referenced backup fails closed instead of guessing another backup.

When the Integration screen reports a recovery failure, keep the displayed support code and save
the redacted diagnostic bundle from **Diagnostics** before retrying. The expandable manual-recovery
panel repeats the safe command order. Reinstalling Codex is not a recovery step: Switcher does not
modify the Codex executable, and reinstalling it does not restore provider metadata or the managed
configuration.

If the support code ends in `backup:insufficient-storage`, free disk space and retry. Do not delete
`~/.codex/sessions`. Old verified Switcher snapshots are pruned automatically before the next
confirmed history mutation; incomplete product-owned snapshots are also removed automatically.

### Protected credential vault is locked on macOS

Choose **Open Keychain Access** in the startup dialog. On newer macOS versions, the system may first
offer **Open Passwords** or **Open Keychain Access**; choose the latter. Select the **login**
keychain, find **Codex Switcher Safe Storage**, and open the item by double-clicking it or using the
information button. Review **Access Control**, allow Codex Switcher, save the change, close Keychain
Access, and start Switcher again. Right-clicking the row exposes only copy/delete actions and does
not open Access Control.

Do not copy or delete **Codex Switcher Safe Storage**, and do not delete the application-data
directory. The Keychain item protects the key used to decrypt the existing account vault; deleting
it can make the saved credentials unrecoverable. Codex Switcher can open Keychain Access but macOS
does not provide a supported link directly to that individual item. The startup dialog deliberately
does not offer an automatic retry because macOS can cache the denied access decision; restart the
app explicitly after saving Access Control.

### Router stopped

Start Codex Multi-Account Auto-Switcher and check **Dashboard**. If the status remains offline,
quit the application completely from the tray and restart it.

### Invalid or expired account

Open **Dashboard**, choose **Re-authenticate**, then **Test**. Automatic routing excludes an account
that requires re-authentication.

### Codex configuration changed

Run `codex-routerctl doctor`. Do not overwrite a configuration-drift warning blindly. Use
**Integration → Disconnect / restore native**, inspect the restored Codex configuration, and
connect again.

### OAuth callback port in use

Quit the process using local port `1455`, then retry **Add account**. The authorization callback
listener accepts only the expected loopback path and closes when the flow completes.

### No eligible account

Open **Dashboard** and review disabled, cooling-down, quota-exhausted, or re-authentication-required
states. Re-enable or re-authenticate an account, wait for the displayed reset/cooldown, or switch
from an unavailable manual pin to **Automatic**.

### “Database schema is newer than supported”

The application binary is older than the existing local data. Install the current or a newer
build. Do not delete the application-data directory and do not reuse an older DMG from a previous
development run. The startup check is read-only and leaves the newer database unchanged.

## Local data locations

- macOS: `~/Library/Application Support/Codex Multi-Account Auto-Switcher`
- Windows: `%APPDATA%\Codex Multi-Account Auto-Switcher`

Removing these directories permanently deletes local account metadata, the encrypted credential
vault, quota/routing history, preferences, logs, integration backups, default-location cleanup
snapshots, and router identity. Disconnect Codex first and keep a backup if recovery may be
required. See [Codex storage cleanup](storage-cleanup.md) before deleting an external snapshot.

Diagnostic exports are explicit, secret-redacted, and local. Crash dumps and bounded JSON logs are
stored locally and are never uploaded automatically.
