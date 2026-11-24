# Codex Switcher user guide

Guides: [English](en.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

Project READMEs: [English](../../README.md) · [Русский](../../README.ru.md) · [简体中文](../../README.zh-Hans.md) · [Español](../../README.es.md) · [Deutsch](../../README.de.md) · [Français](../../README.fr.md) · [Português (Brasil)](../../README.pt-BR.md) · [हिन्दी](../../README.hi.md) · [日本語](../../README.ja.md) · [한국어](../../README.ko.md)

Quick references: [Capabilities](../capabilities.md) · [FAQ](../faq.md)

Codex Multi-Account Auto-Switcher is a local account manager and quota-aware router for Codex.
Use accounts you own, switch them explicitly, or route new work through a compatible pool.
It is independent of OpenAI and does not bypass quotas, grant model access, or run models offline.

## Install and verify the download

Install a supported ChatGPT/Codex application and Codex CLI first. Download Switcher from the
release page linked in the [project README](../../README.md#download-and-install), together with
`SHA256SUMS.txt`. Version 1 targets macOS 26 Tahoe and Windows 11 x64; check each release's
compatibility notes.

| Computer          | Download                                                            |
| ----------------- | ------------------------------------------------------------------- |
| Apple Silicon Mac | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| Intel Mac         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows x64       | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

Calculate the downloaded file's SHA-256 and compare it with its entry in `SHA256SUMS.txt`.
Replace `<version>` and, on Mac, the architecture as appropriate:

```sh
shasum -a 256 "codex-multi-account-auto-switcher-<version>-macos-arm64.dmg"
```

```powershell
Get-FileHash ".\codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe" -Algorithm SHA256
```

macOS bundles have an ad-hoc integrity signature, not a trusted publisher signature or notarization.
Windows installers are unsigned. After verification, copy the Mac application to `/Applications`
or run the Windows installer. If blocked, follow the targeted Gatekeeper or SmartScreen steps in
the [English installation reference](../installation.md); do not disable system protection globally.

For Homebrew, add the tap named on the release page, then run:

```sh
brew install --cask codex-multi-account-auto-switcher
```

The Cask removes quarantine only from the installed bundle; it does not create a trusted signature.

On Windows, both native-manual switching and the automatic-mode interface sign-in require this
setting in `%USERPROFILE%\.codex\config.toml`:

```toml
cli_auth_credentials_store = "file"
```

Preserve other settings and avoid duplicate assignments. Save, then restart ChatGPT/Codex when
no valuable task is running. Unsupported keyring credentials are not silently replaced.

## Add accounts and choose a mode

Open **Dashboard → Add account**, authorize in your system browser, and return to Switcher.
Browser OAuth stores session credentials in an encrypted local vault; Switcher is not a password
or two-factor-code manager. **Import credential file** explicitly enrolls an existing `auth.json`.
Keep that file private. Use **Test**, **Refresh quota**, or **Re-authenticate** when needed.
Accounts sharing an email can remain separate when their workspace or entitlement differs.
Choose **Settings → Language** for your interface language or **System default**.

In **Integration**, choose:

- **Native manual:** choose an account, then **Use and restart Codex**. Switcher changes its native
  credential while Codex is stopped and keeps an encrypted rollback value.
- **Automatic switching:** review the confirmation, chat-visibility notice, and pool settings,
  then confirm **Enable automatic switching and restart Codex**. Merely selecting a tab changes
  nothing. Wait for **Connected and healthy** and keep Switcher running; closing its window leaves
  it in the tray.

A restart can close the entire ChatGPT desktop application when Codex runs inside it. Finish or
pause valuable tasks before any switch, cleanup, restoration, or restart. If detection is ambiguous,
follow the displayed manual-restart guidance; do not assume a different application was closed.
When switching from Native manual to Automatic, existing chat visibility is preserved automatically
when needed; the confirmation shows a notice, not an opt-out checkbox. The separate initial-connect
screen may show a chat-visibility option. If shown, keep it enabled unless you understand its warning.
History adjustments change provider metadata, not chat content, with a verified recovery snapshot.

In native-manual mode, a conflicting direct Codex sign-in offers **Use Codex sign-in** to accept
that session without a restart, or **Restore saved sign-in and restart Codex**. If either session
changes, refresh the status before deciding again. Automatic-mode credential drift is blocked,
not silently adopted. Follow the displayed reason and progress when token updates or recovery
temporarily block controls. **Import from Codex** explicitly enrolls an unmanaged native sign-in.

## Understand automatic routing

**Use until unavailable** reuses a healthy account; **Use the largest verified balance** chooses the
strongest verified capacity; **Distribute evenly** rotates new work. Choose compatible, paid-only,
free-only, free-first with paid fallback, or explicitly selected accounts. Unknown plans are not
guessed. Keep **Require confirmed model access** enabled: the chosen account must advertise that
exact model; a fallback catalog entry is not proof of access. Switcher never silently changes models.

P1–P5 priorities select the highest usable tier before applying a strategy. **Use only this account**
is a deliberate lock: an unavailable pinned account does not silently fail over. Restore automatic
selection to remove it. An accepted session account is preferred while eligible; unanchored
requests otherwise follow current routing rules. A continuation that relies on `previous_response_id`
requires its verified account owner and fails closed when ownership is unknown or mismatched.
Switcher may remove a stale anchor only when complete input permits safe fresh-input recovery.

Automatic mode also needs a real native **interface account** for account-dependent features such
as dictation. Its profile need not match the routed account. Selection favors a verified reserve,
then a paid account within a comparable reserve tier and a lower user priority. For new unowned
work, that account is used after other eligible accounts; pins and existing ownership still win.
With multiple pool accounts, a fresh remaining quota of 10% or less blocks this final fallback
to preserve interface capacity. One account can be used normally, but exhausting it can still
trigger Codex's native 0% block. Reserve policy does not guarantee voice access or uninterrupted
work, and Switcher does not replace the native sign-in on the fly.

Recovery is finite: defaults are 100 attempts per request, 5 per account, an eight-hour window, and
a five-second base interval. Some recovery paths add small jitter; a bounded provider `Retry-After`
can extend an individual wait, never the deadline. Settings can change the bounds. After a 401,
a supported Switcher-owned session may refresh once and retry safely with a new token; Switcher
does not independently refresh a Codex-owned native token. Safe pre-output requests can recover from temporary failures or use another eligible
account. Once output is visible, a tool may have had a side effect, or ownership/recovery is
uncertain, cross-account replay is refused. Start a new chat rather than forcing a continuation
onto another account. See the [English routing reference](../getting-started.md).

With quota checks enabled, Automatic can hold a safe, unpinned generation while its eligible
accounts are out of quota. It sends the request only once there is verified capacity, within
the same recovery window. This does not repair a native Codex sign-in error.

For prolonged outages, keep **8h** and set a sufficient attempt budget (for example
**3,000** at **10s**); settings permit up to **5,000** attempts. Provider waits and cooldowns may
lengthen the interval. This applies only to the original connected request: cancellation,
disconnect or restart ends recovery, and finished turns are not resumed.

## Read quotas and reset credits

With quota checks enabled, returning to Switcher from any screen rechecks enabled working
accounts. Checks from the last 60 seconds are reused, and failure backoff is respected.
A compact indicator marks stale data or queued/running checks. Hover over the quota or focus
it with the keyboard for observation time, status, and the earliest background check time.
That estimate does not promise completion or restored capacity. Accounts requiring attention
are not automatically cleared by focusing the window.

Quota windows come from the provider; not every plan has the same five-hour, weekly, or other
window. Routing uses the most restrictive known remaining percentage. Plan labels and model
access are separate evidence, not promises inferred from a subscription name.

Refresh stale observations before relying on them. Missing values are unknown, not zero.
Automatic **Pool** percentages are additive account-equivalents: 200% means two full-account
quotas remain across the selected pool, not 200% on one account. Cooldowns and quota resets can
temporarily remove an account; confirmed fresh availability lets it become eligible again.

**Settings → Show pool limits inside ChatGPT** is enabled by default. In automatic mode it adds
an aggregate-only pool row through a separate loopback DevTools endpoint with no additional
authentication. Loopback is not per-user authentication: other local processes can connect to
that endpoint, which provides broader debugging access, not just access to the row. Turn the
setting off to remove the row and stop its updates. An already-open listener closes only after
ChatGPT restarts without the debugging flags: finish or pause important tasks, then use Switcher's
next safe ChatGPT restart with the setting off. This can close the whole ChatGPT application.
The setting does not change routing, native audio/dictation, or quota displays within Switcher.

Reset credits are distinct from normal window-reset countdowns. Inspect the reset control's
details for expiry dates and times; multiple credits have a count badge and an expiry list.
An expiration within the next 24 hours has a small fire indicator. Missing expiry information
is explicitly unknown. Viewing details does not consume a credit. **Use reset credit** requires
confirmation and spends a limited provider-issued credit; Switcher does not spend it automatically.

## Check Usage and storage

**Usage** separates two sources:

- **All accounts:** provider-reported account activity, available in either mode. It can be delayed
  or partially unavailable; missing data is not replaced with zero.
- **Local router history:** retained automatic requests, failovers, account changes, model/day
  breakdowns, and input, cached, output, and reasoning tokens. Native-manual mode pauses only
  this detailed collection; previous automatic history remains visible.

The local history budget defaults to 100 MiB; change it under **Settings → Usage history storage**.
Retention removes the oldest completed groups first. **Clear statistics** removes local routing
and token records, not upstream activity, accounts, credentials, quotas, chats, or recovery snapshots.

In **Storage**, analyze before deleting. Active top-level chats and unrecognized records are
protected. Test cleanup on disposable archived chats or subagents first; deleting an archived
parent also deletes its descendants. Keep **Create a recovery snapshot** enabled, review the exact
preview, then confirm **Clean and restart Codex**.

A snapshot on the same disk may retain the space until you delete it. **Delete without a snapshot**
requires additional confirmation and cannot be undone by Switcher. Restoring a verified cleanup
snapshot restarts Codex and refuses to overwrite a different chat file. History rollback is a
different operation: an exact integration-history restore can replace chats added after its backup.
Do not guess between these recovery paths. Active integration recovery artifacts remain protected;
external cleanup snapshots survive uninstalling. See [storage cleanup](../storage-cleanup.md) and
the [English recovery reference](../uninstall-and-recovery.md).

## Update, disconnect, or uninstall

**Settings → Updates → Check** checks releases; Switcher never downloads or installs upgrades
automatically. Finish tasks using the router, quit Switcher, verify the new artifact, and replace
the application or run its installer. Homebrew users can run `brew update` followed by
`brew upgrade --cask codex-multi-account-auto-switcher`. Normal upgrades keep local data.
Downgrade only when release notes confirm database compatibility; do not delete data to bypass
a newer-schema warning. See [manual updates](../updates.md).

Before uninstalling, choose **Integration → Disconnect / restore native**, or **Restore native
configuration and chats** when shown, and wait for **Not connected**. This guarded workflow restores
the protected native baseline and binding; refreshed credentials need not match old token bytes.
Returning to automatic mode can then install a different interface account. If the UI cannot start,
use the recovery reference and read-only `codex-routerctl status` / `codex-routerctl doctor` first.
Fully close Codex and its CLI before mutation commands.

A normal uninstall preserves application data. Homebrew `--zap` or separately deleting the data
directory permanently removes the saved vault, settings, logs, history, and default snapshots.
Disconnect first and keep needed backups; do not delete Codex databases or session files to repair
a connection problem.

## Privacy and safe support

Routing locally is not offline inference: model requests still go to the provider. OAuth and
refresh use `auth.openai.com`; requests and quota probes use `chatgpt.com`; manual release checks
contact the configured GitHub repository. Codex version and release-history checks read metadata
from `persistent.oaistatic.com`. On request, provider download links, including the Microsoft Store,
open in your default browser; these are separate from Switcher's own update source.
The router and OAuth callback listen only on loopback.
There is no analytics, telemetry endpoint, cloud database, or automatic crash upload.

The local vault and native rollback credential are OS-encrypted. Usage history does not store
prompts or responses, but routing processes full request bodies. Large bodies can occupy private
OS-temporary files containing prompts or attachments; cleanup is attempted after completion,
cancellation, or failure, but crashes/filesystem failures can leave files behind. Recovery snapshots
contain the selected conversation files. Logs and exports redact secrets; review any diagnostic
bundle before sharing it. Keep backups private and do not delete a vault's protecting Keychain
item to resolve an access prompt.

Read [Privacy](../../PRIVACY.md) and [Security](../../SECURITY.md) for details. Report vulnerabilities
through the repository's private security channel, never with tokens, private chats, or unredacted
diagnostics in a public issue. Use the safe contact fallback in Security if private reporting is
unavailable. This community project is not affiliated with, endorsed by, or supported by OpenAI.
