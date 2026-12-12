# Development diagnostics

Use this page when testing a source build. If you installed Switcher from a release and Codex
won't connect, start with [Uninstall and recovery](uninstall-and-recovery.md#if-codex-stops-responding).

Development runs record a compact, secret-redacted trace for manual smoke testing. Packaged
releases do not record UI actions or renderer performance. They retain only the existing local
operational and error log needed for recovery; no diagnostic data is uploaded.

## Temporary sensitive HTTP error capture

**The development trace intentionally records HTTP error response bodies without redaction.**
It is enabled by default for development runs, independently of the Detailed logging switch.
Published builds do not capture these bodies.

`ROUTER_UPSTREAM_ERROR_BODY_SENSITIVE` in the local `application.jsonl` log records each received
HTTP error body chunk as unmasked `bodyText` and lossless `bodyBase64`, plus request/build/attempt
correlation, chunk index, and received byte count. Concatenate text in chunk-index order (including
the final decoder flush); for exact bytes concatenate the Base64-decoded chunks. No string
truncation or secret filtering is applied to these fields. The final `phase: complete` confirms
end-of-body; `incomplete` means the request was cancelled, the consumer stopped, or reading failed.
Existing body inspection/time limits and log rotation remain unchanged; this capture does not
drain an unlimited response after cancellation. Preserve the current log and `.previous` promptly.

The same event code records the original `data` payload of an inspected pre-visible SSE failure
inside HTTP 200, marked `format: sse-event-data`. It preserves unexpected fields without recording
successful response text. Neither capture separately records request bodies, authentication headers, or response
headers, but the provider may itself include private text, tokens, or identifiers in its error
body. Those values will be recorded verbatim. Treat both log files as confidential and do not
publish them or attach them to public issues. Raw capture records are excluded from the normal
shareable JSON diagnostics export; it is not a substitute for the raw local log files. Files
retain owner-only permissions.

`ROUTER_RECOVERY_ATTEMPT` records retry decisions with the request ID, attempt, status when available,
bounded error code or category, attempt duration, delay and remaining time. It does not include raw payloads.

### Unknown local WebSocket messages

When development tracing is enabled, a local WebSocket frame rejected before
the account pipeline is written as `ROUTER_LOCAL_MESSAGE_SENSITIVE`. This
forensic record contains the complete incoming frame as both UTF-8 text and
base64, its safe top-level `messageType`, route, parser stage, rejection reason,
and byte count. It is written only to the owner-local development log, is
excluded from diagnostic previews and exports, and must not be published. The
capture contains no request headers, cookies, or authorization metadata. It may
still contain prompts, tool arguments, or other user data, so treat the raw
JSONL file as private.

This channel is intentionally separate from the normal redacted protocol trace:
unknown fields are preserved verbatim for compatibility investigations, while
regular operational logging remains safe and bounded. Packaged production
runtime does not enable the forensic callback.

## Detailed logging for a failed transition

The **Detailed logging** switch in Settings is separate from the **Diagnostics section** switch.
It is off by default and enables extra integration and request tracing for 24 hours. The trace
records a correlation `transitionId`, step start/completion/failure, safe error names/messages and
durations for preflight, background-work pause, `auth.json` read/decrypt/write, binding changes,
history migration, compensation, and Codex restart. The expiry is persisted in the local
application data directory and is checked by the main process, so it also applies after a restart.

For generation requests, the trace records local receipt, account selection and real account
changes, upstream headers, stream release, retries and final delivery or cancellation. The export
has a separate bounded `routingTrace` section with local request IDs, timings and status codes,
without account identities, credentials, or message bodies. It cannot observe requests that
never reach the local router. Pair it with Codex timestamps when checking a new and a resumed chat.

Enable it immediately before reproducing a failure, then open **Diagnostics** and export the
redacted bundle or copy the matching log entries. Disable it after the session; it expires
automatically after 24 hours. Export and preview remain redacted even while detailed logging is
enabled: access/refresh/ID tokens, authorization headers, cookies, passwords, OAuth codes,
credentials, message bodies, and other secret material are excluded from this normal trace/export.
The temporary raw HTTP error capture described above is an explicit exception in the local logs.

