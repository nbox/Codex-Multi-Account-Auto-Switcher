# Privacy

Codex Multi-Account Auto-Switcher is a local desktop application. It has no analytics service,
telemetry endpoint, advertising SDK, cloud database, or automatic crash-upload service.

## Data stored locally

The application may store:

- account email/display/workspace metadata and enabled/health state;
- OAuth access, refresh, and identity tokens in an encrypted vault;
- in native-manual mode, one OS-encrypted rollback copy of the pre-mode Codex file credential;
- up to eight recent normalized quota snapshots per account and model family;
- bounded local routing and numeric response-token statistics within a configurable disk budget
  (100 MiB by default; available limits are 50, 100, 250, and 500 MiB);
- routing, notification, launch-at-login, and compatibility preferences;
- a private local-router identity;
- reversible Codex configuration backups and binding state;
- user-requested Codex cleanup recovery snapshots containing exact selected local chat files;
- bounded, secret-redacted application logs and local Electron crash files.

Prompts, responses, source files, upstream response identifiers, and raw upstream payloads are not
stored in usage history. Token totals cover only automatic-router traffic; native-manual Codex
traffic is not observable by Switcher. When the configured budget is exceeded, the oldest
completed request groups and their associated routing and token records are removed first. A
recent in-progress request is not removed by automatic retention.

The Storage screen reads bounded chat titles and workspace folder names locally so the user can
identify cleanup targets. These values and chat contents are excluded from application logs and
diagnostic exports. A cleanup recovery snapshot necessarily contains the original selected chat
files, including their conversation content, and remains local in the application data directory
or the folder explicitly selected by the user.

In native-manual mode, the application reads the current local Codex file credential to identify
the account actually used by Codex. Credentials for an already managed account may be synchronized
into the encrypted vault. A previously unmanaged account is added only after the user explicitly
chooses **Import from Codex**. Raw tokens never enter renderer IPC, application logs, or diagnostic
exports.

Default data locations:

- macOS: `~/Library/Application Support/Codex Multi-Account Auto-Switcher`
- Windows: `%APPDATA%\Codex Multi-Account Auto-Switcher`

## Network activity

The application communicates only when needed for a user feature:

- `auth.openai.com` for account authorization and token refresh;
- `chatgpt.com` for Codex requests and quota probes;
- the configured GitHub repository API/page when the user checks for or opens a release;
- loopback (`localhost`/`127.0.0.1`) for the temporary OAuth callback and Codex router.

The application does not send the local database, logs, diagnostic bundles, routing history, or
preferences to the project maintainers. Standard network providers may observe connection metadata
for requests sent to their services.

## Diagnostics and crash data

Crash reporting is local-only. Diagnostic preview/export is initiated by the user, excludes
decrypted credentials and payload content, masks home-directory paths, and is saved only to the
selected local file. Review a diagnostic file before sharing it.

## Notifications

Quota-reset and account-switch notifications are generated locally. They may contain a bounded
account label shown by the operating system. Quiet mode suppresses these notifications.

## Deletion

Removing an account deletes its local credential and metadata. A normal application uninstall
preserves data for recovery. To delete all local data, first disconnect Codex, uninstall the
application, and then remove the platform data directory described above. Homebrew users may use
`--zap` only when permanent deletion is intended.

Storage cleanup permanently deletes selected Codex chats through the installed Codex service.
Active top-level chats and unrecognized records are protected. Recovery snapshots are retained
until the user deletes them and can therefore continue to occupy disk space.

**Usage → Clear statistics** permanently removes local routing and token statistics without
removing accounts, credentials, current quota snapshots, chats, or recovery snapshots. The
usage-history disk budget can be changed under **Settings → Usage history storage**.

See [Uninstall and recovery](docs/uninstall-and-recovery.md) for the safe sequence.
