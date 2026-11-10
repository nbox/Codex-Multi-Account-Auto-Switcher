# Product capabilities

Codex Multi-Account Auto-Switcher is a local-first ChatGPT/Codex Desktop account manager and
quota-aware router for macOS and Windows. This page is the concise factual reference for users,
maintainers, and AI agents.

## Product facts

| Capability                                                | Status                     | Meaning                                                                                                       |
| --------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| ChatGPT/Codex Desktop account switching                   | Supported                  | Manage several accounts that you own and choose the active pool locally                                       |
| Automatic switching                                       | Supported                  | Route new Codex work through eligible accounts using quota, model, workspace, priority, and health            |
| Native manual mode                                        | Supported                  | Choose one native Codex credential and apply it through a guarded restart                                     |
| Quota monitoring                                          | Supported                  | Show provider-reported five-hour and weekly windows when available, reset times, plan, and pool capacity      |
| Model-aware routing                                       | Supported                  | Do not select an account until its access to the configured model is confirmed when model checking is enabled |
| Pre-output retry and failover                             | Supported                  | Retry within the configured budget and move to another eligible account before visible output                 |
| Continuation ownership                                    | Supported                  | Keep `previous_response_id` continuations with their verified account owner                                   |
| Replay after visible output or side effect                | Blocked by design          | Prevent duplicate text, tool calls, file changes, and other irreversible effects                              |
| Codex projects, files, tools, chats, dictation, and voice | Preserved natively         | These features remain in the Codex application rather than being reimplemented by Switcher                    |
| Voice/Realtime account failover                           | Not provided               | Switcher does not proxy or migrate an active voice session                                                    |
| Prompt and response storage                               | Not used by router history | Local usage history stores request metadata and token categories, not prompts or responses                    |
| Cloud account service                                     | Not provided               | The vault, router, and diagnostics run locally                                                                |
| Telemetry and advertising                                 | Not provided               | There is no analytics service, advertising SDK, or automatic crash upload                                     |
| Local history cleanup                                     | Supported                  | Preview protected records, create verified snapshots, and remove selected disposable sessions                 |
| Recovery CLI                                              | Supported                  | Use `codex-routerctl` for status, doctor, disconnect, history assessment, preview, restore, and reverse       |
| macOS                                                     | Supported                  | Apple Silicon and Intel on macOS 26 Tahoe                                                                     |
| Windows                                                   | Supported                  | Windows 11 x64                                                                                                |
| Linux                                                     | Not included in version 1  | No Linux package is published                                                                                 |

## Integration modes

### Automatic switching

The local loopback router handles new Codex requests. It selects an eligible account according to
the configured pool and strategy, keeps an accepted session account while it remains usable, and
applies bounded retry/failover before any visible response or side effect.

### Native manual

Codex uses one selected native credential. Switcher displays account, plan, quota, reset, and
freshness information, then applies a confirmed selection through a safe Codex restart.

## Failure behavior

| Situation                                             | Behavior                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| Confirmed quota or rate limit before output           | Mark the account unavailable and try another eligible account        |
| Network, timeout, 5xx, or capacity before output      | Retry within the configured recovery budget; fail over when eligible |
| Unsupported model or persistently invalid credentials | Exclude the account instead of retrying indefinitely                 |
| Visible response event already delivered              | Do not replay the request on another account                         |
| Tool call or other side effect already delivered      | Do not replay automatically                                          |
| Active voice or Realtime session                      | Remains on Codex's native path                                       |

## Security boundary

Credentials remain in operating-system secure storage and the main process. The router and OAuth
callback listen on loopback and use a local capability. Diagnostic exports are redacted by default;
temporary detailed capture is for local troubleshooting and must not be published.

## Related documentation

- [Frequently asked questions](faq.md)
- [Getting started](getting-started.md)
- [User guide](guides/en.md)
- [Installation](installation.md)
- [Uninstall and recovery](uninstall-and-recovery.md)
- [Development diagnostics](development-diagnostics.md)
