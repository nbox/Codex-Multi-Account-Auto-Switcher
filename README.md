# Codex Multi-Account Auto-Switcher

Run Codex through a local desktop router that can use multiple ChatGPT/Codex accounts, show their
quota state, and select an eligible account for each new session.

[Latest Release](../../releases/latest) · [Installation](docs/installation.md) ·
[First use](docs/getting-started.md) · [Storage cleanup](docs/storage-cleanup.md) ·
[Recovery](docs/uninstall-and-recovery.md)

> Release builds do not use a trusted publisher certificate or notarization. macOS bundles carry
> only an ad-hoc integrity signature. Verify `SHA256SUMS.txt` before installing. Direct macOS
> downloads may require Gatekeeper confirmation, and Windows may display SmartScreen.

## Download and install

Open the [Latest Release](../../releases/latest) and choose the artifact for your platform:

| Platform               | Release asset                                                       |
| ---------------------- | ------------------------------------------------------------------- |
| macOS on Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS on Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64         | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

Each release also contains `SHA256SUMS.txt`.

### Homebrew

Use the tap command shown in the Latest Release, then install the Cask:

```sh
brew install --cask codex-multi-account-auto-switcher
```

The Cask removes the download quarantine attribute only from the installed application. The
application already carries the same untrusted ad-hoc integrity signature as the direct download.
See [Installation](docs/installation.md) for direct-download instructions and checksum
verification.

## First use

1. Start **Codex Multi-Account Auto-Switcher**.
2. Open **Dashboard**, choose **Add account**, and finish authorization in your system browser.
3. Repeat for every account you own.
4. Open **Integration** and choose **Automatic switching** or **Native manual**. Automatic mode
   also contains its account-selection behavior; the recommended default uses the current account
   until it becomes unavailable.
5. To force one account, use **Use only this account** on its **Dashboard** card next to its current
   limits. Native-manual mode exposes **Use and restart Codex** in the same place.
6. Start a new Codex session. Keep the application running; closing its window keeps it available
   in the tray. Click the tray icon to open its menu. In native-manual mode, the menu can switch
   accounts and restart Codex without first opening the Switcher window.

If you sign in directly inside Codex while native-manual mode is active, Switcher detects the
account from Codex's current file credential. A known account is synchronized automatically; an
unknown account can be imported explicitly without repeating browser authorization.

Connecting is reversible. The application preserves unrelated Codex TOML settings and never
modifies the official Codex executable, system shortcuts, or launchers.

The application UI follows the first supported system language on startup and can be changed
without restarting it in **Settings → Language**. Version 1 includes English, Russian,
Simplified Chinese, Spanish, German, French, Brazilian Portuguese, Hindi, Japanese, and Korean.

## Codex storage cleaner

Open **Storage** to measure local Codex history by workspace, active top-level chat, subagent chat,
archive, and recovery snapshot. Long-running multi-agent work can retain repeated conversation
context in spawned sessions and make local Codex storage grow substantially.

The cleaner protects active top-level chats and can remove only subagents, only archived sessions,
both categories, or individually selected disposable chats. Cleanup uses the installed Codex
service instead of editing its state database directly. A verified recovery snapshot is created by
default, can be placed on an external drive, and can later be restored or permanently deleted.
Expert deletion without a snapshot requires an additional confirmation.

The inventory nests persisted subagent histories under their parent chat, uses Codex task metadata
when available, shows exact managed-backup paths, and includes removable integration-configuration
archives in the backup total. Active recovery state is never offered as disposable history.

See [Codex storage cleanup](docs/storage-cleanup.md) for disk-space behavior, privacy boundaries,
and recovery.

## Routing behavior

- **Use until unavailable** is the default automatic strategy. It keeps one eligible account until
  verified exhaustion or a safe pre-visible failover moves work to a replacement.
- **Highest verified balance** selects the eligible account with the greatest verified remaining
  quota. When several independent windows are present, the most restrictive known percentage is
  used; equal balances prefer the freshest observation and then the nearest reset. **Distribute
  evenly** rotates new sessions.
- Automatic routing can use all compatible accounts, only known paid accounts, only known free
  accounts, or an explicit account set. Unknown plan values are excluded from paid/free pools.
- In automatic mode, Codex can show a separate **Pool** row beneath its own native quota. The
  5-hour and weekly values are summed account-equivalents for the active routing pool (for example,
  `250%` means two and a half full-account quotas), with the account count shown alongside them.
  Missing 5-hour windows are not treated as zero. Activating automatic mode starts Codex with an
  ephemeral loopback-only UI endpoint; if automatic mode was already active after an upgrade, use
  **Integration → Restart Codex** once. This display never replaces the signed-in account name or
  its native quota, and failure of the display does not affect routing.
- Model access is discovered from each account's live Codex catalog and cached as secret-free local
  metadata. With the default compatibility guard, a request is never assigned to an account unless
  that account has confirmed access to the exact requested model.
- An accepted session stays on its account. If an unanchored request fails with a retryable
  quota, network, timeout, server, model-capacity, or model-availability error before any output,
  the router uses two finite budgets: **Maximum attempts per request** across the whole pool and
  **Maximum attempts per account** before moving on. Defaults are `20` and `3`, with hard maxima
  of `50` and `5`; the recovery window is capped at 90 seconds. Temporary network, timeout, 5xx,
  and capacity failures use a bounded `0.5s → 1s → 2s → 5s` backoff with jitter on the current
  account. Authentication, confirmed quota, and unsupported-model failures skip that account
  immediately. A successful response discards the request-local counters. The requested model is
  never changed.
