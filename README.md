[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-Hans.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português (Brasil)](README.pt-BR.md) · [हिन्दी](README.hi.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

<p align="center">
  <img src="apps/desktop/build/icon.png" width="112" alt="Codex Multi-Account Auto-Switcher icon" />
</p>

<h1 align="center">Codex Multi-Account Auto-Switcher</h1>

<p align="center">
  A local desktop account manager and quota-aware router for OpenAI Codex.
</p>

<p align="center">
  <strong>Open-source ChatGPT/Codex Desktop multi-account switching for macOS and Windows.</strong>
</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Local only, no telemetry" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 or later" /></a>
</p>

Codex Multi-Account Auto-Switcher is an open-source ChatGPT/Codex Desktop account manager for people
who use more than one OpenAI account. It shows provider-reported quotas, routes new Codex work through
a compatible local account pool, and performs bounded failover when a request hits a temporary limit
or upstream error. The native Codex interface, chats, files, projects, and voice remain in Codex.

The account vault, quota-aware routing, and recovery logic run locally on your computer. The project
does not provide a hosted gateway, does not bypass provider limits, and is not affiliated with OpenAI.

[Latest Release](../../releases/latest) · [User guide](docs/guides/en.md) ·
[Installation](docs/installation.md) · [Recovery](docs/uninstall-and-recovery.md)

> This is an independent community project. It is not affiliated with, endorsed by, or supported
> by OpenAI. Review the security and distribution notes before installing.

## What this is

Codex Desktop normally uses one native sign-in at a time. This app keeps several accounts that you
own in an encrypted local vault and adds a reversible integration layer around Codex:

- **Automatic switching** routes new work through a compatible account pool using quota, model,
  workspace, subscription, priority, and account-health information.
- **Native manual switching** lets you choose one account and restart Codex through a guarded handoff.
- **Native feature preservation** keeps Codex's own projects, files, tools, chats, dictation, and
  voice experience instead of rebuilding them in a separate chat client.

## What this is not

- An official OpenAI product or a replacement for ChatGPT or Codex.
- A way to bypass subscription, rate, or model limits.
- A hosted proxy, cloud account service, or shared account database.
- A voice/Realtime proxy. Voice and dictation stay on Codex's native path; Switcher does not migrate
  an active voice session between accounts.

## At a glance

| Need                                    | Switcher behavior                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Use several ChatGPT/Codex accounts      | Save owned accounts locally and select an eligible pool                                         |
| Avoid manual quota checks               | Refresh provider-reported five-hour and weekly windows when available                           |
| Keep working after a pre-output failure | Retry within the configured budget and fail over to an eligible account                         |
| Protect continuations and tool work     | Keep verified response ownership and never replay after visible output or a side effect         |
| Keep native Codex behavior              | Use the existing Codex Desktop/CLI integration and native account identity                      |
| Inspect or clean local history          | Preview protected chats, create verified snapshots, and use `codex-routerctl` recovery commands |

## Features

- **Account management:** browser OAuth, explicit `auth.json` and Sub2API OAuth import, encrypted
  local storage, workspace-aware account identity, re-authorization, account disable/enable, token
  refresh, and safe credential rotation.
- **Quota dashboard:** provider-reported windows, including five-hour and weekly when available,
  reset countdowns, subscription plan and
  remaining time, reset-credit counts, aggregated pool capacity, account health, and sorting by
  account or subscription state.
- **Two integration modes:** Automatic switching through the managed loopback router, or Native
  manual switching that changes Codex's selected credential and restarts Codex safely.
- **Automatic routing:** use until unavailable, highest verified balance, distribute evenly,
  compatible accounts, free accounts first with paid fallback, paid-only/free-only pools,
  selected-account allowlists, P1–P5 priorities, and confirmed model-access checks.
- **Safe recovery:** bounded per-request and per-account retries, configurable base intervals with jitter, quota cooldowns, model
  compatibility checks, session affinity, and a no-replay barrier after visible output or a tool
  side effect.
- **Usage:** upstream account activity for every saved account plus separate local router metrics
  for requests, failovers, active-account changes, input, cached input, output, and reasoning
  tokens.
- **Codex versions:** a live list of current and previous official Codex releases where the
  platform provides a history feed, with the installed version and download links.
- **Storage cleanup:** inspect local Codex history, protect active chats, create verified recovery
  snapshots, and remove selected subagent or archived sessions without editing Codex's database
  directly.
- **Diagnostics:** opt-in detailed transition logging, redacted diagnostic exports, router health,
  a tray menu, local notifications, launch-at-login, manual update checks, and a bundled
  `codex-routerctl` recovery command.
- **HTTP routing by default:** standard mode uses HTTP Responses with background quota probes;
  Compatibility mode keeps HTTP routing but disables background quota probes.
- **Languages:** English, Russian, Simplified Chinese, Spanish, German, French, Brazilian
  Portuguese, Hindi, Japanese, and Korean.

## Download and install

Open [Latest Release](../../releases/latest), download the artifact for your platform, and verify
`SHA256SUMS.txt` before opening it.

| Platform               | Artifact                                                            |
| ---------------------- | ------------------------------------------------------------------- |
| macOS on Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS on Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64         | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

The public tap will be linked from the release page. After adding that tap, install the Cask with:

```sh
brew install --cask codex-multi-account-auto-switcher
```

To remove the application while keeping local data:

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

Disconnect the integration before uninstalling. Add `--zap` only if you intentionally want to
permanently delete the saved vault, settings, logs, and default recovery data; keep needed backups.
See the [user guide](docs/guides/en.md) for safe removal and recovery.

Homebrew exposes the bundled `codex-routerctl` recovery command. The Cask removes the download
quarantine attribute from the installed application; it does not create a trusted signature.

### Signing and first launch

Release builds do not use a trusted publisher certificate or notarization. macOS bundles carry
only an ad-hoc integrity signature. Verify `SHA256SUMS.txt` first; direct macOS downloads may
require Gatekeeper confirmation, and Windows may display SmartScreen. The complete platform steps
are in [Installation](docs/installation.md).

## First use (Quick start)

1. Start **Codex Multi-Account Auto-Switcher**.
2. Open **Dashboard → Add account** and finish authorization in your browser.
3. Repeat for every account you own, or import an existing `auth.json` explicitly.
4. Refresh quotas and check the account pool you want to use.
5. Open **Integration** and choose **Automatic switching** or **Native manual**.
6. Start Codex. Keep Switcher running in the tray while Codex is working.

For a single account, use **Use only this account** on the Dashboard. In Native manual mode,
**Use and restart Codex** performs the credential change while Codex is stopped. Switching modes
is reversible and preserves unrelated Codex settings. Finish or pause valuable tasks before a
restart: when Codex is part of ChatGPT, restarting it can close the entire ChatGPT application.
See the [user guide](docs/guides/en.md) for interface-account reserves, token conflicts, and recovery.

## How automatic switching works

- **Use until unavailable** keeps a healthy account for new work until the provider confirms a
  limit or rate error.
- **Use the largest verified balance** chooses the compatible account with the strongest verified capacity.
  When five-hour and weekly windows differ, the lower known percentage wins.
- **Distribute evenly** rotates new sessions across eligible accounts.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only**, and **Selected accounts** define the pool. Unknown subscription plans are not
  guessed.
- Accounts are scoped by workspace/entitlement as well as email, so personal Plus and Team or
  education workspaces for one email can be managed independently.
- Each account has a routing priority from **P1** to **P5**. Automatic routing first uses the
  highest currently usable priority tier, then applies the selected strategy within that tier.
  An unavailable high-priority account does not block lower tiers.
- The selected model is never silently changed. With model confirmation enabled, an account must
  advertise access to that exact model before it is selected.
- An accepted session account is preferred while eligible; otherwise unanchored requests follow
  current routing rules. Continuations that rely on `previous_response_id` require a verified
  account owner; only proven safe fresh-input recovery may remove a stale anchor.

Models are discovered from each account's live Codex catalog. If discovery is unavailable, the
model picker falls back to Codex's local cache, then to a bundled emergency list that includes
GPT-6.1 Sol. Fallback entries do not prove account access or replace the configured model. The
GPT-6.1 Sol fallback uses Codex CLI 0.159.2 client metadata, not public API context limits.

Automatic recovery is finite. The defaults are 100 attempts per request, 5 attempts per account,
an eight-hour recovery window, and a 5-second base retry interval; settings allow up to 5,000 attempts,
10 consecutive attempts per account, a shorter recovery window, and a 1–15 second interval. A bounded provider `Retry-After` may extend
an individual wait; some recovery paths add small jitter. Network, timeout, 5xx, and capacity
errors are retried. Confirmed quota exhaustion, unsupported models, and credentials that remain
invalid skip the account. After a 401, a supported Switcher-owned session may first refresh once
and retry safely with a new token; Switcher does not independently refresh a Codex-owned native
token. Once output or a tool event is visible, the request is not replayed on another account.
Long recovery requires the original connection: cancellation, disconnect or restart ends it.
It does not resume finished turns. See the [recovery settings](docs/getting-started.md#priorities-ownership-and-recovery).

## Quotas and usage

The Dashboard shows the native account quota and, in Automatic mode, a separate **Pool** row. Pool
percentages are additive account-equivalents: `200%` means two full-account quotas remain across
the selected pool. Missing five-hour data is shown as unknown, not as zero.

The Usage screen keeps two sources separate:

- **All accounts:** delayed account activity reported by Codex for every saved account. It is
  available in both integration modes and can include native-manual activity, but upstream data
  may arrive late and may not include token categories.
- **Local router history:** exact retained request, failover, active-account, model, daily, input,
  cached-input, output, and reasoning totals observed through Automatic switching. It never stores
  prompts or responses. Native manual mode pauses only this detailed collection.

## Storage cleanup and recovery

The **Storage** page measures active chats, subagent sessions, archived history, integration
backups, and recovery snapshots. Active top-level chats and unrecognized records are protected.
Selected cleanup can create a verified local snapshot first; restoration and deletion remain
explicit actions. If the UI cannot start, begin with read-only `codex-routerctl status` and
`codex-routerctl doctor`. Use `codex-routerctl disconnect` only when you intentionally want to
restore native configuration, after fully quitting ChatGPT/Codex and every standalone Codex CLI
process. See [Uninstall and recovery](docs/uninstall-and-recovery.md).

## Recovery

Before uninstalling, open **Integration → Disconnect / restore native** and wait for **Not
connected**. If the window cannot start, the bundled recovery command provides `status`, `doctor`,
`disconnect`, and history assessment, preview, restore, and reverse operations. Homebrew installs
expose `codex-routerctl` directly; direct macOS installs include it inside the application bundle.

## Privacy and security

- Credentials remain encrypted in operating-system secure storage and inside the main process.
- The router and OAuth callback listen only on loopback and use a local capability value.
- Renderer IPC, logs, and diagnostic exports exclude access tokens, refresh tokens, prompts, and
  responses. Detailed logging is opt-in and time-limited.
- There is no analytics service, telemetry endpoint, advertising SDK, cloud database, or automatic
  crash upload.
- Automatic failover never crosses an output or side-effect boundary.

Read [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md) before using real accounts.

## Supported platforms

- macOS 26 Tahoe: Apple Silicon and Intel
- Windows 11: x64
- A current Codex release supported by the corresponding operating system

Linux and Windows arm64 packages are not part of version 1. Compatibility with a specific Codex
build is recorded in its release notes.

## Documentation

- [User guide: accounts, quotas, privacy, and safe recovery](docs/guides/en.md)
- [Capability reference](docs/capabilities.md)
- [Frequently asked questions](docs/faq.md)
- [Installation and checksum verification](docs/installation.md)
- [Getting started and daily use](docs/getting-started.md)
- [Manual updates and rollback](docs/updates.md)
- [Codex storage cleanup](docs/storage-cleanup.md)
- [Uninstall and recovery](docs/uninstall-and-recovery.md)
- [Development diagnostics](docs/development-diagnostics.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Development

Requirements: Git and Node.js `22.20.0` with its bundled Corepack. On macOS or Linux:

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

For verification:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

See [Contributing](CONTRIBUTING.md) for packaging, smoke tests, diagnostics, and release checks.

## License and non-affiliation

This project is released under the [GNU General Public License v3.0 or later](LICENSE). Codex, ChatGPT, and OpenAI are
trademarks of their respective owners. This project is not affiliated with, endorsed by, or
supported by OpenAI.