## Router failure diagnostics

The local operational log records `ROUTER_HTTP_ATTEMPT_FAILED` for failed HTTP attempts and
response-body reads. It includes the phase, cancellation/timeout source, elapsed time, body-source
progress and bounded error names/codes. Body-source progress only confirms that bytes were handed
to fetch; it does not prove that the upstream server received them.

For streamed requests it also records the bounded attempt context (`attempt`, `sendOrdinal`), the
effective phase budget, remaining shared recovery time, and an allowlisted timeout reason such as
`upload-inactivity`, `upload-attempt-cap`, `headers-wait`, `recovery-deadline`, or
`response-body`. A large streamed request may produce one `ROUTER_HTTP_ATTEMPT_HEADERS` entry when
response headers arrive. That entry is a transport milestone, not a successful model response.
The upload inactivity budget measures progress from the local replayable body source; it is not a
delivery acknowledgement from the upstream server.

The current streamed-attempt cap is 300 seconds. This is a local product safety bound for one
attempt, chosen to allow unusually large request bodies without allowing one stalled attempt to
consume the whole recovery window; it is not an OpenAI or provider guarantee.

After headers, pre-visible SSE inspection allows 10 seconds without a complete control event
for ordinary requests, or 120 seconds for replayable bodies of at least 4 MiB. This uses the
known byte length without reading the body again. Both remain bounded by the shared recovery
deadline; visible output and tool effects retain the existing no-replay barrier.

Large interactive replayable requests use a local maximum of two logical attempts and one
attempt per account. This cap does not change the persisted retry preferences for ordinary
requests; it prevents a multi-megabyte context upload from consuming a long recovery profile
through repeated full replays. A credential refresh is a physical resend inside one logical
attempt. When failover changes accounts, the previous account's opaque `x-codex-turn-state` is
not forwarded, including a physical resend after refreshing the alternate account's token.

The WebSocket bridge emits a bounded terminal error envelope with a top-level HTTP status. If
an SSE body closes without `response.completed`, `response.failed`, `response.incomplete`, or
`error`, it emits the
distinct `stream_closed_before_terminal` code instead of leaving the native client waiting for
its own idle watchdog. These codes contain no provider message, credential, account identifier,
or response body.

The integration history-status IPC path returns the last known inventory immediately (or a
conservative empty preview on a cold start) and refreshes the full JSONL/SQLite inventory in the
background. Mutation workflows still use the authoritative blocking status before changing
history. This avoids awaiting a full inventory on the IPC read path; it is not worker isolation
and does not establish the absence of CPU/event-loop contention during inventory scanning.

Selection, credential acquisition/refresh and re-admission waits share the configured recovery
deadline and downstream cancellation. A late admission lease is released instead of resurrecting
a finished request. The deadline is not a total lifetime cap for healthy visible output; the
existing response-body inactivity timeout remains separate.

Request aggregates include the canonical `route` separately from heuristic `requestKind`, last
phase/outcome, allowlisted failure code/parameter/category and `accountChanged`/`turnStateDropped`
booleans. `compact-anchored-continuation` is a shape heuristic, not evidence of `/responses/compact`.
Unknown HTTP 400 causes stay unknown and do not gain retries. Normal builds stamp `buildId` from
the Git revision (with `-dirty` for tracked changes); standalone tsc/archive builds can report
`unversioned`. No branch names, paths, diffs, request bodies or upstream messages are stamped.

For the WebSocket-to-HTTP boundary, the same aggregate may include finite, payload-free witnesses:
whether `client_metadata` was present, whether the turn-metadata projection came from the frame,
the handshake, or was rejected by the bounded header limit, its size bucket, the request-kind labels
found in those projections, the session-key source and equality with `prompt_cache_key` when both
exist, the Responses Lite flag, and whether `stream` preceded `input` in the emitted body. These
witnesses describe conversion only; they do not establish account ownership, upstream acceptance,
or the cause of an HTTP 400. Exact root `detail` templates are summarized separately as a finite
kind/allowlisted field; arbitrary provider detail text is not part of these summaries and the labels do not
change retry or routing policy.

