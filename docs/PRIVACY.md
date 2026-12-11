# Privacy

Codex Multi-Account Auto-Switcher is a local desktop application. It has no analytics service,
telemetry endpoint, advertising SDK, cloud database, or automatic crash-upload service.

## Data stored locally

The application may store:

- account email/display/workspace metadata and enabled/health state;
- OAuth access, refresh, and identity tokens in an encrypted vault;
- an OS-encrypted rollback copy of the original Codex file credential when a managed native or
  automatic-interface sign-in is installed;
- up to eight recent normalized quota snapshots per account and model family;
- bounded local routing and numeric response-token statistics within a configurable disk budget
  (100 MiB by default; available limits are 50, 100, 250, and 500 MiB);
- routing, notification, launch-at-login, pool-overlay, and compatibility preferences;
- a private local-router identity;
- reversible Codex configuration backups and binding state;
- user-requested Codex cleanup recovery snapshots containing exact selected local chat files;
- bounded, secret-redacted application logs and local Electron crash files.

Prompts, responses, source files, upstream response identifiers, and raw upstream payloads are not
stored in usage history. Detailed local token totals cover only automatic-router traffic;
Switcher cannot observe individual native-manual requests. The separate account-wide activity
summary is fetched from the provider and works in either mode. When the configured budget is exceeded, the oldest
completed request groups and their associated routing and token records are removed first. A
recent in-progress request is not removed by automatic retention.

Routing is different from usage-history storage: while forwarding a request, Switcher processes
its full body. Large request bodies can be held in a private temporary file under the operating
system's temporary directory so a permitted retry can reuse the exact bytes. These files may
contain prompts or attachments; they are not usage records or diagnostic exports. Normal request
completion, cancellation, and rejected finalization attempt to remove them. A crash or filesystem
failure can leave temporary files behind; do not share an unreviewed temporary directory.

The Storage screen reads bounded chat titles and workspace folder names locally so the user can
identify cleanup targets. These values and chat contents are excluded from application logs and
diagnostic exports. A cleanup recovery snapshot necessarily contains the original selected chat
files, including their conversation content, and remains local in the application data directory
or the folder explicitly selected by the user.

In native-manual mode and when an automatic-mode interface account is managed, the application
reads the local Codex file credential to identify its native sign-in and coordinate token ownership.
Codex's `auth.json` is separate from the Switcher vault and is not encrypted by Codex. On Windows,
Switcher offers to enable file-based sign-in when connecting; it does not change Windows Credential
Manager or your organization's Codex settings. Treat `auth.json` like a password.
An expected token rotation can be synchronized into the encrypted vault. In native-manual mode,
if an independently created Codex session conflicts with the saved session, Switcher asks which
sign-in to keep rather than silently replacing its saved tokens. Unexpected automatic-mode
interface-credential changes block credential operations with guidance; they are not silently
adopted. A previously unmanaged account is added only after the
user explicitly chooses **Import from Codex**. Raw tokens are excluded from renderer IPC, normal
application logs, and diagnostic exports.

Default data locations:

- macOS: `~/Library/Application Support/Codex Multi-Account Auto-Switcher`
- Windows: `%APPDATA%\Codex Multi-Account Auto-Switcher`

## Network activity

The application communicates only when needed for a user feature:

- `auth.openai.com` for account authorization and token refresh;
- `chatgpt.com` for Codex requests and quota probes;
- `persistent.oaistatic.com` for Codex version and release-history metadata;
- the configured GitHub repository API/page when the user checks for or opens a release;
- loopback (`localhost`/`127.0.0.1`) for the temporary OAuth callback, Codex router, and the
  ChatGPT DevTools endpoint used for the pool-limit overlay.

When requested, provider download links from the version feed, including the Microsoft Store,
open in the default browser. Their destinations are separate from Switcher's own update source.

The application does not send the local database, logs, diagnostic bundles, routing history, or
preferences to the project maintainers. Standard network providers may observe connection metadata
for requests sent to their services.

### Pool limits inside ChatGPT

**Settings → Show pool limits inside ChatGPT** is enabled by default. In automatic mode,
Switcher uses a separate loopback DevTools endpoint to add an aggregate pool row inside ChatGPT.
The data sent for that row contains aggregate pool counts, quota values, and display/freshness
metadata, not account emails, credentials, prompts, or responses. The endpoint has no separate
authentication and is not limited to the row: loopback is not per-user authentication, so other
local processes can connect to it. See [Security](../.github/SECURITY.md#chatgpt-pool-limit-overlay).

Turning the setting off removes the row and stops overlay updates, without changing routing,
native audio/dictation, or quota displays within Switcher. An already-running DevTools listener
remains open until ChatGPT is restarted without the debugging flags. Finish or pause important
tasks, then use Switcher's next safe ChatGPT restart with the setting off; this can close the
whole ChatGPT application. Disabling the setting alone is not confirmation that the port is closed.

## Diagnostics and crash data

Crash reporting is local-only. Diagnostic preview/export is initiated by the user, excludes
decrypted credentials and payload content, masks home-directory paths, and is saved only to the
selected local file. Review a diagnostic file before sharing it.

Source builds are different: the development trace can save unfiltered error bodies and rejected
local WebSocket messages, which may contain private text or credentials. Public installers do not
enable this capture. Keep those local logs private; see [Development diagnostics](development-diagnostics.md).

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

See [Uninstall and recovery](uninstall-and-recovery.md) for the safe sequence.
