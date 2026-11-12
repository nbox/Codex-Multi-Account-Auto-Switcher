# README screenshots

These English-language screenshots show the actual application renderer with illustrative accounts
and quota values. All names are fictional and all email addresses use the reserved `example.com`
domain. No real credentials, conversations, or user data are loaded.

Available images:

- `dashboard.png` — eight accounts (four Plus, Pro, K12, and two Free), quotas, resets, and priorities;
- `automatic-routing.png` — automatic selection, account pools, model access, and recovery settings;
- `settings.png` — language, HTTP compatibility, storage, and application preferences.

## Regenerate

From the repository root, after installing workspace dependencies:

```sh
node scripts/readme-screenshots.mjs
```

The script starts a loopback-only Vite server and an isolated, hidden Electron window at 2× display
density. It uses the current React components and styles, not a separately recreated interface.
The production main process, credential vault, router, and Codex profile are never started.
Non-local renderer network requests are blocked. The temporary Electron profile is removed when
the script finishes; the three PNGs remain here. Sandboxed environments must permit local listening
and launching a GUI subprocess for this command.