The confirmed HTTP 400 `{"detail":"Unsupported parameter: previous_response_id"}` is handled
separately from diagnostic labels. For a client-supplied anchor, the router returns the existing
`previous_response_not_found`/`previous_response_id` signal so Codex can rebuild full input; it
does not replay a potentially incremental window locally. The matcher is limited to that exact
root detail and HTTP status, not an arbitrary HTTP 400 or an SSE message inside HTTP 200.
The WebSocket-to-HTTP conversion omits a null anchor, preserves non-null client anchors, and
does not inject or hash/store its own continuity anchors. Durable response ownership remains
enabled. Other HTTP clients retain the existing continuity path: a verified router-injected
anchor can recover once using its retained complete input, without switching accounts merely
because the parameter was unsupported. No transcript is reconstructed or written to chat storage.
Synthetic coverage does not prove the installed Codex version's live full-input fallback.
The bridge uses Codex's standard stale-anchor message instead of a generic failure message.
The structured error code carries the retry signal in the inspected client source; matching
the standard wording makes the intended fallback understandable, but is not evidence that
a stalled chat has recovered. Confirm recovery by observing the next full-input request and its
successful terminal event, not by the wording or absence of an error banner alone.

`ROUTER_DOWNSTREAM_ERROR` is a separate operational witness for HTTP errors converted to a
WebSocket terminal error. It records the request/build correlation, bounded status, allowlisted
code/parameter and `delivery: written | unwritten`. `written` means the local socket write
completed, not that Codex received or acted on the error. This witness arrives after the routing
aggregate is finalized and is not counted as another upstream response or an incomplete request.

WebSocket conversion traces also include three bounded turn-boundary witnesses:
`turnMetadataContinuity` (`first`, `same`, `changed`, or `unavailable`),
`previousResponseIdPresent`, and `inputPresent`. They contain no metadata values or response IDs.
Use them to distinguish a stale response chain crossing a Codex turn from a same-turn compaction
failure. A `changed` value means only that the opaque turn metadata changed on the local socket;
it is evidence for correlation, not a routing or retry instruction.
It remains available when development tracing is disabled. Raw provider bodies are not included.

`ROUTER_UPSTREAM_SSE_ERROR` records detected response error events, including errors inside an
HTTP 200 response or after streaming output has started. Entries include the request correlation
ID, transport, request category, attempt, HTTP status and, when available, a bounded upstream error
code or field-shape summary. Raw error messages, response text, credentials and upstream response
IDs are not part of these SSE summaries. No error code is invented when the provider omits it.

Control events such as `response.metadata`, `keepalive` and `ping` are not classified as errors,
even if their metadata contains code-like fields. An SSE failure summary uses the actual error
envelope rather than an earlier control event. After text or a possible tool effect, error
observation does not authorize replay, including when the response body is already buffered.

Correlate these entries with `DEV_ROUTER_REQUEST` by `requestId` in development runs. Preserve the
active log and its `.previous` file promptly after a recurrence, before rotation. A stream ending
without a terminal response event is evidence of an incomplete response, not proof of a specific
network, account or provider defect. These diagnostics do not change retry budgets or permit
replaying visible output or tool effects.

## Trace contents

The development trace records:

- one start and end entry with application version, operating system, architecture, locale, and
  compatibility mode;
- one entry for each semantic mutating action, including the IPC channel, result, and duration;
- one periodic aggregate for read-only IPC calls, with call count, error count, total duration,
  and maximum duration per channel;
- one terminal summary per routed Codex request, including outcome, reason code, duration, event
  count, whether an account was selected, transport, safe request category, attempt and
  fallback/replay counts, bounded upstream outcome, and grouped protocol event types/sequences;
- application-level `router.recovery-heartbeat` events while a WebSocket request is safely waiting
  for its first visible result; these keep the native client informed during long backend recovery
  without pretending that the model produced output;
- one shutdown summary with the same protocol progress for any request that never reached a
  terminal routing state;
- one payload-free entry when a large HTTP or WebSocket request uses private temporary storage or
  reaches a request size or storage limit. HTTP storage rejections include a request ID and
  distinguish the disk reserve, actual disk exhaustion, system disk quota, and Switcher's
  temporary-storage budget. Disk-reserve rejections also record the available bytes, bytes needed
  for the next write, disk reserve, and outstanding reservations;
