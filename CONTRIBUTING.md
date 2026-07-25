# Contributing

Contributions that improve correctness, security, compatibility, accessibility, documentation, or
maintainability are welcome.

## Development setup

Requirements:

- Node.js `22.20.0`;
- Corepack;
- the pnpm version pinned in `package.json`;
- macOS or Windows for desktop runtime and packaging checks.

From the repository root:

```sh
nvm use
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
```

Start the built application as an independent background development process:

```sh
corepack pnpm dev
```

Quit an existing development instance from the tray before rebuilding. The command deliberately
does not replace a healthy process that is already listening on the configured router port.

This is the normal manual-testing command. It returns after the loopback router is healthy and
keeps Switcher independent of Codex, so restarting Codex cannot terminate the router. Quit
Switcher from its tray menu.

Use foreground mode only when terminal output is specifically required:

```sh
corepack pnpm build
corepack pnpm dev:foreground
```

Do not use foreground mode from a terminal owned by Codex when testing **Restart Codex**. The
application detects that dependency and refuses the restart before terminating any process.

Run the Electron smoke test on a desktop session:

```sh
corepack pnpm test:desktop:smoke
```

For a real manual session, use the compact local trace and analyzer described in
[Development diagnostics](docs/development-diagnostics.md).

## Engineering rules

- Keep domain code independent of Electron, React, filesystem, database, and network details.
- Keep credentials and router identity out of the renderer, IPC responses, logs, tests, and
  diagnostics.
- Keep OAuth callbacks and router listeners loopback-only and authenticated where applicable.
- Preserve Codex configuration reversibly and do not modify the official Codex executable or
  system shortcuts.
- Preserve request/account ownership after visible output or possible side effects; never add
  unsafe cross-account replay.
- Keep automatic cross-account failover bounded to one alternate account, before visible output,
  and outside account-bound `previous_response_id` continuations.
- Prefer small explicit interfaces and tests over global state or speculative abstractions.
- Do not add telemetry, automatic crash uploads, an automatic updater, code signing, notarization,
  or install-time mutation outside the documented distribution boundary.

## Changes

1. Create a focused branch.
2. Add or update tests for behavior changes.
3. Run format, lint, typecheck, tests, and build.
4. Update public documentation and `CHANGELOG.md` when user-visible behavior changes.
5. Describe risk, compatibility impact, and manual verification in the pull request.

Do not include account credentials, private prompts/responses, diagnostic exports, personal paths,
or generated release artifacts in commits.

## Security reports

Do not submit vulnerabilities through a public pull request or issue. Follow
[SECURITY.md](SECURITY.md).
