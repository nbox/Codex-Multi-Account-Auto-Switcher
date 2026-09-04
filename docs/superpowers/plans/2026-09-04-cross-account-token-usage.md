# Cross-Account Token Usage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add a separately labelled upstream token-activity summary for all saved accounts while preserving the exact automatic-router-only metrics.

**Architecture:** Normalize official Codex account-usage summary fields and daily buckets in the existing account-insights adapter. Share one main-process caching coordinator between account tooltips and a new bounded-concurrency Usage action exposed through strict IPC, then render its partial results independently from local usage history.

**Tech Stack:** TypeScript, Electron IPC/preload, React, Zod, Vitest, Testing Library, i18next JSON catalogs.

**Spec:** `docs/specs/2026-09-04-cross-account-token-usage-design.md`

## Global Constraints

- Never merge upstream token totals into `response_token_usage`.
- Keep credentials, provider account IDs, raw response bodies, and upstream errors in the main process.
- Accept at most 400 unique daily buckets per account and 1,024 accounts.
- Run at most three account insight reads concurrently.
- Cache and coalesce account insight reads for five minutes; allow explicit bypass.
- Keep all 10 renderer locales structurally identical and fully translated.
- Treat missing/late upstream statistics as partial data, not as zero usage.

---

### Task 1: Normalize upstream daily token buckets

**Files:**

- Modify: `packages/codex-integration/src/accounts/account-insights-adapter.ts`
- Test: `packages/codex-integration/src/accounts/account-insights-adapter.test.ts`

**Interfaces:**

- Consumes: `GET /backend-api/wham/profiles/me` response.
- Produces: `CodexAccountProfileInsights.dailyUsageBuckets: readonly { startDate: string; tokens: number }[]` plus metadata dates read from either root/statistics metadata.

- [x] **Step 1: Write the failing normalization tests**

Add response fixtures containing unordered/duplicated valid buckets, invalid dates, fractional/negative counts, root-level lifetime fields, and `metadata.stats_as_of`/`metadata.generated_at`. Assert a sorted, unique, bounded safe DTO.

- [x] **Step 2: Run the adapter test and verify failure**

Run: `corepack pnpm vitest run packages/codex-integration/src/accounts/account-insights-adapter.test.ts`

Expected: FAIL because `dailyUsageBuckets` and metadata fallbacks are not normalized.

- [x] **Step 3: Implement strict bucket normalization**

Add:

```ts
export interface CodexAccountTokenUsageBucket {
  readonly startDate: string;
  readonly tokens: number;
}
```

Parse only canonical `YYYY-MM-DD` values and safe non-negative integer token counts, deduplicate by date, sort ascending, and cap accepted input/output at 400 entries.

- [x] **Step 4: Run the adapter tests**

