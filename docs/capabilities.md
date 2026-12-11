# What Codex Switcher supports

## Integration modes

- **Automatic switching:** for each new request, Switcher looks for an eligible account in your pool. It checks quota, model access (when enabled), and the account's status, then applies your account priorities and selection rules.
- **Native manual:** choose one account for Codex and confirm the restart. Switcher does not route model requests in this mode.
- You can pin an account for new chats without switching the account shown in the Codex interface. Codex still handles chats, projects, files, tools, voice, and dictation. Switcher does not migrate a running voice session.

## Limits and failure recovery

| Situation                                                  | What Switcher does                                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| An account reaches a limit                                 | Tries another eligible account if the request can move. With quota checks on, a request that can switch accounts can wait for a confirmed reset. |
| A temporary server or network error occurs before output   | Retries within the configured time and attempt limits. The selected model does not change.                                                       |
| The continuation needs a previous response on one account  | Keeps the request with that account. The server context does not move between accounts.                                                          |
| Codex has shown output or an action may have run           | Does not replay the request.                                                                                                                     |
| An account cannot use the model or its sign-in has expired | Skips the account if the error persists. Re-authenticate in Switcher when prompted.                                                              |

[Configure retries and account priorities](getting-started.md#priorities-ownership-and-recovery).

## Account usage and disk space

- **Dashboard:** see each account's plan, remaining limits, and reset times when OpenAI reports them. Use a reset credit from the account menu when one is available.
- **Usage:** see OpenAI's account-level figures and Switcher's separate local record of automatic requests. The local record does not store prompts or responses.
- **Storage:** preview and remove completed subagent sessions, selected archived chats, and stale plugin catalog cache. Unarchived main chats aren't deleted. [Cleanup and copies](storage-cleanup.md).
- **Codex versions:** view official downloads offered for your platform. Switcher updates are checked separately in **Settings → Updates**.

## Platforms and data

Switcher targets macOS 26 Tahoe (Apple Silicon and Intel) and Windows 11 x64. There are no Linux or Windows ARM64 installers.

Switcher runs locally: its account vault and diagnostics are on your computer, and model requests still go to OpenAI. [Privacy](PRIVACY.md) · [Security](../.github/SECURITY.md).

## Related documentation

[Install Switcher](installation.md) · [User guide](guides/en.md) · [Return to ordinary Codex](uninstall-and-recovery.md) · [FAQ](faq.md)
