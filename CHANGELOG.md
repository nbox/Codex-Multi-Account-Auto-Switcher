# Changelog

Notable user-visible changes are recorded here.

## Unreleased

### Seamless provider routing

- Mode changes keep existing chat provider IDs and switch only the request endpoint, so old chats
  continue through automatic or native routing without history migration or bulk backups.
- Automatic routing changes accounts on quota exhaustion before returning a visible error. Image
  operations stop on ambiguous upstream results instead of inviting a second submission.

## 0.1.22

- Check for new releases at startup and once per hour while the app is running.
- On macOS with Homebrew installed, the update dialog offers a copyable command for upgrading the
  cask; other platforms keep the direct installer action.

## 0.1.21

- Corrected the search regression test typing used by the GitHub release verification workflow.

## 0.1.20

- Fixed page search so the search field is not counted as a page result and remains focused while
  the query is edited.

## 0.1.19

- Improved startup responsiveness by moving history housekeeping and recovery inspection after the
  first window is shown, while keeping Codex binding reconciliation on the safe startup path.
- Added startup phase timings to local diagnostics for measuring future launch improvements.

## 0.1.18

- Added page search with Ctrl+F on Windows/Linux and Cmd+F on macOS. Search results can be moved
  with Enter or Shift+Enter and cleared with Escape.

## 0.1.17

- Main-branch releases now use one authoritative workflow; CI remains available for pull requests
  and non-main branches without duplicating release checks.

## 0.1.16

- Added a startup update prompt with platform-specific installer links and persistent options to
  skip a release or disable future update notifications.

## 0.1.15

- Automatic overload and model-capacity recovery now uses the configured retry and pool-round
  delays instead of turning provider Retry-After hints into hidden multi-minute waits.
- Provider Retry-After values remain available in diagnostics, while quota and rate-limit recovery
  keeps its server-provided cooldown behavior.

## 0.1.14

- Rebuilt the release after the identity/protocol correction so GitHub Actions publishes the
  updated installers and release metadata.

## 0.1.11

- Unified the released macOS display identity as Codex Switcher while preserving the legacy bundle
  path, artifact names, and data locations for in-place upgrades.
- Isolated development OAuth callbacks on `codex-switcher-dev` so they cannot launch an installed
  release application; release and Homebrew packaging checks now validate both identities.

## 0.1.10

- Automatic recovery switches to another eligible account immediately when a pre-visible
  server overload includes a provider retry-after hint, while retaining the failed account's
  cooldown and the existing long-lived pool recovery window.
- Recovery diagnostics show the overload cause, current phase, attempt details, and actual
  account switches without changing chat history or adding backups.

## 0.1.9

- Seamless manual ↔ automatic routing is enabled by default for development and public builds.
- Existing chats keep their provider IDs and history while their endpoint follows the selected mode.
- Automatic Homebrew cask synchronization runs after a successful GitHub Release publication.

## 0.1.8

- Added the Homebrew install command to every README and to release notes.
- Simplified the release download notes and kept the original runtime license files.

## 0.1.7

- Large requests can retry eligible accounts in a new round after temporary failures.
- Automatic recovery supports up to 12 hours and 10,000 attempts per request. Existing settings
  are preserved.
- Settings opens without waiting for usage statistics, shows the running Switcher version, and
  keeps controls inside the panel on narrow windows.
- Update checks fall back to the public GitHub release page when GitHub's API rejects the check
  with HTTP 403 or 429.

## 0.1.6

- The automatic retry banner explains why a request stopped and what to do next. Request IDs,
  attempt counts, and timers are available under **Details**.
- Diagnostics distinguish exhausted attempts, an expired recovery window, and a request that
  cannot move to another account. Retry rules and limits are unchanged.

## 0.1.5

- The macOS DMG shows first-launch instructions and links to Apple's illustrated guide.
- Switching modes, changing accounts, and restarting Codex no longer scan chat history. If older
  chats are missing, check them separately in **Can't see older chats?** and see the disk space
  needed before moving them. Rollback copies are temporary unless recovery is still needed.

## 0.1.4

- Documented installation from the Homebrew tap and added a check that the previous public
  app can find the newly published version.

## 0.1.2

### Added

- On Windows, first-time Codex integration can configure the file sign-in store after confirmation,
  without editing TOML by hand. Switcher checks Codex policy and the local sign-in before proceeding.
- macOS arm64/x64 and Windows x64 desktop packaging.
- Browser-based multi-account authorization with encrypted local credential storage.
- Automatic quota-aware routing and explicit manual account pins.
- HTTP routing by default. Local WebSocket requests fall back to HTTP in the default configuration.
- Reversible Codex configuration connection, disconnect, and repair.
- Dashboard, account, routing, usage, integration, diagnostics, settings, tray, notification, and
  onboarding interfaces.
