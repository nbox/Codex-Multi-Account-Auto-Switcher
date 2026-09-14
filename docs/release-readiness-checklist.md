# Release readiness checklist

This is the canonical end-to-end checklist for the first public release. Complete the phases in
order. Do not treat a successful development run as proof that the packaged application works.

## Current audit status — 2026-09-13

The engineering release candidate has passed the automated gates and has no known P0/P1 blockers.
The production dependency audit is clean. A separate full audit reports advisories in development
and build tooling only; these are tracked as P2 maintenance and are not runtime release blockers.
The remaining work is release setup, human review, screenshots, and packaged macOS/Windows smoke
testing.

## Release exit criteria

A release is ready only when all of the following are true:

- the engineering gates in phase 1 are complete;
- the development happy path ends with a `PASS` trace;
- deliberate failure/recovery checks are completed in a separate session;
- the packaged macOS application passes automatic and manual smoke tests;
- the Windows package passes the GitHub Actions packaged smoke job;
- native Codex configuration and important chats are restored after testing;
- release metadata contains real repositories and publication is explicitly enabled;
- the version is increased only after the final release candidate is accepted;
- the GitHub Release, checksums, Homebrew Cask, and update check are verified after publication.

## Phase 1: complete the remaining engineering gates

Do these before spending time on the final manual test.

1. Verify usage-history retention with the 50 MiB setting and verify **Clear statistics**. Confirm
   that the oldest completed request groups are removed while accounts, credentials, current quota
   data, chats, and recent in-progress requests remain intact.
2. Confirm that `test:coverage`, `test:chaos`, and the production dependency audit remain required
   in CI; these gates are already present in the current workflow.
3. Run the complete local verification suite:

```sh
cd '/path/to/codex-multi-account-auto-switcher'
nvm use
npm run bootstrap
npm run format:check
npm run lint
npm run typecheck
npm test
npm run test:coverage
npm run test:chaos
npm run build
corepack pnpm audit --prod --audit-level low
```

4. Commit every accepted engineering change and confirm `git status --short` is empty.

## Phase 2: establish the native baseline

1. Finish or pause every valuable Codex task.
2. Fully quit an existing Switcher from its tray menu.
3. Restore native Codex if a previous test left automatic integration active.
4. Start Codex without Switcher and record:
   - the native account name and email;
   - its visible quota;
   - two or three important chats;
   - one archived test chat;
   - whether text, voice transcription, an image, and a regular file work.
5. Record the test start time. It will be used to locate the correct diagnostic events.
6. Confirm enough free disk space exists for history and cleanup recovery snapshots.

Do not delete `~/.codex`, session JSONL, Codex SQLite files, Switcher application data, or an
existing recovery snapshot to make the test appear clean.

## Phase 3: start one clean development trace

Use a normal Terminal window, not a terminal owned by the Codex task being tested:

```sh
cd '/path/to/codex-multi-account-auto-switcher'
nvm use
npm run dev
```

`npm run dev` installs the frozen dependency graph, builds a profiling renderer, launches
Switcher independently, waits for the router
health check, and returns. On macOS it uses an ignored local **Codex Switcher.app** development
bundle; the Dock tooltip and the `codex-switcher://` browser confirmation must not display
**Electron**. The development application must not request access to Desktop or Documents, and
repeated development rebuilds must not request Keychain access again. Do not use
`dev:foreground` for restart testing and do not suspend it with `Ctrl+Z`.

## Phase 4: basic UI, tray, and account checks

Verify:

- every navigation section opens without an error;
- the first-use guide is expanded only on first launch and is collapsed below accounts later;
- long names and emails do not overlap statuses or buttons;
- an account without a distinct name does not repeat its email;
- the sidebar footer uses its full width and shows account count, integration mode, active account,
  percentage, and quota bar;
- closing the window keeps Switcher running;
- clicking the tray icon opens the menu without focusing the window;
- only **Open Codex Switcher** focuses the application window;
- tray account entries show current percentages.

For the account list:

