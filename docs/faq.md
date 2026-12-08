# Frequently asked questions

## Is this an official OpenAI application?

No. Codex Multi-Account Auto-Switcher is an independent open-source desktop application. It is not
affiliated with, endorsed by, or supported by OpenAI.

## Does it bypass ChatGPT or Codex limits?

No. It only routes requests across accounts that you own and have authorized. Provider limits,
subscription rules, model access, and account policy still apply.

## Is this a replacement for ChatGPT or Codex?

No. It keeps the native Codex Desktop/CLI experience and adds local account management, quota
visibility, automatic routing, and recovery around it.

## What changes in Automatic switching?

New Codex work can be sent through an eligible local account pool. The native interface account,
ChatGPT projects, chats, files, tools, dictation, and voice remain part of the Codex application.

## What happens when an account reaches a limit?

Before visible output, Switcher can mark the account unavailable, retry within the configured budget,
and continue on another eligible account. It does not silently change the selected model.

## Can it replay a request after a tool call?

No. Once output, a tool event, or another side effect has been delivered, automatic replay is blocked
to prevent duplicate work or duplicate external actions.

## Does it move chats between accounts?

No. Switcher does not merge, copy, or rewrite account chat histories. The Storage page can inspect
and clean local Codex records through explicit, protected operations.

## Does it support Voice or dictation?

Codex's native voice and dictation remain available through the native Codex path when the account,
plan, workspace, and rollout provide them. Switcher does not proxy an active Voice/Realtime session
or fail it over between accounts.

## Are prompts, responses, or credentials uploaded to Switcher?

No. Credentials stay in operating-system secure storage. Local router history stores request metadata
and token categories, not prompt or response content. Diagnostic exports are redacted by default.

## Which platforms are supported?

Version 1 supports macOS 26 Tahoe on Apple Silicon and Intel, and Windows 11 x64. Linux is not part
of the published version 1 packages.

## How do I restore native Codex?

Open **Integration → Disconnect / restore native**. If Switcher shows the account picker, choose
an account and click **Use and restart Codex**. Send a short message in Codex to check that it works.
If Switcher will not open, follow [the steps for your installation](uninstall-and-recovery.md#if-switcher-wont-open).

## Where should I start?

Read [Getting started](getting-started.md), then choose **Automatic switching** or **Native manual**
from the Integration screen.
