# Codex storage cleanup

Codex Switcher can analyze local Codex chat storage and safely remove archived chats or histories
created by subagents. Open **Storage** to see measured disk use before deleting anything.

## What the categories mean

- **Protected chats** are active top-level chats. Storage cleanup does not delete them.
- **Subagents** are child chats spawned by another Codex task.
- **Archived** includes archived top-level chats and archived descendants.
- **Needs review** means the local metadata was missing or contradictory. These entries are never
  selected automatically.
- **Recovery snapshots** are application-owned copies retained so a cleanup can be reversed.

Codex does not store a separate canonical project object. The application groups chats by the
working directory recorded by Codex and calls each group a workspace.

Persisted child chats are displayed below their parent. Codex-provided task names, agent roles, and
agent paths are used when available. Internal Guardian sessions do not have a user-assigned title,
so they are identified by their service role. Ephemeral subagent tasks shown inside a live Codex
chat are not presented as separate reclaimable files when Codex has not materialized them on disk.

## Safe cleanup

1. Quit or save any active Codex work.
2. Open **Storage** and choose **Analyze again**.
3. Select subagents, archived chats, both groups, or individual rows.
4. Keep **Create a recovery snapshot** selected. You can choose an external folder if the internal
   disk is low on space.
5. Review the exact chat count, selected size, snapshot size, and immediate disk-space gain.
6. Choose **Clean and restart Codex**.
7. Confirm that the remaining chats and new messages work.
8. Delete the retained snapshot only when you no longer need rollback.

Deleting an archived top-level chat also deletes its descendants. The preview removes overlaps so
the same file is not counted twice.

## Recovery snapshots and disk space

A snapshot on the same disk can retain most or all blocks from the deleted chats. In that case the
space becomes available only after the snapshot is deleted. A snapshot on a different volume can
free the source volume immediately.

Use **Delete without a snapshot** only when recovery is unnecessary. This expert path requires a
second confirmation and cannot be undone by Codex Switcher.

To restore a cleanup, open **Storage → Recovery snapshots**, choose **Restore**, and allow the
application to close and restart Codex. Restoration refuses to overwrite a different chat file.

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