1. Choose **Refresh all quotas** and verify sequential progress without UI freezing.
2. Test one account.
3. Disable it and enable it again; it must automatically return to **Ready**.
4. Start re-authorization, copy the URL, verify the clipboard, cancel, and confirm controls recover.
5. Re-authorize the account through the browser.
6. Verify the distinct name, email, plan/workspace, quota windows, reset time, and reset-credit
   availability.

Do not consume a real reset credit unless that irreversible server action is intentionally part of
the test.

## Phase 5: native-manual integration

1. Open **Integration** and select **Native manual**.
2. Merely selecting the tab must not change authorization or restart Codex.
3. Select account A and choose **Use and restart Codex**.
4. Verify:
   - one orderly Codex restart;
   - account A is active;
   - important and archived chats are still visible;
   - an existing chat and a new chat both work;
   - text, voice transcription, image attachment, and regular file attachment work.
5. Open the tray menu and switch to account B without opening the Switcher window.
6. Verify one orderly restart, account B, preserved chats, and updated tray/sidebar quota.
7. Switch back to account A from the Integration screen.
8. Open **Usage**. Account-wide upstream activity remains available. Detailed local collection must
   be marked paused, and native requests must not increase local routing or detailed token totals.
9. While native-manual mode remains active, sign in directly inside Codex with another account that
   is already stored in Switcher. Return focus to Switcher and verify that Dashboard, Integration,
   sidebar, and tray identify the actual Codex account rather than the previously selected one.
10. Verify that the previously selected account is no longer protected from removal, while the
    account actually used by Codex remains protected.
11. With a disposable account not yet stored in Switcher, repeat the direct Codex sign-in. Verify
    that Integration offers **Import from Codex**, requires an explicit click, creates no duplicate,
    does not open browser OAuth, refreshes quota when possible, and never exposes a token in logs or
    diagnostics.

## Phase 6: enter automatic switching deliberately

First test cancellation:

1. Select **Automatic switching**.
2. Confirm that a review screen appears and no state changes yet.
3. Confirm **Keep access to existing chats** is enabled by default.
4. Cancel and verify native mode/account remain unchanged.

Then activate it:

1. Select **Automatic switching** again.
2. Keep chat visibility enabled.
3. Choose **Enable automatic switching and restart Codex**.
4. Verify:
   - visible operation progress;
   - duplicate controls are disabled;
   - Codex restarts exactly once;
   - Switcher remains alive;
   - the result becomes **Connected and healthy**;
   - important chats remain visible;
   - leaving and returning to Integration does not lose the status.

On Dashboard, native **Use and restart Codex** actions must not be exposed while automatic mode is
active. Account cards must expose only automatic routing actions such as **Use only this account**.

## Phase 7: automatic routing behavior

Use separate disposable chats for strategy tests.

### Use until unavailable

1. Select the recommended strategy.
2. Send messages in two new chats.
3. The same healthy active account should be reused.
4. Continuations must stay with the account that accepted the chat.

### Highest verified balance

1. Refresh quotas.
2. Select the strategy.
3. Start a new chat.
4. The eligible account with the greatest verified balance should accept it.
5. Existing chats must not change owner.
6. When accounts expose independent 5-hour and weekly percentages, selection must use the most
   restrictive known window; equal balances prefer the freshest observation and nearest reset.
7. After a natural quota/rate-limit rejection, verify that the rejected account is cooled down,
   a fresh probe is queued, and a successful probe returns it to the eligible pool.

### Distribute evenly

1. Select the strategy.
2. Create three or four new chats.
3. New chats should rotate across eligible accounts.
4. Every continuation must remain sticky to its original account.

### Global account pin

1. Choose **Use only this account** on a healthy account.
2. Create a new chat and verify that account owns it.
3. Return to automatic selection.
4. Verify the next new chat follows the selected strategy.

### Account priorities

1. Set two eligible accounts to **P5** and another eligible account with a larger quota to **P3**.
2. With **Highest verified balance**, verify the stronger P5 account accepts a new chat and the P3
   account is ignored while either P5 account is usable.
3. Disable or naturally exhaust both P5 accounts and verify a new chat falls back to P3.
4. Restore one P5 account and verify it becomes preferred for the next new chat without moving any
   existing chat.
