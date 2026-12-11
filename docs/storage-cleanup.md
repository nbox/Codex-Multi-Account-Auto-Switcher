# Codex storage cleanup

Use **Storage → Free up space** to remove finished subagent chats and stale plugin catalog
cache. Switcher leaves unarchived main chats in place. [Помощь на русском](recovery.ru.md)

## Safe cleanup

1. Finish or pause Codex work. Switcher may close and reopen ChatGPT/Codex to clean chats.
2. Open **Storage**. Click **Review contents** if you want to change what will be removed. The
   default selects confirmed, finished subagents and stale entries in the plugin catalog cache.
   The full size of the Codex folder is not what cleanup will free.
3. Click **Free up space** and review the estimate. Choose one:
   - **Delete without recovery** removes the selection without keeping a copy.
   - **Save a copy on another disk…** saves the selected chats before deleting them, if their
     format supports it. Choose a folder on that disk, review the result, then click
     **Clean and restart Codex**.
4. When cleanup finishes, check the free disk space shown in **Storage**. If Codex did not
   reopen, start it from Applications or the Start menu.

<details>
<summary>What the categories mean</summary>

- **Protected chats:** active main chats that cleanup does not delete.
- **Subagents:** child chats spawned by another Codex task.
- **Archived:** archived main chats and their descendants. Select these explicitly; deleting an
  archived main chat also deletes its descendants.
- **Needs review:** Switcher could not confirm what the record is, so it leaves it alone.
- **Recovery snapshots:** copies you can restore later.

The profile breakdown includes databases, worktrees, attachments, plugins, and other cache files
that this action does not remove.

The Storage tab groups chats by the working directory recorded by Codex. These groups are not the
same as the projects assigned in Codex.

Persisted child chats are displayed below their parent. Codex-provided task names, agent roles, and
agent paths are used when available. Internal Guardian sessions do not have a user-assigned title,
so they are identified by their service role. Ephemeral subagent tasks shown inside a live Codex
chat are not presented as separate reclaimable files when Codex has not materialized them on disk.
Some persisted subagents do not appear in the ordinary Codex list. Switcher checks the native
descendant list for those files and only adds them to cleanup when it can verify their completed
turn and relationships. Do not archive the main chat to make a subagent selectable.

The preview estimates how much space the selection may free. After cleanup, Storage shows the
available space reported by the operating system. The confirmed chat selection is checked again
after Codex closes; if it changed, review a fresh preview. The dialog shows the current phase and
the number of chats processed during deletion. When the Codex index is unavailable,
chat cleanup is disabled, but you can still manage existing snapshots.

</details>

## Recovery snapshots and disk space

1. If your copy is on another disk, connect that disk.
2. Open **Storage → Recovery snapshots**. If the copy is not listed, click
   **Locate a recovery copy…** and select the snapshot folder.
3. Find the copy you want, click **Restore**, and confirm. Open Codex again if it did not reopen.

To free space used by an existing copy, choose **Move to another disk…**. Use **Delete snapshot**
only if you no longer need to restore it.

<details>
<summary>When a copy won't free space or can't be restored</summary>

A copy on the same disk can retain the space used by the deleted chats. Switcher checks free
space before deleting. Copies are not offered for compressed or paginated chat files. When
moving a copy, Switcher keeps the original if it cannot verify that the destination saved it.
Restore does not overwrite a different chat and may not restore custom titles or project assignments.

A separate chat move in **Integration** makes a temporary rollback copy. Changing modes or accounts
does not make this copy. Switcher normally removes it after verifying the move or rollback, and
keeps it if recovery is still needed. Storage shows each recognized copy separately. You can delete
an inactive copy after confirming; unrecognized files are shown without a delete action.

Storage also lists the small rotating `config.toml` backups created by integration changes. These
archives are individually removable and count toward the backup total. The active recovery artifact
used by a currently connected or interrupted integration is not offered for deletion. Every
managed snapshot or archive row shows its complete local path.

</details>

<details>
<summary>Privacy and implementation</summary>

Cleanup is local. Codex Switcher uses the installed Codex App Server as the deletion authority and
does not manually delete rows from the Codex state database. The renderer receives bounded chat
titles, agent labels, workspace folder names, relationships, timestamps, sizes, and the full path
of a Switcher-managed backup. Backup paths are shown only in this local window and are not written
to application logs or diagnostic bundles. Message bodies, responses, credentials, tokens,
rollout paths, and full chat working-directory paths remain excluded from logs and diagnostics.

If Codex changes its local protocol or a record cannot be classified safely, cleanup is disabled
for that record rather than guessing.

</details>