- periodic aggregate React Profiler samples with commit counts and durations;
- existing process, renderer, integration, startup, and shutdown errors.
- payload-free local-router rejection entries for unsupported or method-mismatched Codex routes;
  only a fixed route category, method, status, reason, and duration are recorded, so a missing
  endpoint such as a newly introduced image or search operation can be distinguished from an
  upstream error without storing the raw URL, query, headers, or request body.
- when detailed logging is enabled, correlated integration-transition step events with durations
  and sanitized error chains; the `transitionId` links these events to the terminal failure.

Prompts, model responses, request bodies, headers, tokens, credentials, email addresses, account
identifiers, chat identifiers, and upstream response identifiers are not part of the trace.
The separately marked temporary HTTP error-body records are exempt from this redaction guarantee.

Cancellation diagnostics describe what the router can prove. A WebSocket close initiated by Codex
is recorded as `downstream-websocket-close` (or a transport-close variant), while a local router
shutdown has its own reason. The router cannot reliably infer whether a downstream close came from
the user's Stop action or from an internal Codex watchdog, so it does not label either case as a
deliberate user cancellation.

Only consecutive entries with the same level, event code, message, and redacted details are
coalesced. The first entry is written immediately. When the sequence changes or the application
shuts down, `LOG_REPEAT_SUMMARY` records the total occurrence count and time span. Changed entries,
semantic actions, request terminal states, and errors remain distinct.

## Enable or disable

Tracing is enabled by default in the development runtime. The normal manual-testing command builds
the workspace, launches the application independently of the invoking terminal, waits for the
router health check, and then returns. On macOS it creates a local, ignored development bundle
named **Codex Switcher.app** so Dock labels and `codex-switcher://` system prompts use a branded
application name instead of **Electron.app**. This small launcher is signed once and then reused;
the changing application code stays outside the signed bundle. The launcher and a self-contained
runtime payload are staged under `~/Library/Caches/Codex Switcher/Development`, so the application
does not read executable code from a checkout inside Desktop or Documents. Rebuilding development
code therefore does not request protected-folder access or repeatedly request access to
**Codex Switcher Safe Storage** in macOS Keychain.
The first launch after creating or intentionally changing the launcher may require one explicit
**Always Allow** confirmation; ordinary source rebuilds reuse the same signed identity.
It also builds the profiling React renderer required for `DEV_RENDER_SUMMARY`:

```sh
npm run dev
```

This is also the clean-clone bootstrap command: it validates Node.js, uses Corepack from that same
Node.js installation, installs the frozen dependency graph, and then builds and starts Switcher.
It does not require a global pnpm executable or `corepack enable`.

### One-time pre-release Keychain identity migration

The August 2026 development branding change briefly created both
**codex-multi-account-auto-switcher Safe Storage** and **Codex Switcher Safe Storage**. This is a
development-only compatibility case and is not included in packaged applications. If the local
pre-release vault still uses the former identity, quit Switcher from the tray and run:

```sh
npm run dev:keychain:migrate
```

The command verifies both encrypted artifacts used by development builds: the credential-vault
master key and, when native manual mode has been used, the saved native `auth.json` baseline. It
passes decrypted material only through private child-process pipes, rewraps it under the permanent
identity, writes each document atomically, and verifies every changed envelope again. It does not
print credentials, modify account records, or delete either Keychain item. The operation is
idempotent and restores the original files if final verification fails. Do not use Keychain Access
to copy passwords between the two entries.

Quit an existing development instance from the tray before rebuilding. If the router is already
healthy, the launcher reports that Switcher is running and does not replace that process.

When the build is already current, this starts it without rebuilding. Use it only when the current
renderer was already produced by `pnpm dev`; a preceding production build intentionally omits the
React profiler:

```sh
npm run dev:start
```

Use foreground mode only when live terminal output is required:

```sh
npm run build
npm run dev:foreground
```

Disable it for a development run when required:

```sh
CODEX_SWITCHER_DEV_TRACE=0 npm run dev
```

Published packaged applications always disable the development trace. The locally generated macOS
launcher runs the normal unpackaged development runtime and is never a release artifact.