Run: `corepack pnpm vitest run packages/codex-integration/src/accounts/account-insights-adapter.test.ts`

Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add packages/codex-integration/src/accounts/account-insights-adapter.ts packages/codex-integration/src/accounts/account-insights-adapter.test.ts
git commit -m "feat: normalize account token activity"
```

### Task 2: Share cached account insight reads

**Files:**

- Create: `apps/desktop/src/main/accounts/account-insights-coordinator.ts`
- Create: `apps/desktop/src/main/accounts/account-insights-coordinator.test.ts`
- Modify: `apps/desktop/src/main/accounts/desktop-account-actions.ts`
- Modify: `apps/desktop/src/main/accounts/desktop-account-actions.test.ts`
- Modify: `apps/desktop/src/main/accounts/account-runtime.ts`

**Interfaces:**

- Consumes: `AccountInsightsSource.get(accountId): Promise<CodexAccountInsights>`.
- Produces: `AccountInsightsCoordinator.get(accountId, { bypassCache?: boolean }): Promise<AccountInsightsSnapshot>` and `invalidate(accountId): void`.

- [x] **Step 1: Write failing coordinator tests**

Cover same-account request coalescing, five-minute cache reuse, bypass refresh, independent accounts, rejected-request cleanup, and invalidation.

- [x] **Step 2: Run the coordinator tests and verify failure**

Run: `corepack pnpm vitest run apps/desktop/src/main/accounts/account-insights-coordinator.test.ts`

Expected: FAIL because the coordinator does not exist.

- [x] **Step 3: Implement the coordinator and replace action-local caches**

The coordinator returns:

```ts
export interface AccountInsightsSnapshot extends CodexAccountInsights {
  readonly accountId: AccountId;
  readonly fetchedAt: string;
}
```

Instantiate it once in `createAccountRuntime`; inject the same instance into `DesktopAccountActions` and `DesktopUsageActions`. Preserve invalidation after successful authorization and removal.

- [x] **Step 4: Run account action/coordinator tests**

Run: `corepack pnpm vitest run apps/desktop/src/main/accounts/account-insights-coordinator.test.ts apps/desktop/src/main/accounts/desktop-account-actions.test.ts`

Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add apps/desktop/src/main/accounts/account-insights-coordinator.ts apps/desktop/src/main/accounts/account-insights-coordinator.test.ts apps/desktop/src/main/accounts/desktop-account-actions.ts apps/desktop/src/main/accounts/desktop-account-actions.test.ts apps/desktop/src/main/accounts/account-runtime.ts
git commit -m "refactor: share account insight cache"
```

### Task 3: Add the cross-account usage contract and aggregation

**Files:**

- Modify: `packages/shared-ipc/src/index.ts`
- Modify: `packages/shared-ipc/src/index.test.ts`
- Modify: `apps/desktop/src/main/usage/desktop-usage-actions.ts`
- Modify: `apps/desktop/src/main/usage/desktop-usage-actions.test.ts`
- Modify: `apps/desktop/src/main/usage/ipc-usage-service.ts`
- Modify: `apps/desktop/src/main/usage/ipc-usage-service.test.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/test/install-renderer-api.ts`

**Interfaces:**

- Consumes: saved account list and `AccountInsightsCoordinator` snapshots.
- Produces: `RendererApi.getAccountTokenUsage(startDate, endDate, bypassCache?)` returning account rows, date totals, aggregate totals, availability counts, and `coverage: "upstream-account-profile"`.

- [x] **Step 1: Write failing schema and aggregation tests**

Test strict request dates, 366-day cap, secret rejection, partial account failures, date filtering, per-day summation, missing lifetime totals, concurrency not exceeding three, and cache-bypass forwarding.

- [x] **Step 2: Run the contract and usage action tests and verify failure**

Run: `corepack pnpm vitest run packages/shared-ipc/src/index.test.ts apps/desktop/src/main/usage/desktop-usage-actions.test.ts apps/desktop/src/main/usage/ipc-usage-service.test.ts`

Expected: FAIL because the channel, schemas, method, and aggregation are absent.

- [x] **Step 3: Implement strict IPC and bounded aggregation**

Add `ipcChannels.getAccountTokenUsage`, strict Zod request/response schemas, preload validation, and a three-worker mapper. Return an unavailable row rather than rejecting when one account cannot be read.

- [x] **Step 4: Run contract and action tests**

