import { describe, expect, test } from "bun:test";
import {
  allWorkspaceFolders,
  assignWorkspaceFolder,
  createWorkspaceFolder,
  deleteWorkspaceFolder,
  NON_PRIORITY_FOLDER_ID,
  NON_PRIORITY_FOLDER_NAME,
  partitionWorkspaceGroups,
  sanitizeWorkspaceFolderMap,
  sanitizeWorkspaceFolders,
  workspaceFolderKey,
} from "./workspaceFolders.ts";

describe("workspaceFolders", () => {
  test("always includes built-in Non-priority folder", () => {
    const folders = allWorkspaceFolders([]);
    expect(folders).toEqual([{ id: NON_PRIORITY_FOLDER_ID, name: NON_PRIORITY_FOLDER_NAME, builtin: true }]);
  });

  test("partitions priority workspaces on top and foldered workspaces below", () => {
    const groups = [
      { workspace: { workspace_id: "w1" } },
      { workspace: { workspace_id: "w2" } },
      { workspace: { workspace_id: "w3" } },
    ];
    const map = assignWorkspaceFolder({}, workspaceFolderKey("local", "w2"), NON_PRIORITY_FOLDER_ID);
    const result = partitionWorkspaceGroups(groups, "local", map, []);

    expect(result.priority.map((g) => g.workspace.workspace_id)).toEqual(["w1", "w3"]);
    expect(result.folders).toHaveLength(1);
    expect(result.folders[0]!.folder.id).toBe(NON_PRIORITY_FOLDER_ID);
    expect(result.folders[0]!.groups.map((g) => g.workspace.workspace_id)).toEqual(["w2"]);
  });

  test("moves workspace back to priority when assigned null", () => {
    const key = workspaceFolderKey("local", "w2");
    const assigned = assignWorkspaceFolder({}, key, NON_PRIORITY_FOLDER_ID);
    expect(assigned[key]).toBe(NON_PRIORITY_FOLDER_ID);
    const restored = assignWorkspaceFolder(assigned, key, null);
    expect(restored[key]).toBeUndefined();
  });

  test("creates custom folders with unique slugs and deletes them safely", () => {
    const created1 = createWorkspaceFolder([], "Client Work");
    expect(created1?.folder).toEqual({ id: "client-work", name: "Client Work" });
    const created2 = createWorkspaceFolder(created1!.folders, "Client Work");
    expect(created2?.folder).toEqual({ id: "client-work-2", name: "Client Work" });

    const map = assignWorkspaceFolder({}, workspaceFolderKey("local", "w9"), "client-work");
    const deleted = deleteWorkspaceFolder(created2!.folders, map, "client-work");
    expect(deleted.folders.map((f) => f.id)).toEqual(["client-work-2"]);
    expect(deleted.map).toEqual({});

    // Built-in Non-priority cannot be deleted
    const keepBuiltin = deleteWorkspaceFolder(deleted.folders, { "local:w1": NON_PRIORITY_FOLDER_ID }, NON_PRIORITY_FOLDER_ID);
    expect(keepBuiltin.map).toEqual({ "local:w1": NON_PRIORITY_FOLDER_ID });
  });

  test("sanitizes malformed folder lists and unknown folder references", () => {
    const folders = sanitizeWorkspaceFolders([
      { id: "non-priority", name: "Override" },
      { id: "archive", name: "  Archive  " },
      { id: "", name: "Bad" },
      "garbage",
    ]);
    expect(folders).toEqual([{ id: "archive", name: "Archive" }]);

    const map = sanitizeWorkspaceFolderMap(
      { "local:w1": NON_PRIORITY_FOLDER_ID, "local:w2": "archive", "local:w3": "missing" },
      folders,
    );
    expect(map).toEqual({ "local:w1": NON_PRIORITY_FOLDER_ID, "local:w2": "archive" });
  });
});