The independent mode is required when testing **Restart Codex** from a task running inside Codex.
A foreground Switcher launched by Codex would otherwise be part of the process tree being closed.
Switcher detects this condition and refuses the restart before changing any process state.

If the refusal is shown, quit the foreground Switcher, run `npm run dev` from a normal
Terminal window, and retry. Do not suspend the foreground command with `Ctrl+Z`: that also suspends
the router and leaves a connected Codex client without its local endpoint.

The log is stored at:

- macOS: `~/Library/Application Support/Codex Multi-Account Auto-Switcher/logs/application.jsonl`
- Windows: `%APPDATA%\Codex Multi-Account Auto-Switcher\logs\application.jsonl`

The active file rotates at 2 MiB and retains one `.previous` file.

For a local WebSocket `400 invalid_request`, look for `ROUTER_DOWNSTREAM_ERROR` with
`source: local`. Its regular record contains the request ID, safe message type, rejection stage
and reason, and input size. The complete input itself is available only in the separate
development-only `ROUTER_LOCAL_MESSAGE_SENSITIVE` record described above.

## Manual smoke session

Use a clean happy-path session for the release-readiness report:

1. Start the development application and confirm Dashboard, tray, and navigation load.
2. Add the intended test accounts; test each account and refresh quota.
3. Disable and re-enable one account.
4. Exercise Automatic routing, a healthy manual pin, and return to Automatic.
5. Connect the Codex integration and run a real short Codex request through the router.
6. With Automatic routing enabled, use an unanchored request to verify that pre-visible recovery
   respects the request deadline and per-request/per-account attempt budgets. It may retry the
   same account or select several eligible alternates within those bounds; it must never change
   the model or replay after visible output or a possible tool side effect. Do not manufacture a
   failure inside a task containing valuable state.
7. Exercise notification quiet mode, language selection, and diagnostics preview/export.
8. Return to the original settings when the test requires it.
9. Quit from the tray. Closing only the window does not complete the trace session.

Run deliberate failure and recovery scenarios in a separate session. Router failures are reported
for review even when they were intentional.

## Analyze

On the same machine, the default log path is detected automatically:

```sh
npm run dev:trace:analyze
```

Pass one or both rotated files explicitly when the session crosses a rotation:

```sh
npm run dev:trace:analyze -- \
  "/path/to/application.jsonl.previous" \
  "/path/to/application.jsonl"
```

Machine-readable output is available with `--json`.

## Development recovery commands

From the repository root, run these read-only checks to inspect the connection and chat history.
They build the local recovery tool but do not change the Codex profile:

```sh
corepack pnpm recovery:status
corepack pnpm recovery:doctor
corepack pnpm recovery:history:status
corepack pnpm recovery:history:assess
corepack pnpm recovery:history:preview
```

**Before changing anything:** save your work and quit Codex Desktop and every standalone Codex CLI
process. The history write commands below already confirm the change; they won't ask you again.
Choose only the action indicated by the [recovery guide](uninstall-and-recovery.md), then run the
read-only checks again. Do not edit Codex session files or databases by hand.

- Disconnect Switcher and return to Codex's own connection: `corepack pnpm recovery:disconnect`.
- Apply a reviewed chat visibility change: `corepack pnpm recovery:history:apply`.
- Reverse a previous chat visibility change: `corepack pnpm recovery:history:reverse`.
- If the assessment reports `adoptable: true`, clear the interrupted operation's record without
  rolling back newer chats: `corepack pnpm recovery:history:adopt`.
- Restore the exact recorded backup only when adoption is unavailable. **This may replace chats
  written after the backup:** `corepack pnpm recovery:history:restore`.

`PASS` requires a closed session, at least one semantic action, one completed router request, one
renderer profile interval, no failed action, no incomplete router request, no operational error,
and no performance finding. `REVIEW` identifies coverage gaps, intentionally failed router
scenarios, frequent polling, read failures, or a development render over 50 ms. A render over 200
ms is a failure. React StrictMode intentionally performs extra development work, so profiler
counts are diagnostic signals rather than production benchmarks.

The report is evidence for release readiness, not a substitute for checking visible behavior,
authorization in the system browser, tray behavior, or target-platform smoke tests.
