# Security policy

## Supported versions

Security fixes target the latest stable release. Older releases may receive a fix at maintainer
discretion, but users should upgrade after reviewing the release notes and checksums.

## Reporting a vulnerability

Do not open a public issue containing a vulnerability, access token, refresh token, authorization
code, account identifier, diagnostic export, private prompt, response, or local file path.

Use the repository's [private security report](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/security/advisories/new) when it is available.
If private reporting is unavailable, open a minimal public issue asking for a private maintainer
contact. Include no technical details or sensitive data in that issue.

A useful private report contains:

- affected version and operating system;
- impact and the security boundary that failed;
- minimal reproduction steps using non-sensitive test data;
- whether credentials, Codex configuration, local files, or release artifacts may be exposed;
- any safe workaround already tested.

There is no guaranteed response SLA. Maintainers will validate the report, limit disclosure while
a fix is prepared, publish remediation instructions when appropriate, and credit the reporter if
requested and safe.

## Security design

- Switcher's vault encrypts saved OAuth credentials using operating-system secure storage.
  Codex's own `auth.json` is a separate, unencrypted file. Don't share it.
- Decrypted credentials remain in the desktop main process and never cross renderer IPC.
- Native-manual switching is file-store-only, requires Codex to be stopped, uses atomic replacement
  plus an OS-encrypted rollback value, pauses Switcher refresh ownership, and fails closed on
  keyring, identity drift, or an incomplete operation journal.
- OAuth callbacks and the Codex router bind only to loopback.
- Router access requires a per-installation bearer value stored with private permissions.
- The application preserves unrelated Codex configuration and keeps reversible binding backups.
- Storage cleanup protects active top-level and unrecognized chats, uses Codex as the deletion
  authority, serializes mutations with integration changes, and accepts only manifest-verified
  application-owned recovery snapshots.
- Routing never replays a request on another account after visible output, possible side effects,
  or ambiguous recovery state.
- Normal logs and diagnostic exports redact credential-like values and do not include prompts or
  responses. Source builds can record sensitive data in a separate
  [local development trace](../docs/development-diagnostics.md#temporary-sensitive-http-error-capture).
- No telemetry or automatic crash uploads. Updates are manual.

## ChatGPT pool-limit overlay

**Settings → Show pool limits inside ChatGPT** is enabled by default. In automatic mode,
Switcher sends aggregate pool counts, quota values, and display/freshness metadata for this row
through a separate loopback DevTools endpoint; it does not send account emails, credentials,
prompts, or responses for the row. The endpoint itself provides broader debugging access to
ChatGPT, not a pool-only API, and has no separate authentication. The router's bearer value does
not protect it.
Loopback is not per-user authentication: other local processes can connect to the endpoint.

Turn the setting off in Switcher to remove the row and stop overlay updates. This does not close
an already-running DevTools listener. Finish or pause important tasks, then use Switcher's next
safe ChatGPT restart; with the setting off, Switcher omits the debugging flags. The restart can
close the whole ChatGPT application. This setting does not change routing, native audio/dictation,
or quota displays within Switcher.

## Unsigned releases

Release artifacts have no trusted publisher signature and are not notarized. macOS bundles carry
only an ad-hoc integrity signature, which does not establish publisher identity or Gatekeeper
trust. This is a known distribution limitation, not a security guarantee. Verify `SHA256SUMS.txt`
from the same GitHub Release before installing. The Homebrew Cask removes quarantine only from the
installed application; it does not create or replace its signature.

## Out of scope

Reports about upstream Codex, ChatGPT, OpenAI services, GitHub, Homebrew, Electron, or the operating
system should be sent to the responsible project unless this application introduces or amplifies
the issue.
