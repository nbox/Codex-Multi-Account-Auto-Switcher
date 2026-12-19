[English](README.md) · [Русский](docs/readme/ru.md) · [简体中文](docs/readme/zh-Hans.md) · [Español](docs/readme/es.md) · [Deutsch](docs/readme/de.md) · [Français](docs/readme/fr.md) · [Português (Brasil)](docs/readme/pt-BR.md) · [हिन्दी](docs/readme/hi.md) · [日本語](docs/readme/ja.md) · [한국어](docs/readme/ko.md)

# Codex Multi-Account Auto-Switcher

Use your ChatGPT accounts together in Codex on macOS and Windows. Switcher shows the limits on each account, picks an eligible account for new work, and retries requests after temporary failures. Keep working in the Codex app you already use.

**[Latest Release](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)** · [Quick start](#first-use) · [Help with connection problems](#recovery)

![Codex Switcher dashboard with demo Plus, Pro, K12, and Free accounts, remaining limits, and reset times](docs/assets/screenshots/dashboard.png)

## What you can do

- **Choose which account Codex uses.** Let Switcher pick from your pool, set priorities, pin one account for new chats, or switch Codex to one account manually.
- **See when limits reset.** Check remaining usage for each account and across the pool. If a reset credit is available, choose **Use reset credit** from the account's menu.
- **Add accounts.** Sign in through your browser or import a saved `auth.json` file.
- **Leave a long task running.** Switcher [retries temporary failures](#keep-long-tasks-running) without asking you to click Retry.
- **Free up disk space.** Remove completed subagent sessions and stale plugin catalog cache without deleting unarchived main chats. [Review what gets deleted](docs/storage-cleanup.md).
- **Find official Codex downloads.** **Codex versions** shows the installed version and opens the official downloads available for your computer.
- **Find accounts quickly.** Press **Ctrl+F** on Windows/Linux or **Cmd+F** on macOS to search the current page; Enter/Shift+Enter moves through matches and Esc closes search.

## Download and install

Open the [latest release](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest) and choose the installer under **Assets**.

| Computer                | File ending             |
| ----------------------- | ----------------------- |
| macOS 26, Apple Silicon | `macos-arm64.dmg`       |
| macOS 26, Intel         | `macos-x64.dmg`         |
| Windows 11 x64          | `windows-x64-setup.exe` |

On Mac, open the DMG and drag Switcher into **Applications**. On Windows, run the EXE. The installers lack a trusted publisher signature. [Verify the checksum before running the installer and see what to do if Gatekeeper or SmartScreen blocks it](docs/installation.md).

### 🍺 Homebrew (macOS)

If [Homebrew](https://brew.sh/) is installed, run this in Terminal, then open Switcher from **Applications**:

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## First use

1. Install [Codex](https://openai.com/codex/) and sign in.
2. Open Switcher. Go to **Dashboard → Add account** and sign in through your browser. Repeat for the accounts you want to use.
3. Open **Codex integration**, confirm the change, and click **Connect Codex**. When the Windows profile needs one-time setup, confirm local file storage and click **Set up and connect** instead. To switch from manual mode, choose **Automatic switching → Enable automatic switching and restart Codex**.
4. Send a message in Codex. Leave Switcher running while you work.

Pause or finish important tasks before restarting. If you use Codex inside ChatGPT, the restart closes the whole ChatGPT app.

## Keep long tasks running

- **“Selected model is at capacity”.** Switcher retries the model you selected.
- **“You've hit your usage limit”.** If the request can move to another account, Switcher picks an eligible one. If every eligible account is out of quota, an unpinned request can wait for a confirmed reset while quota checks are on.
- **OpenAI returns a temporary server error (such as HTTP 502, 503, or 504), or the connection to OpenAI drops.** Switcher retries before Codex starts responding or using tools.

**For overnight work:** open **Dashboard → Configure selection → Reliability**. Set **8 hours**, **3,000 attempts per request**, and a **10-second retry interval**. Leave Codex and Switcher open and keep your computer awake. Switcher stops retrying if you cancel the request, restart Codex, or Codex loses its connection to Switcher.

<details>
<summary>Automatic switching and recovery settings</summary>

![Automatic account selection and recovery settings](docs/assets/screenshots/automatic-routing.png)

[Retry settings, account priorities, and when a request stays on the same account](docs/getting-started.md#priorities-ownership-and-recovery)

</details>

## Recovery

1. If Codex stops responding, open Switcher and try sending a message again.
2. If that did not help, save your work. Open **Codex integration → Turn off automatic switching**.
3. If prompted, choose your Codex account and click **Use and restart Codex**. Send a short message to check that Codex works without Switcher.

If Switcher will not open, [follow the recovery steps for your installer](docs/uninstall-and-recovery.md#if-switcher-wont-open). You don't need to reinstall Codex or delete its files.

<details>
<summary>Settings, updates, and uninstalling</summary>

![Switcher language, update, and compatibility settings](docs/assets/screenshots/settings.png)

- **Update:** go to **Settings → Updates → Check**. [Install the new version without losing your settings](docs/updates.md).
- **Uninstall:** [disconnect Codex first, then uninstall Switcher](docs/uninstall-and-recovery.md#return-to-codex-without-switcher).
- **More help:** [User guide](docs/guides/en.md) · [FAQ](docs/faq.md) · [Capabilities](docs/capabilities.md) · [Changelog](CHANGELOG.md) · [Build from source](.github/CONTRIBUTING.md).

</details>

<details>
<summary>Privacy and security</summary>

Switcher encrypts the credentials it saves in its own vault and has no telemetry. Codex's own `auth.json` file is separate and is not encrypted by Codex. Keep it private.

[Privacy](docs/PRIVACY.md) · [Security and vulnerability reporting](.github/SECURITY.md)

</details>

Copyright © 2026 Codex Switcher Contributors. Licensed under the [GNU GPL](LICENSE), version 3 or any later version (`GPL-3.0-or-later`). An independent project, not affiliated with OpenAI.
