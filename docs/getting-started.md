# Getting started

First [install Switcher and sign in to Codex](installation.md). If Switcher cannot find the
Codex CLI, install the CLI for your system before connecting.

## 1. Add accounts

1. In Switcher, open **Dashboard → Add account**.
2. Sign in through your browser and return to Switcher.
3. Repeat for each account you want to use.

Use **Test** to check an account, **Refresh quota** to see its current limits, or
**Re-authenticate** when it needs a new sign-in.

Already have a saved sign-in? Click **Import credential file** and choose a Codex `auth.json`
or a Sub2API OAuth export. Don't share either file: it contains credentials.

## Language

The UI uses the first supported language reported by the operating system. Choose **Settings →
Language** to select a manual language or return to **System default**; the change applies to the
window, tray, notifications, and later native dialogs immediately. Switcher includes English,
Russian, Simplified Chinese, Spanish, German, French, Brazilian Portuguese, Hindi, Japanese, and
Korean. The README and [core user guide](guides/en.md) are available in each of these languages;
use their language switchers to choose yours. This page is the detailed English routing reference.
Machine-readable logs, recovery CLI output, and technical contributor instructions use English
for stable support and automation.

## 2. Choose a Codex integration mode

At the top of **Codex integration**, choose:

- **Automatic switching:** Switcher chooses an account for new work from your pool.
- **Native manual:** choose one account for Codex and confirm the restart.

Automatic mode keeps account-selection behavior on the same screen:

- **Use until unavailable** (recommended) keeps the accepted active account until its limit is
  exhausted or the upstream rejects it, then safely moves a new request.
- **Use the largest verified balance** chooses the eligible account with the highest verified remaining
  capacity for each new chat. With independent 5-hour and weekly windows, the most restrictive
  known percentage is used; ties prefer the freshest observation and nearest reset.
- **Distribute evenly** assigns each new chat to the next eligible account.

### Native interface sign-in versus routed account

Automatic mode still uses a real native Codex sign-in for account-dependent interface features,
including dictation. This **interface account** is separate from the account accepting a routed
request; the profile menu therefore need not show the currently routed account. A paid interface
account is preferred when it has a comparable verified quota reserve and is allowed by the pool.
Among suitable candidates, a lower user priority is preferred. A paid account with almost no
capacity is not preferred over an account with a verified reserve merely because it is paid.

For new unowned work, the interface account is considered after other eligible accounts without
changing its configured priority. Explicit pins and existing session ownership still win. With a
multi-account pool, new work is blocked on that final fallback when its fresh remaining quota is
10% or less, preserving some interface capacity. A single-account pool can use its one account
normally; it cannot avoid Codex's native 0% block if that account becomes exhausted. This does
not guarantee voice access or prevent every quota block: provider permissions, stale quota data,
and native service errors remain possible. Switcher does not swap the native login on the fly
during active work.

### Pool limits inside ChatGPT

**Settings → Show pool limits inside ChatGPT** is enabled by default. In automatic mode it adds
an aggregate-only pool row through a separate loopback DevTools endpoint with no additional
authentication. Loopback is not per-user authentication: other local processes can connect to
the endpoint, which provides broader debugging access, not just access to the row.