5. Choose **Use only this account** on the P3 account and verify the explicit lock overrides P5.
6. Repeat one priority change with an imported `auth.json` account and verify it participates in
   the same tier as an OAuth account.

### Account pools and model compatibility

1. Keep **Require confirmed model access** enabled.
2. Verify **Compatible accounts** can use every account whose live catalog contains the selected
   model.
3. Verify **Paid accounts only** excludes Free and unknown plans.
4. Verify **Free accounts only** excludes paid and unknown plans.
5. Verify **Free accounts first, paid fallback** uses a compatible Free account for new work and
   falls back to paid only when the Free stage has no eligible account.
6. Verify **Selected accounts** never routes outside its explicit allowlist.
7. Add personal and Team/workspace credentials with the same email and verify they appear as
   separate accounts with independent plan, quota, and routing-priority metadata.
8. Start a new chat with a model unavailable to at least one saved account and verify that account
   is not selected.
9. Confirm the selected model does not change during a capacity or account failover.

Do not manufacture a 429 in a valuable task. Real quota and capacity failover tests are optional
unless an account naturally becomes unavailable. Automated tests cover bounded same-account
capacity retry, compatible-account failover, model rejection caching, and the no-replay barrier
after visible output.

## Phase 8: transport and accounting regression checks

Before sending requests, record the visible values for requests, completed requests, errors,
failovers, and active-account changes.

Through automatic routing, verify:

- a new text request;
- several continuations;
- a new chat after changing strategy;
- voice transcription;
- an image;
- a medium-sized regular file;
- one simple read-only tool call;
- no endless reconnecting or syncing;
- no duplicated message or tool call.

After each successful ordinary request:

- request/completed totals update consistently;
- the error counter does not increase;
- failover remains unchanged unless a real retry occurred;
- an active-account change is counted only after a confirmed successful transition;
- the routed account and percentage in Switcher update after the response;
- Codex does not remain stuck on a stale zero-percent display after a successful routed refresh.

Do not manually send a 512 MiB payload. Boundary behavior is covered by automated tests.

## Phase 9: Usage

Verify live updates without reloading:

- all-account token activity loads for every saved account in automatic mode;
- the selected-period total, lifetime total, daily chart, and per-account rows never substitute
  zero for missing upstream data;
- a failed account produces a partial-data notice while other accounts remain visible;
- the retry action performs a fresh account-activity read;
- request, completion, error, failover, and active-account-change metrics;
- input, cached input, output, and reasoning tokens;
- account, model, and daily breakdowns;
- **Today**, **7 days**, **30 days**, and custom **From/To** dates;
- dates remain on one row at supported window widths;
- failover requests and active-account changes remain separate metrics;
- after switching to native-manual mode, all-account token activity remains available;
- native-manual requests did not appear in the separate detailed local token collection.

Then open **Settings → Usage history storage**:

1. Change the limit from 100 MiB to 50 MiB.
2. Return to Usage and verify that the displayed limit changes without deleting recent statistics.
3. Restore the intended 100 MiB default.

Automatic retention at the size boundary is covered by storage tests; do not generate artificial
traffic merely to fill 50 MiB during the manual test.

## Phase 10: leave automatic mode and preserve chats

1. Select **Native manual**.
2. The UI must state that existing chats stay available automatically. There is no opt-out
   checkbox for the reverse migration.
3. Select an account and choose **Use and restart Codex**.
4. Verify that the reverse history operation and mode transition complete as one workflow.
5. Confirm native account identity, important chats, text, voice, and file attachment.
6. Re-enter automatic mode once more and return to native mode to prove the transition is
   repeatable.

## Phase 11: Storage cleaner

Start with read-only inventory:

- workspaces and totals are plausible;
- subagents are nested below parent chats;
- names or useful roles are shown when Codex metadata provides them;
- active top-level chats are **Protected** with archive guidance;
- snapshots show full paths;
- the snapshot list is collapsed but **Delete all** remains visible;
- provider-retag and integration-configuration backups are included in managed totals.

Then use only a disposable subagent or archived test chat:

