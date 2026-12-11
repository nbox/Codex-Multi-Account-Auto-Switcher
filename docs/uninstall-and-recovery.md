# Uninstall and recovery

[Инструкция по восстановлению на русском](recovery.ru.md)

## If Codex stops responding

1. Open Switcher. If its window is closed, click the Switcher icon in the menu bar or system tray.
2. Open **Codex integration**. If it says the router is stopped, quit Switcher from the menu bar
   or system tray and open it again.
3. If you see **Repair binding**, tick the consent box and click **Repair binding**. To keep using
   Switcher, connect Codex again if the screen now says **Not connected**.
4. Open Codex and send a short message. To use Codex without Switcher, follow the steps below.

If the chat list looks empty but Codex can send messages, use the **Chat visibility** section on
the same screen. **Migrate chats and restart** makes existing chats visible while connected.
**Restore native chats**, when shown, returns previously migrated chats to the native provider.
Save active work before choosing either action.

If Switcher says a separate Codex session is still running, finish or close that session in
Terminal or your editor, then click **Check processes again**. Choose the account or mode again
after the warning clears. This check does not change accounts.

If a chat move ran out of disk space, free up space and click **Check recovery options** in the
chat history warning. The check can take a few minutes. If **Repair and continue** is offered,
it keeps the verified current history. Only restore an older backup if you understand that it
can replace newer chats. Checking recovery options doesn't switch accounts.

## Return to Codex without Switcher

1. Finish or pause active tasks. If Codex is part of ChatGPT, restarting Codex closes ChatGPT too.
2. In Switcher, open **Codex integration** and click **Disconnect / restore native**. If Switcher
   is already disconnected and you want to change accounts, choose **Native manual** instead.
3. Choose an account and click **Use and restart Codex**. If Codex does not reopen, start it yourself
   from Applications on Mac or from the Start menu on Windows.
4. Send a short message in Codex. If Codex asks you to sign in, do it in Codex.

If you see **Open Codex without Switcher** instead of the account picker, use that button. If
previously migrated chats are missing, click **Restore native chats** in **Chat visibility** when
that action is offered. After Codex works without Switcher, quit Switcher before uninstalling.

## If Switcher won't open

The recovery tool is included with the installer. You don't need npm, Node.js, or the source code.
Start with `doctor`, which reports the state without changing the Codex configuration. Use
`disconnect` only if you want to restore the previous Codex configuration.

**Before running `disconnect`:** save your work, fully quit ChatGPT/Codex and Switcher, and stop
any Codex commands or VS Code Codex sessions. Open Terminal or PowerShell **outside Codex**.

<details>
<summary>Mac — installed from a DMG</summary>

Open **Terminal** from **Applications → Utilities**. If you installed Switcher outside
Applications, replace the path up to `.app` with the actual location. Check the connection:

```sh
"/Applications/Codex Multi-Account Auto-Switcher.app/Contents/Resources/codex-routerctl/codex-routerctl" doctor
```

Only if you want to disconnect Switcher:

```sh
"/Applications/Codex Multi-Account Auto-Switcher.app/Contents/Resources/codex-routerctl/codex-routerctl" disconnect
```

</details>

<details>
<summary>Mac — installed with Homebrew</summary>

Open **Terminal** from **Applications → Utilities**. If Terminal says `command not found`, use
the full Mac path above if the app is in Applications. Check the connection:

```sh
codex-routerctl doctor
```

Only if you want to disconnect Switcher:

```sh
codex-routerctl disconnect
```

</details>

<details>
<summary>Windows — installed from the EXE</summary>

1. Right-click the Switcher shortcut and open **Properties**. Click **Open File Location** to
   open the folder containing the installed program.
2. Open **resources**, then **codex-routerctl**. Click the File Explorer address bar, type
   `powershell`, and press **Enter**.
3. Check the connection:

   ```powershell
   .\codex-routerctl.cmd doctor
   ```

4. Only if you want to disconnect Switcher:

   ```powershell
   .\codex-routerctl.cmd disconnect
   ```

</details>

If `disconnect` reports `not-connected`, reopen Codex and send a short message. If it reports
an error or Codex still cannot connect, keep the error and request help. Do not delete the Codex
profile, configuration, sign-in files, or chat database. Reinstalling Codex does not undo the
Switcher settings.

<details>
<summary>Running from a source checkout</summary>

Only if you cloned this project and installed its dependencies: open an independent terminal at
the repository root. Check the connection:

```sh
corepack pnpm recovery:doctor
```

Only if you want to disconnect Switcher, close Codex and Switcher as described above, then run:

```sh
corepack pnpm recovery:disconnect
```

</details>

## macOS

Quit the application, then remove it from `/Applications`. A normal Homebrew uninstall also keeps
application data:

```sh
brew uninstall --cask nbox/tap/codex-multi-account-auto-switcher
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

<details>
<summary>Advanced commands and what they do</summary>

Use the launcher for your platform [above](#if-switcher-wont-open). Keep the launcher path
and replace `doctor` with the subcommand below:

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

</details>

## Common failures

### Codex keeps reconnecting or the chat list looks empty after connecting

Follow [If Codex stops responding](#if-codex-stops-responding) first. If Switcher will not launch,
use the [installed recovery tool](#if-switcher-wont-open). Do not delete the Codex profile or chats.

<details>
<summary>When a chat-visibility recovery was interrupted</summary>

If chats still look missing after disconnecting and `history-status` shows records under
`reverse`, prefer **Restore native chats** in Switcher. If Switcher will not open, fully close
Codex and use the platform's recovery launcher with `history-reverse --yes` to return the tagged
chats to the native provider.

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

If the chat history says repair is required, use **Check recovery options** in Switcher first.
If Switcher won't open, run only the assessment for your installation below. It reads the
recovery state without modifying chats. Do not edit JSONL or SQLite files by hand.

<details>
<summary>Mac — DMG</summary>

Open Terminal. For the default installation in Applications, run:

```sh
"/Applications/Codex Multi-Account Auto-Switcher.app/Contents/Resources/codex-routerctl/codex-routerctl" history-assess
```

</details>

<details>
<summary>Mac — Homebrew</summary>

Open Terminal and run:

```sh
codex-routerctl history-assess
```

</details>

<details>
<summary>Windows — EXE</summary>

Open PowerShell in the [installed recovery tool folder](#if-switcher-wont-open), then run:

```powershell
.\codex-routerctl.cmd history-assess
```

</details>

If the assessment reports `adoptable: true`, **Repair and continue** keeps newer chats. If the
app won't open, share the assessment result through a private support channel before applying
a command that writes history. Restoring a backup can replace chats written after that backup.

When the Integration screen reports a recovery failure, keep the support code. If Switcher opens,
go to **Diagnostics → Save diagnostic bundle** before requesting help.

If the support code ends in `backup:insufficient-storage`, free disk space and retry. Do not delete
`~/.codex/sessions`. Old verified Switcher snapshots are pruned automatically before the next
confirmed history mutation; incomplete product-owned snapshots are also removed automatically.

</details>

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

Open **Codex integration**. If **Repair binding** is shown, use it before reconnecting. If repair
fails, keep the error and [run the installed tool's read-only check](#if-switcher-wont-open).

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
