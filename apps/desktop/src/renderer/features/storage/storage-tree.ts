import type { StorageInventoryResponse } from "@codex-switcher/shared-ipc";

export type StorageThread = StorageInventoryResponse["threads"][number];

export interface StorageTreeRow {
  readonly thread: StorageThread;
  readonly depth: number;
}

export interface StorageWorkspaceTree {
  readonly name: string;
  readonly rows: readonly StorageTreeRow[];
}

const MAX_VISUAL_DEPTH = 12;

function newestFirst(left: StorageThread, right: StorageThread): number {
  return right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id);
}

export function buildStorageWorkspaceTrees(
  threads: readonly StorageThread[],
  locale: string,
): readonly StorageWorkspaceTree[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const children = new Map<string, StorageThread[]>();
  const roots: StorageThread[] = [];
  for (const thread of threads) {
    if (
      thread.parentThreadId === null ||
      thread.parentThreadId === thread.id ||
      !byId.has(thread.parentThreadId)
    ) {
      roots.push(thread);
      continue;
    }
    const group = children.get(thread.parentThreadId) ?? [];
    group.push(thread);
    children.set(thread.parentThreadId, group);
  }
  for (const group of children.values()) group.sort(newestFirst);

  const workspaceRows = new Map<string, StorageTreeRow[]>();
  const visited = new Set<string>();
  const append = (thread: StorageThread, depth: number, workspaceName: string): void => {
    if (visited.has(thread.id)) return;
    visited.add(thread.id);
    const rows = workspaceRows.get(workspaceName) ?? [];
    rows.push({ thread, depth: Math.min(depth, MAX_VISUAL_DEPTH) });
    workspaceRows.set(workspaceName, rows);
    for (const child of children.get(thread.id) ?? []) {
      append(child, depth + 1, workspaceName);
    }
  };

  for (const root of roots.sort(newestFirst)) append(root, 0, root.workspaceName);
  for (const orphanedCycleMember of [...threads].sort(newestFirst)) {
    append(orphanedCycleMember, 0, orphanedCycleMember.workspaceName);
  }

  return [...workspaceRows.entries()]
    .sort(([left], [right]) => left.localeCompare(right, locale))
    .map(([name, rows]) => ({ name, rows }));
}