1. Keep recovery snapshot creation enabled.
2. Delete the selected disposable history.
3. Verify remaining chats and message sending.
4. Restore the new snapshot.
5. Verify the deleted test chat returned.
6. Delete only that verified test snapshot.

Never delete the active history-migration rollback snapshot before successful native restoration.

## Phase 12: settings and diagnostics

Verify:

- Russian, English, and **System default** localization;
- window, tray, notifications, and native dialogs update language;
- quiet mode persists;
- Diagnostics is always visible and forced on in development;
- compatibility mode persists.

Before clearing statistics, save one Diagnostics bundle as the manual-test evidence. Then:

1. Open Usage and choose **Clear statistics**.
2. Cancel the first confirmation and verify nothing changes.
3. Confirm the second attempt.
4. Verify local request, routing, and detailed token totals become empty while upstream account
   activity, accounts, credentials, current
   quotas, chats, and the saved Diagnostics bundle remain available.
5. Send one new automatic-mode request and verify collection starts again normally.

Test compatibility mode in a separate short session:

1. Select HTTP-only mode.
2. restart Switcher;
3. send one new short request;
4. restore HTTP + WebSocket;
5. restart Switcher and send another request.

Deliberate compatibility/failure tests should not be mixed into the clean happy-path trace.

## Phase 13: restore native Codex and close the trace

1. In Integration choose **Restore native configuration and chats**.
2. Wait for completion.
3. Verify disconnected/native status, original account, important chats, text, voice, files, and no
   reconnect loop.
4. Quit Switcher through the tray. Closing only the window does not close the trace session.

Analyze it:

```sh
npm run dev:trace:analyze
```

If log rotation occurred:

```sh
npm run dev:trace:analyze -- \
  "$HOME/Library/Application Support/Codex Multi-Account Auto-Switcher/logs/application.jsonl.previous" \
  "$HOME/Library/Application Support/Codex Multi-Account Auto-Switcher/logs/application.jsonl"
```

The release happy path requires `PASS`. For `REVIEW` or `FAIL`, retain:

- analyzer output;
- a Diagnostics export;
- screenshot and support code;
- exact local time;
- checklist phase and step;
- expected and actual behavior.

Fix confirmed defects and repeat the affected phase plus one clean happy-path trace.

## Emergency recovery

First export diagnostics when the UI still opens. Do not delete local Codex or Switcher data.
Completely quit Codex Desktop and standalone Codex CLI processes before mutation commands.

Read-only assessment:

```sh
cd '/path/to/codex-multi-account-auto-switcher'
nvm use
npm run recovery:status
npm run recovery:doctor
npm run recovery:history:status
npm run recovery:history:assess
npm run recovery:history:preview
```

If automatic integration cannot be removed:

```sh
npm run recovery:history:reverse
npm run recovery:disconnect
corepack pnpm recovery:doctor
corepack pnpm recovery:status
corepack pnpm recovery:history:status
```

If `history:assess` reports `adoptable: true`:

```sh
corepack pnpm recovery:history:adopt
corepack pnpm recovery:history:reverse
corepack pnpm recovery:disconnect
```

Use `recovery:history:restore` only after specific analysis. It can replace chats created after the
snapshot.

If the integration binding itself is damaged:

```sh
corepack pnpm recovery:build
node apps/desktop/build/codex-routerctl/codex-routerctl.mjs repair
corepack pnpm recovery:disconnect
corepack pnpm recovery:doctor
```

Restart native Codex only after the commands finish.

## Phase 14: packaged macOS candidate

After the development trace passes:

```sh
corepack pnpm --dir apps/desktop dist:mac
```

Verify both application bundles and DMGs:

```sh
VERSION="$(node -p "require('./apps/desktop/package.json').version")"

for app in \
  'release/mac/Codex Multi-Account Auto-Switcher.app' \
  'release/mac-arm64/Codex Multi-Account Auto-Switcher.app'
do
  codesign -dv --verbose=4 "$app" 2>&1 | \
    grep -E '^(Identifier|Format|Signature|TeamIdentifier)='
  codesign --verify --deep --strict --verbose=4 "$app"
done

hdiutil verify "release/codex-multi-account-auto-switcher-${VERSION}-macos-arm64.dmg"
hdiutil verify "release/codex-multi-account-auto-switcher-${VERSION}-macos-x64.dmg"
```

