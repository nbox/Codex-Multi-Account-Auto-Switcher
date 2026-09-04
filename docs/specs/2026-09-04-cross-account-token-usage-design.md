# Cross-account token usage design

## Goal

Show account-wide Codex token activity for every saved account on the Usage page, regardless of whether Codex is using automatic routing or native manual authentication.

## Data boundaries

The application has two different token data sources and must keep them visibly separate:

- **Upstream account activity** comes from the authenticated Codex profile usage response. It supplies lifetime totals, peak daily usage, streak metadata, and calendar-day token buckets for an account. It covers activity known to the account backend, including native manual use, but can be delayed or partial.
- **Locally observed router activity** comes from completed responses that passed through Switcher's automatic router. It supplies exact input, cached input, output, reasoning, model, and response-level totals for the locally retained interval.

Upstream totals must never be merged into `response_token_usage`: the two sources have different semantics and overlapping automatic-mode activity would be counted twice.

## User experience

The Usage page gets a separate “All accounts” section above the existing observed-token section. It shows:

- tokens in the selected calendar-date range, aggregated from upstream daily buckets;
- lifetime tokens reported by accounts;
- how many saved accounts supplied usable data;
- a daily aggregate chart;
- an account table with period tokens, lifetime tokens, peak daily tokens, and the upstream statistics date.

Unavailable accounts remain visible in the table. A partial-data notice states how many accounts could not be read. If no account supplies data, the section remains independently retryable and the local usage screen continues to work.

The native-manual notice states that only detailed local routing metrics are paused; the all-account upstream section remains available.

## Architecture

`probeCodexAccountInsights` normalizes bounded `stats.daily_usage_buckets` alongside the existing profile summary, retaining root-level and camelCase compatibility. Nested statistics take precedence, including an explicitly empty array. Cumulative and weekly buckets are not substitutes for daily usage. A main-process `AccountInsightsCoordinator` owns five-minute caching, request coalescing, and invalidation so the Overview tooltip and Usage aggregation share one upstream read per account.

A dedicated `getAccountTokenUsage` IPC operation accepts an inclusive `startDate` and `endDate`. `DesktopUsageActions` reads every saved account through the shared coordinator with concurrency limited to three, aggregates only valid calendar buckets, and returns a secret-free, partially successful response. This operation is independent of the existing local `getUsageSummary` operation so upstream latency or failure cannot block local history.

## Invariants and limits

- Upstream requests use saved credentials only in the main process.
- Access tokens, provider account IDs, response bodies, and upstream error messages never cross IPC or enter logs.
- Daily buckets are unique, sorted `YYYY-MM-DD` dates with non-negative safe-integer token counts.
- A response contains at most 400 daily buckets per account and at most 1,024 accounts.
- Aggregation uses bounded concurrency of three accounts.
- Missing lifetime totals are not converted to zero; aggregate completeness is reported separately.
- The selected interval is at most 366 inclusive calendar days.
- The UI labels upstream statistics as delayed account data and local statistics as exact router observations.

## Failure handling

Authentication, network, unsupported response, and missing-data failures affect only the corresponding account. If every account is unavailable, the IPC call still returns a valid response with unavailable rows; only infrastructure failures before per-account work may reject the call.

Reauthorization or account removal invalidates the shared account cache. A normal reload uses cached data for five minutes; an explicit retry bypasses the cache.
