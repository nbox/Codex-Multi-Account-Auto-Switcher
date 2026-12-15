# Contributing

Contributions that improve correctness, security, compatibility, accessibility, documentation, or
maintainability are welcome.

## Development setup

Requirements:

- [Git](https://git-scm.com/downloads);
- [Node.js 22.20.0](https://nodejs.org/dist/v22.20.0/);
- Corepack bundled with that Node.js release;
- macOS or Windows for desktop runtime and packaging checks.

In Terminal or PowerShell, clone the repository and enter it:

```sh
git clone https://github.com/nbox/Codex-Multi-Account-Auto-Switcher.git
cd Codex-Multi-Account-Auto-Switcher
```

On macOS or Linux with [nvm](https://github.com/nvm-sh/nvm), install and activate the pinned
Node.js version from the repository directory:

```sh
nvm install
nvm use
```

On Windows x64, install the [Node.js 22.20.0 x64 MSI](https://nodejs.org/dist/v22.20.0/node-v22.20.0-x64.msi),
then open a new PowerShell window in the repository folder. On either platform, run the following;
the first line should print `v22.20.0`.

```sh
node --version
npm run bootstrap
```

`npm run bootstrap` invokes Corepack from the active Node.js installation and installs the exact
pnpm version and frozen dependency graph. It does not depend on a global pnpm executable.
The root postinstall explicitly downloads and verifies the pinned Electron runtime without
launching it. If that download fails, restore network access and run `npm run runtime:prepare`
before building or running desktop tests. A lockfile-only or `--ignore-scripts` install does not
prepare the binary.

The complete release-validation set is:

```sh
npm run format:check
npm run check:docs
npm run lint
npm run typecheck
npm test
npm run test:coverage
npm run test:chaos
npm run audit:runtime
npm run build
```

From a fresh clone, build and start the application as an independent background process with one
command; it includes the bootstrap step:

```sh
npm run dev
```

Quit an existing development instance from the tray before rebuilding. The command deliberately
does not replace a healthy process that is already listening on the configured router port.

This is the normal manual-testing command. It returns after the loopback router is healthy and
keeps Switcher independent of Codex, so restarting Codex cannot terminate the router. Quit
Switcher from its tray menu.

Use test accounts and chats for development. The default development trace can save unfiltered
error details locally. Do not share those logs; see [Development diagnostics](../docs/development-diagnostics.md).

Use foreground mode only when terminal output is specifically required:

```sh
npm run dev:foreground
```

Do not use foreground mode from a terminal owned by Codex when testing **Restart Codex**. The
application detects that dependency and refuses the restart before terminating any process.

In a desktop session, build and run the Electron smoke test:

```sh
npm run build
npm run test:desktop:smoke
```

To build installation files locally after bootstrap, run one of these commands from the repository root:

- On a Mac: `corepack pnpm --dir apps/desktop dist:mac`
- On Windows x64: `corepack pnpm --dir apps/desktop dist:win`

Look in `release/` for the DMGs or the Windows setup EXE. These commands do not publish anything.

For a real manual session, use the compact local trace and analyzer described in
[Development diagnostics](../docs/development-diagnostics.md).
See [example development overrides](../docs/development.env.example) if you need to change
the local port or renderer URL.

The desktop icon source is `apps/desktop/build/icon.svg`. After editing it, run
`node apps/desktop/scripts/build-icons.mjs` on macOS and commit the regenerated PNG, ICNS,
and ICO together. Packaging uses the checked-in assets; CI does not need to regenerate them.

## Engineering rules

- Keep domain code independent of Electron, React, filesystem, database, and network details.
- Keep credentials and router identity out of the renderer, IPC responses, logs, tests, and
  diagnostics.
- Keep OAuth callbacks and router listeners loopback-only and authenticated where applicable.
- Preserve Codex configuration reversibly and do not modify the official Codex executable or
  system shortcuts.
- Preserve request/account ownership after visible output or possible side effects; never add
  unsafe cross-account replay.
- Keep recovery within the configured request deadline, attempt budget, and per-account budget.
  Cross-account retry is permitted only before visible output or possible tool side effects, with
  proven safe context; account-bound `previous_response_id` continuations keep their owner.
- Prefer small explicit interfaces and tests over global state or speculative abstractions.
- Do not add telemetry, automatic crash uploads, an automatic updater, code signing, notarization,
  or install-time mutation outside the documented distribution boundary.

## Changes

1. Use a focused branch, or stay on the existing branch explicitly selected by the maintainer.
2. Add or update tests for behavior changes.
3. Match validation to the change. For documentation-only work, run the public-doc checker and
   formatting checks on changed documents. For a small code change, run the affected component
   tests and scoped formatting/lint checks, followed by one final typecheck and build of the
   candidate. Use the complete set above for release validation or when a specific risk requires
   broader coverage; do not repeat full, coverage, chaos, or runtime-audit runs for unrelated
   changes. Report unperformed packaged/live checks and remaining advisories honestly.
4. Update public documentation and `CHANGELOG.md` when user-visible behavior changes.
5. Describe risk, compatibility impact, and manual verification in the pull request.

In user guides, start with what the reader wants to do. Name buttons as they appear in the app,
say where commands run, and put warnings before the action they affect. Link to detailed
references instead of repeating them in the README.

Keep maintenance changes separate from architecture experiments. Start with the existing
implementation, identify the smallest behavior change, and record a focused commit before
moving to the next task. If a fix needs a new client fork, storage layer, recovery mechanism,
entrypoint, or test environment, explain the dependency and obtain agreement before expanding
the task. Source checks alone do not establish that a live integration works.

### Seamless provider routing

Development builds and public installers use the seamless provider route. A mode change
switches the endpoint, not the chat's provider ID.
The production `codex-switcher` ID remains stable for released builds. The development launcher
uses a separate `codex-switcher-dev` scheme so OAuth callbacks cannot select an installed release.
In manual mode its
configuration has no Switcher address or token. Mode changes do not scan, rewrite, or
copy chat history. Startup and ordinary restart do not upgrade an existing binding.

Only the current trusted interface account bearer is admitted; pool selection remains
unchanged. The built-in client's retries are not controlled by the legacy provider table.
For generation/editing images, a received ambiguous downstream error is terminal instead
of a retryable 5xx. This does not claim exactly-once delivery after losing the local
connection. Before publication, verify live microphone dictation and the next
plain-text request from isolated test chats in both modes. Do not use a working profile
or conflate composer dictation with realtime voice calls. Before reverting to a build
without this route, fully detach its binding through the current integration service.

Do not include account credentials, private prompts/responses, diagnostic exports, personal paths,
or generated release artifacts in commits.

## Retrying a release

If a release fails before its tag is created, push the fix to `main` without changing the
desktop version. In **Actions → Release → Run workflow**, select `main` and
`retry-unpublished`, then enter the exact desktop version without the `v` prefix.
The workflow reruns verification and builds every installer before creating the tag.
If the tag already exists, use `recover-release` instead. Neither mode replaces a
published release.

## Documentation changes

Keep the README and core user guide in each supported language consistent with the implemented
behavior. Preserve technical commands and configuration keys; translate the explanation and
important privacy, security, and recovery warnings. Label links to English-only technical
references clearly. Use descriptive headings and links, natural search terms, and short readable
paragraphs rather than repetitive keywords. Use only redacted screenshots; omit empty screenshot
placeholders.

`npm run check:docs` runs an offline structural check of public Markdown, local links, supported
heading anchors, assets, and the ten-language navigation matrix. It does not contact external
URLs, execute HTML, replace a semantic translation review, or scan Git history for secrets.
Use ordinary inline/reference Markdown links, simple heading formatting, and quoted `href`/`src`
HTML attributes. The checker is not a complete Markdown renderer; if a new syntax is needed,
add an explicit tested contract instead of bypassing the gate.

## Security reports

Do not submit vulnerabilities through a public pull request or issue. Follow
[SECURITY.md](SECURITY.md).
