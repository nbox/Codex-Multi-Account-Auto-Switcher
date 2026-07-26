import { describe, expect, it } from "vitest";

import { buildStorageWorkspaceTrees, type StorageThread } from "./storage-tree.js";

function thread(
  id: string,
  parentThreadId: string | null,
  workspaceName = "Workspace",
): StorageThread {
  return {
    id,
    parentThreadId,
    name: id,
    agentNickname: null,
    agentRole: null,
    agentPath: null,
    subagentType: parentThreadId === null ? null : "spawned",
    workspaceName,
    archived: false,
    kind: parentThreadId === null ? "root" : "subagent",
    sizeBytes: 1,
    descendantCount: 0,
    descendantBytes: 0,
    updatedAt: "2026-07-26T12:00:00.000Z",
    protected: parentThreadId === null,
    snapshotAvailable: true,
  };
}

describe("buildStorageWorkspaceTrees", () => {
  it("places descendants immediately below their root and inherits its workspace", () => {
    const result = buildStorageWorkspaceTrees(
      [
        thread("grandchild", "child", "Other"),
        thread("root", null),
        thread("child", "root", "Other"),
      ],
      "en",
    );

    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe("Workspace");
    expect(result[0]?.rows.map(({ thread: item, depth }) => [item.id, depth])).toEqual([
      ["root", 0],
      ["child", 1],
      ["grandchild", 2],
    ]);
  });

  it("keeps orphaned and cyclic records visible exactly once", () => {
    const result = buildStorageWorkspaceTrees(
      [thread("orphan", "missing"), thread("cycle-a", "cycle-b"), thread("cycle-b", "cycle-a")],
      "en",
    );
    const ids = result.flatMap((workspace) => workspace.rows.map(({ thread: item }) => item.id));

    expect(ids.sort()).toEqual(["cycle-a", "cycle-b", "orphan"]);
  });
});
