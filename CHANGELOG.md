# Changelog

Notable user-visible changes are recorded here.

## Unreleased

### Added

- macOS arm64/x64 and Windows x64 desktop packaging.
- Browser-based multi-account authorization with encrypted local credential storage.
- Automatic quota-aware routing and explicit manual account pins.
- Local HTTP and WebSocket Responses routing with bounded failover and replay protection.
- Reversible Codex configuration connection, disconnect, and repair.
- Dashboard, account, routing, usage, integration, diagnostics, settings, tray, notification, and
  onboarding interfaces.
- Compatibility mode for HTTP-only routing without background quota probes.
- Bundled `codex-routerctl` status, doctor, disconnect, repair, and diagnostic-export commands.
- Manual update checks, deterministic release checksums, and Homebrew Cask generation.
- A guarded **Restart Codex** action after integration changes, with an independent development
  launcher that prevents the local router from being terminated with Codex.
- Session-sticky automatic routing with one bounded pre-visible failover to another eligible
  account for safe unanchored requests.
- Durable, secret-free response ownership so account-bound continuations stay on their original
  account across Switcher restarts.
- A local Codex storage cleaner with protected root chats, subagent/archive presets, exact
  previews, recovery snapshots, verified restore, and explicit backup lifecycle controls.

### Fixed

- Starting an older application build against a newer local database now gives recovery guidance
  instead of a raw migration error; the newer data is left unchanged.
- Integration guidance now explains temporary native-provider chat filtering and the exact
  data-preserving recovery path for a stopped local router.

### Security

- Loopback-only OAuth callback and authenticated local router.
- Secret-free renderer contracts, redacted logs/diagnostics, and local-only crash reporting.
- Fail-closed configuration mutation, replay barriers, parser bounds, supply-chain checks, fuzzing,
  and deterministic chaos tests.

### Distribution

- macOS bundles receive an ad-hoc integrity signature but no trusted Developer ID signature or
  notarization. Windows installers remain unsigned.
- The application does not self-update; upgrades are manual through GitHub Releases or Homebrew.