- Compatibility mode for HTTP-only routing without background quota probes.
- Bundled `codex-routerctl` status, doctor, disconnect, repair, and diagnostic-export commands.
- Manual update checks, deterministic release checksums, and Homebrew Cask generation.
- A guarded **Restart Codex** action after integration changes, with an independent development
  launcher that prevents the local router from being terminated with Codex.
- Session-sticky automatic routing with bounded pre-visible recovery through eligible accounts
  for safe unanchored requests, within the configured attempt and deadline limits.
- Durable, secret-free response ownership so account-bound continuations stay on their original
  account across Switcher restarts.
- A local Codex storage cleaner with protected root chats, subagent/archive presets, exact
  previews, recovery snapshots, verified restore, and explicit backup lifecycle controls.
- Per-account P1–P5 routing priorities that take precedence over the selected automatic strategy.
- Packaged project and dependency licenses, Electron/Chromium notices, and a versioned component
  inventory with source information.
- Core user guides in all ten supported languages, covering setup, account modes, quotas,
  recovery, updates, removal, and important privacy and security limits.
- An offline public-documentation check for local links, supported anchors, assets, and
  translated navigation.
- A default-enabled Settings checkbox for the pool-limit overlay inside ChatGPT, with a local
  DevTools access warning and separate guidance for removing the overlay and closing the listener.
- Account plan labels and a read-only automatic replacement picker when removing the active
  Codex account, reusing the existing interface account selection policy.

### Fixed

- Manual and automatic switching explain when a separate Codex process is blocking the change
  and let you check again without changing accounts. An interrupted chat move has its own recovery
  action; checking a backup does not block account switching.
- Moving chat history reserves space for the rewritten files and rollback, then checks again after
  creating the backup. If the disk fills up, Switcher shows the reason and keeps recovery separate.
- Switcher checks the actual growth of temporary request files instead of requiring space for
  the maximum possible request. It still protects a disk reserve and distinguishes low disk
  space from a busy temporary-storage budget.
- Local HTTP uploads now return a clear error when temporary storage is unavailable instead of
  silently disconnecting. The preparation timeout measures inactivity and does not shorten
  upstream response streaming or recovery.
- Startup recovery now adopts a verified device-only Codex profile change without changing
  Automatic integration to Native manual mode or discarding its interface-account baseline.

- WebSocket stale-anchor errors use Codex's standard full-input retry wording while retaining
  their structured code and parameter; unrelated errors remain generic. This does not change
  retry budgets or establish that every installed Codex version completes the fallback.
- Local operational diagnostics separately report whether the bridge wrote a converted terminal
  error, without adding a second upstream response or exposing provider error text.
- The exact unsupported `previous_response_id` HTTP error now retains Codex's existing full-input
  recovery signal instead of becoming a generic terminal error. Client deltas are not replayed
  without their context; WebSocket-to-HTTP requests no longer receive router-injected anchors.
- Empty WebSocket response anchors are omitted from HTTP requests in both buffered and file-backed
  conversion paths; nonempty anchors and response ownership checks remain intact.
- Alternate-account retries, including repeated native prewarm attempts, no longer restore the
  original account's opaque turn state.
- Incomplete Responses events are forwarded as terminal, non-successful outcomes without a
  spurious stream-closed error. Native stale-anchor error signals retain their structured fields.
- Pre-visible selection, credential and admission waits respect the configured deadline and
  cancellation without shortening healthy response streaming to the remaining recovery budget.
- Existing local diagnostics distinguish canonical routes from request-shape heuristics and add
  a build identifier and allowlisted failure metadata without recording response content.
- WebSocket diagnostics now record bounded turn-boundary continuity and anchor/input presence so
  stale cross-turn chains can be distinguished from same-turn compaction failures without logging
  metadata values, response IDs or request content.

- Pre-visible SSE inactivity waits now use 120 seconds only for replayable request bodies of at
  least 4 MiB; ordinary and unknown-size requests retain 10 seconds, within the shared recovery
  deadline and existing replay protection.
- SSE control events no longer produce false error diagnostics or suppress successful account
  acceptance. Error summaries describe the actual failure event, not preceding metadata; buffered
  SSE responses now respect the same no-replay barrier after text or tool output as live streams.
- HTTP 200 responses that already contain a detected SSE error or truncated response no longer
  mark the selected account as successfully accepted. Healthy-stream affinity timing and
  retry/replay rules are unchanged; safe SSE error diagnostics also cover errors after output.
