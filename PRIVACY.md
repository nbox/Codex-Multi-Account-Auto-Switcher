# Privacy

Codex Multi-Account Auto-Switcher is a local desktop application. It has no analytics service,
telemetry endpoint, advertising SDK, cloud database, or automatic crash-upload service.

## Data stored locally

The application may store:

- account email/display/workspace metadata and enabled/health state;
- OAuth access, refresh, and identity tokens in an encrypted vault;
- normalized quota snapshots;
- a bounded history of up to 10,000 routing events and aggregate usage state;
- routing, notification, launch-at-login, and compatibility preferences;
- a private local-router identity;
- reversible Codex configuration backups and binding state;
- bounded, secret-redacted application logs and local Electron crash files.

Prompts, responses, source files, and raw upstream payloads are not stored in usage history.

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

See [Uninstall and recovery](docs/uninstall-and-recovery.md) for the safe sequence.