- A provider-confirmed quota or rate-limit failure immediately marks the account unavailable in
  local health state and queues a fresh quota probe. The probe can restore the account when the
  provider confirms that capacity is available again.
- **Use only this account** on a Dashboard card locks new chats to that account. If it is
  unavailable, the request fails instead of silently switching identities.
- Account ownership is preserved for account-bound continuations, after output becomes visible,
  or when a tool may have had a side effect. Ambiguous requests are not replayed on another
  account. Response ownership is stored as secret-free local metadata so it survives a Switcher
  restart; an unknown owner fails locally instead of guessing. Start a new session to let
  Automatic choose a replacement.
- A stale router-owned anchor can be replayed once as a fresh request only with the complete
  original body, exact retained continuity proof, no output/tool/side-effect barrier, and no
  account-scoped file reference. Client-owned anchors never move to another account.
- **Compatibility mode** in Settings disables WebSocket Responses and background quota probes,
  while retaining authenticated HTTP routing. Restart the application after changing the mode.

## Local data and privacy

Credentials are encrypted at rest with the operating system's secure storage and are used only in
the desktop main process. In explicit native-manual mode, the original Codex file credential is
also kept as an OS-encrypted rollback value while Codex owns the selected rotating credential.
Importing a native Codex account is always explicit; the current file credential is copied into
the same encrypted vault and is never exposed to renderer views or diagnostics.
The router listens on loopback, renderer views never receive access or refresh tokens, prompts and
responses are not stored in usage history, and telemetry/crash uploads are disabled. The Usage
screen reads summary token activity reported by Codex for every saved account in both integration
modes. Upstream figures can arrive late and do not provide input, output, cached, or reasoning
breakdowns. Exact detailed token totals are stored only for responses observed through automatic
routing. Local routing and token statistics share a configurable disk budget of 50, 100, 250, or
500 MiB (100 MiB by default); the oldest completed request groups are removed first. Clearing these
statistics does not remove accounts, credentials, quota state, chats, or upstream account activity.
In native-manual mode, the Usage screen keeps account-wide activity available while clearly marking
only detailed local collection as paused.

Read [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md) for the complete boundary.

## Supported platforms

- macOS 26 Tahoe: Apple Silicon and Intel
- Windows 11: x64
- A current Codex CLI release supported by the corresponding operating system

Linux and Windows arm64 packages are not part of version 1. Compatibility with a specific Codex
release is recorded in that application's release notes.

## Recovery

Use **Integration → Restore native configuration and chats** before uninstalling. If the window
cannot start, Homebrew installations expose:

```sh
codex-routerctl status
codex-routerctl doctor
codex-routerctl history-status
codex-routerctl history-assess
codex-routerctl history-preview
codex-routerctl history-reverse --yes
codex-routerctl history-adopt --yes
codex-routerctl history-restore --yes
codex-routerctl disconnect
```

Direct macOS installations include the same command at:

```text
/Applications/Codex Multi-Account Auto-Switcher.app/Contents/Resources/codex-routerctl/codex-routerctl
```

See [Uninstall and recovery](docs/uninstall-and-recovery.md) for repair, data-preserving uninstall,
and platform-specific paths.

For a reproducible integration failure, enable **Settings → Detailed logging** immediately before
retrying. It adds a 24-hour, correlation-id-based transition trace while keeping all credentials,
tokens, authorization headers, cookies, and OAuth material redacted. See
[Development diagnostics](docs/development-diagnostics.md) for the exact workflow.

## Documentation

- [Installation and checksum verification](docs/installation.md)
- [Getting started and daily use](docs/getting-started.md)
- [Manual updates and rollback](docs/updates.md)
- [Release readiness checklist](docs/release-readiness-checklist.md)
- [Uninstall and recovery](docs/uninstall-and-recovery.md)
- [Development diagnostics](docs/development-diagnostics.md)
- [Codex storage cleanup](docs/storage-cleanup.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Development

Requirements: Git and Node.js `22.20.0` (including its bundled Corepack). On macOS or Linux with
`nvm`, install and activate the pinned version once:

```sh
nvm install
nvm use
```

On Windows, install Node.js `22.20.0` directly and verify `node --version` before continuing. From
the repository root, a fresh clone and every later development rebuild use the same command on
both platforms:

```sh
npm run dev
```

The command verifies the active Node.js installation, invokes its bundled Corepack, installs the
exact pnpm dependencies from the frozen lockfile, builds the workspace, starts an independent
development instance, and waits for the local router health check. A global pnpm installation and
`corepack enable` are not required.

For setup or build without launching the application:

```sh
npm run bootstrap
npm run build
```

Before rebuilding, quit any running development instance from the tray. `npm run dev` does not
replace a healthy process that is already using the local router port.

The command returns after the local router is healthy. The detached development process remains
running if Codex is closed or restarted; quit it from the tray. See
[Contributing](CONTRIBUTING.md) and [Development diagnostics](docs/development-diagnostics.md) for
the foreground mode, logs, tests, and recovery commands.

## Non-affiliation

This is an independent community project. It is not affiliated with, endorsed by, or supported by
OpenAI. Codex, ChatGPT, and OpenAI are trademarks of their respective owner.