Run: `corepack pnpm vitest run packages/shared-ipc/src/index.test.ts apps/desktop/src/main/usage/desktop-usage-actions.test.ts apps/desktop/src/main/usage/ipc-usage-service.test.ts`

Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add packages/shared-ipc/src/index.ts packages/shared-ipc/src/index.test.ts apps/desktop/src/main/usage/desktop-usage-actions.ts apps/desktop/src/main/usage/desktop-usage-actions.test.ts apps/desktop/src/main/usage/ipc-usage-service.ts apps/desktop/src/main/usage/ipc-usage-service.test.ts apps/desktop/src/preload/index.ts apps/desktop/test/install-renderer-api.ts
git commit -m "feat: aggregate token usage across accounts"
```

### Task 4: Render independent upstream usage

**Files:**

- Modify: `apps/desktop/src/renderer/features/usage/usage-screen.tsx`
- Modify: `apps/desktop/src/renderer/features/usage/usage-screen.test.tsx`
- Modify: `apps/desktop/src/renderer/features/usage/usage-screen.interaction.test.tsx`
- Modify: `apps/desktop/src/renderer/styles.css`
- Modify: `packages/localization/src/locales/*/renderer.json`
- Regenerate: `packages/localization/src/generated-translation-keys.ts`

**Interfaces:**

- Consumes: `AccountTokenUsageResponse` independently of `UsageSummaryResponse`.
- Produces: all-account cards, chart, partial/error/retry states, account table, and accurate native-manual explanatory copy.

- [x] **Step 1: Write failing renderer tests**

Assert independent loading, all-account totals/table/chart, unavailable account rows, partial notice, retry with `bypassCache: true`, selected date propagation, local data remaining visible on upstream failure, and native-manual wording.

- [x] **Step 2: Run renderer tests and verify failure**

Run: `corepack pnpm vitest run apps/desktop/src/renderer/features/usage/usage-screen.test.tsx apps/desktop/src/renderer/features/usage/usage-screen.interaction.test.tsx`

Expected: FAIL because the upstream section does not exist.

- [x] **Step 3: Implement the section and all 10 locales**

Keep upstream and local states separate. Use the existing account labels, date range controls, summary-card, usage-table, and chart visual language; do not display unavailable numeric fields as zero.

- [x] **Step 4: Generate and validate localization**

Run: `corepack pnpm --filter @codex-switcher/localization build && corepack pnpm check:localization`

Expected: all 10 locales and production key usage validate.

- [x] **Step 5: Run renderer tests**

Run: `corepack pnpm vitest run apps/desktop/src/renderer/features/usage/usage-screen.test.tsx apps/desktop/src/renderer/features/usage/usage-screen.interaction.test.tsx`

Expected: PASS.

- [x] **Step 6: Commit**

```bash
git add apps/desktop/src/renderer/features/usage/usage-screen.tsx apps/desktop/src/renderer/features/usage/usage-screen.test.tsx apps/desktop/src/renderer/features/usage/usage-screen.interaction.test.tsx apps/desktop/src/renderer/styles.css packages/localization/src
git commit -m "feat: show all-account token activity"
```

### Task 5: Documentation and release verification

**Files:**

- Modify: `README.md`
- Modify: `docs/getting-started.md`
- Modify: `docs/release-readiness-checklist.md`

**Interfaces:**

- Consumes: completed upstream/local Usage behavior.
- Produces: accurate user and release documentation.

- [x] **Step 1: Update documentation**

Document that upstream account activity covers both modes but can lag, while detailed token categories and request outcomes remain automatic-router-only.

- [x] **Step 2: Run focused verification**

Run:

```bash
corepack pnpm vitest run packages/codex-integration/src/accounts/account-insights-adapter.test.ts apps/desktop/src/main/accounts/account-insights-coordinator.test.ts apps/desktop/src/main/accounts/desktop-account-actions.test.ts apps/desktop/src/main/usage/desktop-usage-actions.test.ts apps/desktop/src/main/usage/ipc-usage-service.test.ts apps/desktop/src/renderer/features/usage/usage-screen.test.tsx apps/desktop/src/renderer/features/usage/usage-screen.interaction.test.tsx packages/shared-ipc/src/index.test.ts
```

Expected: PASS.

- [x] **Step 3: Run full verification sequentially**

Run:

```bash
corepack pnpm build
corepack pnpm lint
corepack pnpm test
git diff --check
```

Expected: production build, lint, architecture/localization checks, and every test pass; diff check returns no output.

- [x] **Step 4: Commit documentation**

```bash
git add README.md docs/getting-started.md docs/release-readiness-checklist.md
git commit -m "docs: explain cross-account token usage"
```