Expected signing state:

```text
Signature=adhoc
TeamIdentifier=not set
```

Ad-hoc signing checks bundle integrity but does not establish a trusted publisher or notarization.

Run automated packaged smoke on the local architecture:

```sh
PACKAGED_APP_PATH="$PWD/release/mac-arm64/Codex Multi-Account Auto-Switcher.app/Contents/MacOS/Codex Multi-Account Auto-Switcher" \
corepack pnpm test:desktop:smoke
```

Then quit the development instance, install the DMG copy into `/Applications`, and repeat this
short manual packaged flow:

1. launch from `/Applications`;
2. OAuth and browser return;
3. refresh quotas;
4. one native switch, including one tray switch;
5. activate automatic mode with chat visibility;
6. text, voice, image, and regular file;
7. verify successful requests do not increase errors;
8. restore native configuration and chats;
9. tray behavior;
10. Diagnostics hidden by default and enabled through Settings.

Packaged builds disable the development trace. Export a Diagnostics bundle manually after the
packaged test and retain the bounded operational log if an error occurred.

The Windows installer must separately pass the release workflow's Windows 11 packaged smoke job.
A real Windows manual install/uninstall smoke is strongly recommended before calling the release
stable.

## Phase 15: configure public release infrastructure

Do this only after the release candidate is accepted.

1. Create the public application repository and push the existing history without enabling
   publication.
2. Create the Homebrew tap repository and its `Casks` directory.
3. Create a narrowly scoped `HOMEBREW_TAP_TOKEN` with push access only to the tap repository and add
   it as an application-repository Actions secret.
4. Replace fixture values in `release-metadata.json`:
   - `mode`: `production`;
   - real GitHub owner and repository;
   - real tap owner, repository, and branch;
   - `publicReleaseEnabled`: `true`.
5. Move accepted `CHANGELOG.md` entries from **Unreleased** into a dated version section. Leave a
   new empty **Unreleased** section above it.
6. Validate before pushing:

```sh
corepack pnpm release:metadata:check
corepack pnpm release:plan
git diff --check
git status --short
```

The current local version is `0.1.0`, and the first push to a new remote intentionally cannot prove
a previous version. Therefore, perform the initial non-publishing push first, let CI pass, and use
a strictly greater version such as `0.1.1` (or the chosen higher release version) for the first
automatic public release.

## Phase 16: trigger and verify the release

1. Make the version increase in `apps/desktop/package.json` the final release-triggering change.
2. Commit it, confirm the tree is clean, and push to `main`.
3. Do not create the tag manually. The release workflow owns the immutable `v<version>` tag.
4. Watch all jobs:
   - release plan;
   - verification;
   - macOS arm64/x64 packaging and signature inspection;
   - Windows x64 packaging and PE inspection;
   - packaged smoke tests;
   - staging and checksums;
   - draft GitHub Release;
   - Homebrew Cask update;
   - final publication.
5. Verify the published Release contains exactly:
   - macOS arm64 DMG;
   - macOS x64 DMG;
   - Windows x64 installer;
   - `SHA256SUMS.txt`.
6. Download artifacts from the Release and verify checksums independently.
7. Install once from the public DMG and once through the public Homebrew Cask.
8. Confirm the in-app manual update check resolves the new GitHub Release.
9. Verify the README Latest Release link and installation commands from a signed-out browser.

If a transient workflow step fails, rerun the failed jobs. If source code must change before a tag
exists, make the fix and use a new greater patch version; a push with the same version intentionally
does not create another release. If an immutable draft/tag already exists, use the guarded
`recover-release` workflow only for that exact source. Use `sync-cask` only to reconcile the Cask
from an already verified published Release.

## Phase 17: post-release acceptance

For the first 24–48 hours:

- monitor private security reports and installation issues;
- verify no release asset or Cask checksum drift;
- keep the previous native recovery instructions easy to find;
- classify confirmed defects by data-loss/security risk before planning the next version;
- never request raw tokens, prompts, responses, or unredacted application data in public issues.
