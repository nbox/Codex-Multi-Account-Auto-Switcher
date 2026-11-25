# Codex storage cleanup

Open **Storage** to see the size of the Codex profile, how much disk space is free, and what is
selected for cleanup. The profile breakdown includes compressed and uncompressed history,
databases, cache, worktrees, and other files. The profile total is not the amount that can be freed.
Expand the disk breakdown to compare the size on disk with the portion eligible for cleanup.

## What the categories mean

- **Protected chats** are active top-level chats. Storage cleanup does not delete them.
- **Subagents** are child chats spawned by another Codex task.
- **Archived** includes archived top-level chats and archived descendants.
- **Needs review** means the local metadata was missing or contradictory. These entries are
  excluded from cleanup.
- **Recovery snapshots** are application-owned copies retained so a cleanup can be reversed.

The Storage tab groups chats by the working directory recorded by Codex. These groups are not the
same as the projects assigned in Codex.

Persisted child chats are displayed below their parent. Codex-provided task names, agent roles, and
agent paths are used when available. Internal Guardian sessions do not have a user-assigned title,
so they are identified by their service role. Ephemeral subagent tasks shown inside a live Codex
chat are not presented as separate reclaimable files when Codex has not materialized them on disk.
Some persisted subagents do not appear in the ordinary Codex list. Switcher checks the native
descendant list for those files and only adds them to cleanup when it can verify their completed
turn and relationships. Do not archive the main chat to make a subagent selectable.

## Safe cleanup

1. Save any active Codex work. Open **Storage → Free up space**.
2. Review the selection. The default includes verified subagents and stale entries from the
   remote plugin catalog cache. Archived main chats are opt-in. Worktrees, databases, plugins,
   attachments, and other cache files are not removed by this action.
3. Confirm **Delete without recovery**, or choose **Save a copy on another disk** for
   supported chat formats. No local copy is created in the first case.

The preview estimates how much space the selection may free. After cleanup, Storage shows the
available space reported by the operating system. The confirmed chat selection is checked again
after Codex closes; if it changed, review a fresh preview. The dialog shows the current phase and
the number of chats processed during deletion. When the Codex index is unavailable,
chat cleanup is disabled, but you can still manage existing snapshots.

## Recovery snapshots and disk space

A snapshot on the same volume can retain the blocks from the deleted chats. To preserve recovery
and free local space, select another disk. Switcher checks available space before deleting any
chat. Snapshots for compressed and paginated history are not currently offered: a copied rollout
alone cannot restore the newer Codex index.

Under **Recovery snapshots**, use **Move to another disk** to copy an existing snapshot, verify
it, and remove the original. If the destination path changes, select the individual snapshot
folder with **Locate snapshot**. If the destination does not support verifying directory writes,
Switcher keeps the original registered and leaves the external copy available to locate later.
To restore, choose **Restore**. Switcher verifies the history files and does not overwrite a
different chat. Snapshot restore does not guarantee recovery of index-only metadata such as
custom titles or project assignments.

The chat-visibility rollback snapshot belongs to the Integration workflow. Storage can delete it
after checking its managed path, manifest and operation ownership, without rehashing the entire
payload. Active or unverifiable operations prevent deletion; they do not by themselves prove that
history repair is needed. Visibility recovery itself remains under **Integration**.

Storage also lists the small rotating `config.toml` backups created by integration changes. These
archives are individually removable and count toward the backup total. The active recovery artifact
used by a currently connected or interrupted integration is not offered for deletion. Every
managed snapshot or archive row shows its complete local path.

## Privacy and implementation boundary

Cleanup is local. Codex Switcher uses the installed Codex App Server as the deletion authority and
does not manually delete rows from the Codex state database. The renderer receives bounded chat
titles, agent labels, workspace folder names, relationships, timestamps, sizes, and the full path
of a Switcher-managed backup. Backup paths are shown only in this local window and are not written
to application logs or diagnostic bundles. Message bodies, responses, credentials, tokens,
rollout paths, and full chat working-directory paths remain excluded from logs and diagnostics.

If Codex changes its local protocol or a record cannot be classified safely, cleanup is disabled
for that record rather than guessing.