Turn the setting off to remove the row and stop its updates. This does not close an already-open
listener. Finish or pause important tasks, then use Switcher's next safe ChatGPT restart with
the setting off so it launches without the debugging flags; the restart can close the whole
ChatGPT application. The setting does not change routing, native audio/dictation, or quota
displays within Switcher. See [Security](../.github/SECURITY.md#chatgpt-pool-limit-overlay).

### Priorities, ownership, and recovery

Each account has a routing priority from **P1** to **P5**, with **P3** as the default. Automatic
mode first finds the highest priority tier containing at least one usable account, then applies the
selected strategy only within that tier. If every account in that tier becomes unavailable, the
next usable tier is considered. A global **Use only this account** lock and proven ownership of an
existing session override priority. Changing a priority therefore affects only new, unowned
requests; it never interrupts or migrates running chats. OAuth and imported `auth.json` accounts
use the same priority rules.

Disabled, re-authentication-required, cooling-down, and quota-exhausted accounts are excluded. An
accepted session prefers its account while it remains eligible. An unanchored request can use
another eligible account when that preference is no longer usable; a continuation relying on
`previous_response_id` requires its verified owner. When the provider confirms a quota or rate-limit
failure, the account is immediately marked unavailable locally and a fresh quota probe is queued.
A later successful probe returns it to the eligible pool; this still does not migrate an already
anchored chat.

To force all new chats through one account, open **Dashboard** and choose **Use only this account**
on the card where its current limits are visible. This is an explicit fail-hard lock: if the
account becomes unavailable, Switcher does not silently use another account. Choose **Restore
automatic selection** to remove the lock.

Before an unanchored request produces output, Automatic applies separate finite recovery budgets:
100 attempts across the request and 5 consecutive attempts on one account by default (configurable up to 10,000 and
10). Temporary network, timeout, 5xx, and capacity recovery uses a five-second base interval;
the setting supports 1–15 seconds. Some paths add small jitter, and a bounded provider `Retry-After`
can extend one wait. After a 401, a supported Switcher-owned session can refresh once and retry
safely if its access token changes; Switcher does not independently refresh a Codex-owned native
token. Unresolved authentication, confirmed quota, and unsupported-model failures can select
another eligible account only when replay is safe. The default recovery budget is eight hours
(configurable from 30 seconds to 12 hours). Recovery stops at the time or attempt limit. A
continuation carrying an account-owned `previous_response_id` is not moved: the other account does
not own that server context. The response-to-account owner is retained as secret-free local
metadata across Switcher restarts; if the owner cannot be proven, the continuation fails before
any upstream request. Changing the global mode also does not move an active response. Once output
is visible, a tool may have had a side effect, or recovery is ambiguous, the request is not replayed
elsewhere; start a new session to let Automatic choose a replacement safely.

With quota checks enabled, if no eligible account has quota, a safe, unpinned generation can wait
within the same recovery budget. Switcher checks for available quota without resending the
generation while waiting, then uses an eligible account with confirmed capacity. This does not
repair a native Codex sign-in error.

To let recovery run for hours, keep **8h** and set a sufficient attempt budget (for example **3,000** at a
**10s** base interval), and the desired per-account budget. These are upper bounds, not a promise
to send every ten seconds: provider `Retry-After`, account cooldowns and admission capacity can
lengthen a wait. Windows longer than 30 minutes honor provider waits up to the parser's 24-hour
safety bound, always capped by the selected request deadline. A waiting request releases its active
work slot; parked requests and replay bodies remain bounded. Recovery stops on cancellation,
disconnect, restart or capacity exhaustion. It does not restart a finished client turn or keep a
job alive after the original connection is lost.
While a request recovers, Switcher shows the attempt, elapsed time and next retry when known.
Use Stop in Codex to cancel the request and its pending retries.

For a stale router-injected response anchor, the router can make one fresh replay only when it
still has the complete request body and an exact bounded continuity proof, no output or tool
effect has occurred, and the request contains no account-scoped file reference. Client-supplied
anchors stay on their recorded owner. Missing or ambiguous proof fails locally instead of moving
the request to another account.

In native manual mode, **Dashboard** shows which account Codex currently uses and provides **Use and
restart Codex** on every eligible account. Switcher pauses token refresh ownership and synchronizes
a rotated native credential back into its encrypted vault before another switch. Returning to
automatic mode restores the protected native baseline as part of the transition,
then installs the selected interface account. Codex may therefore display that interface account,
not the original baseline account. Restoration can use refreshed credentials. Unsupported keyring ownership
fails closed. The same safe switch-and-restart operation is available from the tray account menu;
each account entry includes its last verified remaining quota.

If the user signs in directly through Codex, Switcher compares the current file credential's
provider account identifier with its encrypted accounts. In native-manual mode, an existing
account with a different saved session produces an explicit choice:

- **Use Codex sign-in** accepts the session currently in Codex and replaces that account's saved
  tokens in Switcher without restarting Codex.
- **Restore saved sign-in and restart Codex** reinstalls the saved session through the guarded
  stop, atomic replacement, and restart procedure.

The confirmation is rejected if either session changed after the choice was shown; refresh the
status and review the new state. Unexpected interface-credential changes in automatic mode block
credential actions with an explanation rather than silently accepting another token chain.
An expected native token rotation is synchronized only when ownership is verified.
For an unknown account in native-manual mode, **Integration** offers an explicit
**Import from Codex** action so the existing sign-in can be enrolled without a second browser OAuth
flow. If the credential is incomplete, ambiguous, or stored only in an unsupported keyring, the
import fails closed and the normal Switcher sign-in remains available.

Changing integration mode is always a two-step action. Selecting **Automatic switching** only opens
a confirmation; it does not change Codex. Review the chat-visibility notice and choose **Enable automatic
switching and restart Codex** to apply it. Selecting **Native manual** likewise requires choosing an
account with **Use and restart Codex**. You can cancel either preview without changing the current
configuration.

The native/manual chooser shows all saved accounts with their plan, status, separate five-hour
and weekly quotas (when reported), reset times and quota freshness. Compare the rows and choose
**Use and restart Codex** on the account you want. The current account is highlighted; opening
the chooser does not automatically select a different paid account or restart Codex. Account
management, authorization and detailed actions remain on **Dashboard**.

**Turn off automatic switching** opens that same native-account chooser; it does not detach a
running Codex from the router before you choose an account and confirm the restart.

For an initial connection when **Connect Codex** is shown:

1. Open **Integration**.
2. Confirm that **Codex CLI** is detected and **Router** is healthy.
3. Select the configuration-change consent checkbox. Connecting does not move your chats.
4. Choose **Connect Codex**.
5. Wait for **Connected and healthy**.

On Windows, **Set up and connect** replaces **Connect Codex** when the profile needs file-based
sign-in. Confirm local file storage and click the button. [What changes in your Windows profile](installation.md#windows).

Then choose the automatic account pool. **Compatible accounts** is the safe default. **Free accounts
first, paid fallback** uses a compatible Free account for new work when one is available and falls
back to a compatible paid account only after the Free stage is unavailable. Paid-only and
free-only pools use known subscription values; unrecognized plans are not guessed. **Selected
accounts** creates an explicit allowlist. Keep **Require confirmed model access** enabled for long
tasks so every routed account must advertise the exact model selected in Codex. Reliability
settings bound pre-output retries; they never authorize a silent model change or a replay after
text or a tool event has become visible.

Switcher normally gets the model list from OpenAI. If it can't fetch it, the list may come from
Codex's local cache or Switcher's built-in fallback. A model appearing on that list doesn't prove
that a particular account can use it.

Accounts with the same email are kept separate when their provider workspace or entitlement scope
differs. This is what allows a personal subscription and a Team, education, or other workspace to
have independent quotas and routing priorities.

The application adds a managed local provider binding to the Codex configuration while preserving
unrelated TOML settings. A recovery backup is kept in the application-data directory. The official
Codex binary and operating-system shortcuts are never changed.

Switching between **Automatic switching** and **Native manual** is seamless. Switcher changes
the endpoint used by Codex while keeping each chat's provider ID, history, and local files intact.
The next request in the same chat follows the newly selected mode; no chat transfer or bulk history
backup is required. Existing chats created by an older Switcher release remain supported through a
passive native compatibility entry. If a chat is still unavailable, use **Codex integration → Use
Switcher in older chats** as a recovery-only diagnostic; it is not part of normal mode switching.

Start a new Codex session after connecting. The application must remain
running so its loopback router can serve requests. Closing the window keeps the service available
in the tray. A left or right click on the tray icon opens the same menu; only **Open Codex
Switcher** opens the application window. Choose **Quit** from the tray when you want to stop it.

## Daily use

- **Dashboard** combines the setup guide, account, router, and quota state with authorization and
  quota controls. In native-manual mode it marks the account currently used by Codex and can switch
  accounts with one confirmed restart. In automatic mode it shows the active account and provides
  an explicit one-account lock next to current quota data.
- **Integration** selects automatic or native-manual operation. Automatic account-selection
  behavior is configured there as part of the same workflow.
- **Usage** first shows summary token activity reported by Codex across every saved account. This
  summary works in automatic and native-manual modes, but upstream data can arrive late and does not
  include input, output, cached, or reasoning categories. A separate local section shows requests
  with pre-visible failover, confirmed active-account changes, and exact retained token categories
  by account, model, and UTC day for today, 7 days, 30 days, or a custom interval. That detailed
  history is read from SQLite and covers only traffic observed through automatic integration; it
  never stores prompt or response content. Native-manual mode pauses only detailed local collection
  and leaves both upstream account activity and prior automatic-routing history visible. Local
  routing and token statistics use a configurable disk budget (100 MiB by default). **Clear
  statistics** removes only that local history.
- **Storage** measures active, subagent, archived, and recovery-snapshot data. It protects active
  top-level chats and can clean disposable history with a verified snapshot; see
  [Codex storage cleanup](storage-cleanup.md).
- **Diagnostics** shows redacted health information and can save a local diagnostic JSON file.
- **Settings** controls launch at login, notifications, compatibility mode, the usage-history disk
  budget, and manual update checks.

## Protocol compatibility

Standard mode uses HTTP Responses with background quota checks. Use **Settings → Protocol
compatibility → Compatibility** only when you need to disable background quota checks. Restart the
application after changing the mode; both modes keep authenticated HTTP routing enabled.

For a temporary diagnostic override, start the development app with `CODEX_SWITCHER_HTTP_ONLY=1`.
The loopback
Responses route answers a native WebSocket handshake with `426 Upgrade Required`, so Codex can
fall back to HTTP instead of retrying a misleading `405 Method Not Allowed`. The override is
backward-compatible and is no longer required for normal development or packaged builds.

## Stop using the router

1. Open **Integration → Turn off automatic switching**.
2. If the account picker opens, choose an account and click **Use and restart Codex**. If Switcher restores the configuration without restarting, fully quit and reopen Codex.
3. Send a short message in Codex before quitting or uninstalling Switcher. If older chats are hidden, open **Can't see older chats?**, choose **Check for chats to move**, and select **Return chats to standard mode** if offered.

Automatic routing and the sign-in shown by native Codex have separate roles. Both a managed
automatic interface sign-in and a native-manual switch can transfer a complete native credential
while Codex is stopped, retaining an encrypted rollback value. Disconnecting restores the original
native baseline through the guarded procedure; it does not delete the other saved accounts.

If Switcher will not open, follow [the steps for your installation](uninstall-and-recovery.md#if-switcher-wont-open).
