# Frequently asked questions

## Can I use several accounts in the same Codex app?

Yes. Add each account you own to Switcher. In **Automatic switching**, Switcher can pick an account for new work. In **Native manual**, Codex uses the account you choose until you switch it again. The profile menu in Codex shows its own sign-in; Switcher shows the account selected for routing.

## What happens when an account reaches a limit?

Switcher can send a retryable request to another account with quota and access to the selected model. If the request depends on server context from one account, it stays with that account. If quota checks are on and no eligible account has capacity, a request that can switch accounts can wait for quota to return. Switcher does not increase any account's limits or change the model.

## Why didn't Switcher retry?

Switcher does not repeat a request after Codex starts responding or an action may already have run. It also stops when you click Stop, Codex restarts, or the connection between Codex and Switcher is lost. For time and attempt limits, see [Recovery settings](getting-started.md#priorities-ownership-and-recovery).

## Why are some chats missing after I changed modes?

Codex can hide chats from a different provider. Switcher doesn't move chats between accounts. In Switcher, open **Codex integration → Chat visibility**. Use **Migrate chats and restart** to see existing chats while connected. After disconnecting, use **Restore native chats** to bring back chats previously migrated by Switcher. [What to do if the list is still empty](uninstall-and-recovery.md#codex-keeps-reconnecting-or-the-chat-list-looks-empty-after-connecting).

## Does voice still work?

Codex handles voice and dictation. Those features depend on the account signed in to Codex, not the account chosen for each request. Switcher doesn't move a voice session between accounts.

## What stays on my computer?

Switcher saves account settings and encrypted sign-in data locally. Its usage history and diagnostic exports do not include prompts or replies. A chat backup you choose to create contains the selected chats. [What Switcher stores, including temporary request files](../PRIVACY.md).

## Which computers are supported?

macOS 26 Tahoe on Apple Silicon or Intel, and Windows 11 x64. There are no Linux or Windows ARM64 installers.

## How do I restore native Codex?

Open **Codex integration → Disconnect / restore native**. If Switcher shows the account picker, choose an account and click **Use and restart Codex**. Send a short message in Codex to check that it works. If Switcher won't open, follow [the steps for your installer](uninstall-and-recovery.md#if-switcher-wont-open).

[Quick start](../README.md#first-use) · [User guide](guides/en.md)