- Native/manual account selection now shows comparable rows with plan, account health, separate
  quota windows, reset times and freshness instead of a name-only dropdown. Quota presentation
  is shared with Dashboard; switching still requires an explicit account action.
- Integration disconnect now opens the existing native-account transition instead of detaching
  the configuration from a running Codex process. Mode changes do not modify chat history.
- Restart and recovery failures remain visible in native/manual and confirmation screens;
  refreshing an idle, healthy state clears resolved busy notices without hiding recovery errors.
  Diagnostics no longer report a successful launch as success when authentication failed.
- Unavailable snapshot deletion no longer incorrectly claims that chat-history repair is required.
- Bringing Switcher into focus from any screen rechecks enabled working accounts through the
  existing bounded quota coordinator, reusing checks from the last 60 seconds and respecting
  failure backoff. Compact indicators and keyboard-accessible quota details show freshness and
  check status without adding account-row height.
- Background quota sweeps check large account pools without repeatedly dropping accounts at
  the queue boundary. Stopping background work also prevents delayed checks from starting.
- Automatic quota checks account for snapshot freshness, all exhausted quota windows, and
  bounded retry backoff. Pausing background work also stops pending reset callbacks.
- Cached accounts appear while native synchronization is pending, quota rows update
  progressively, and background observations reach the dashboard. Delayed replies cannot
  overwrite newer account state, and routing-diagnostic failures do not block quota checks.
- Accounts with unresolved sign-in or quota-check problems stay in **Needs attention** during
  failed checks. Only matching recovery evidence clears the cause; delayed results from older
  credentials cannot overwrite a newer sign-in, and incomplete quota data preserves the last
  valid snapshot.
- Pre-visible response inspection now treats complete provider control/keepalive events as
  activity, preventing healthy long-starting streams from being retried after a fixed ten-second
  total timer while retaining the shared recovery deadline.
- The default recovery window is eight hours. A separate attempt limit still applies. While
  waiting, a retry frees its active slot and can be cancelled. Provider `Retry-After` cannot
  extend the recovery deadline.

- Bounded account-token statistics loading with partial results and retry, and moved large local
  usage summaries to a read-only background worker with a bounded refresh queue.

- Desktop packaging builds workspace dependencies before compiling the application, including
  fresh release runners and standalone packaging commands.
- Recovery CLI resources exclude unrelated leftover files during repeated local packaging.
- Provider-confirmed model rejections now reach the account capability store through session
  routing, so subsequent eligible requests can avoid the unsupported account.
- Router shutdown drains admitted local writes before closing account storage and prevents late
  callbacks from reopening work, without waiting indefinitely for an unresponsive provider.
- Temporary request files and their storage reservations are cleaned up if finalization fails;
  successful replayable bodies retain ownership until disposal.
- Fresh dependency installations explicitly prepare the pinned Electron runtime before launcher
  and desktop-test code reads its executable path.
- Release source files are included in typed lint checks while generated artifacts stay excluded.
- Starting an older application build against a newer local database now gives recovery guidance
  instead of a raw migration error; the newer data is left unchanged.
- Integration guidance now explains temporary native-provider chat filtering and the exact
  data-preserving recovery path for a stopped local router.
- Pre-visible stream inspection now has one absolute deadline, directly cancels the concrete HTTP
  attempt, cannot be kept alive indefinitely by stalled reads or periodic `ping` events, and
  returns a structured timeout instead of an already-cancelled HTTP `200` when retries end.
- Session-history retagging now rechecks its transaction journal after acquiring the mutation
  lease, preventing an interleaving recovery journal from being overwritten.
- Interrupted native-auth transitions now pause automatic binding reconciliation and expose an
  explicit recovery action in the integration screen.
- The default retry interval is five seconds. The default limits are 100 attempts per request
  and five consecutive attempts per account. Change them in **Configure selection → Reliability**.
- Native prewarm telemetry events are accepted without advancing response sequence numbers, and a
  stream that ends after response progress without a terminal event is recorded as failed.

### Security

- Loopback-only OAuth callback and authenticated local router.
- Secret-free renderer contracts, redacted logs/diagnostics, and local-only crash reporting.
- Fail-closed configuration mutation, replay barriers, parser bounds, supply-chain checks, fuzzing,
  and deterministic chaos tests.
- Updated the bundled Electron runtime, Undici, and development dependencies. The release
  inventory lists exact versions.
- The CI registry audit covers production dependencies and Electron separately from build-tool
  findings; it fails closed on incomplete reports or mismatched installed versions.

### Distribution

- macOS bundles receive an ad-hoc integrity signature but no trusted Developer ID signature or
  notarization. Windows installers remain unsigned.
- The application does not self-update; upgrades are manual through GitHub Releases or Homebrew.
