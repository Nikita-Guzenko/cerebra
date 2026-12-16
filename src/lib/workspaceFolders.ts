/**
 * Collapsible sidebar workspace folders with a built-in "Non-priority" folder.
 * Folder definitions and workspace-to-folder assignments live in shared settings
 * (persisted in ~/.config/ovis/preferences.json via /api/preferences) so they
 * sync across desktop and iPhone.
 */

export const NON_PRIORITY_FOLDER_ID = "non-priority";
export const NON_PRIORITY_FOLDER_NAME = "Non-priority";

export const MAX_WORKSPACE_FOLDERS = 24;
export const MAX_WORKSPACE_FOLDER_NAME = 48;
export const MAX_WORKSPACE_FOLDER_ASSIGNMENTS = 500;

export interface WorkspaceFolder {
  id: string;
  name: string;
  builtin?: boolean;
}

export const BUILTIN_WORKSPACE_FOLDERS: readonly WorkspaceFolder[] = [
  { id: NON_PRIORITY_FOLDER_ID, name: NON_PRIORITY_FOLDER_NAME, builtin: true },
];

export type WorkspaceFolderMap = Record<string, string>;

/** Stable cross-device key for a workspace on a machine. */
export function workspaceFolderKey(machineId: string, workspaceId: string): string {
  return `${machineId}:${workspaceId}`;
}

/** Built-in folders followed by custom user folders. */
export function allWorkspaceFolders(customFolders: readonly WorkspaceFolder[]): WorkspaceFolder[] {
  const seen = new Set<string>(BUILTIN_WORKSPACE_FOLDERS.map((folder) => folder.id));
  const merged: WorkspaceFolder[] = BUILTIN_WORKSPACE_FOLDERS.map((folder) => ({ ...folder }));
  for (const folder of customFolders) {
    if (!seen.has(folder.id)) {
      seen.add(folder.id);
      merged.push({ id: folder.id, name: folder.name });
    }
  }
  return merged;
}

/** Validate and clamp custom folder definitions from storage or /api/preferences. */
export function sanitizeWorkspaceFolders(raw: unknown): WorkspaceFolder[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(BUILTIN_WORKSPACE_FOLDERS.map((folder) => folder.id));
  const out: WorkspaceFolder[] = [];
  for (const item of raw) {
    if (out.length >= MAX_WORKSPACE_FOLDERS) break;
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec["id"] === "string" ? rec["id"].trim().slice(0, 64) : "";
    const name = typeof rec["name"] === "string" ? rec["name"].trim().slice(0, MAX_WORKSPACE_FOLDER_NAME) : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

/** Validate workspace-to-folder assignments; drops entries pointing to unknown folders. */
export function sanitizeWorkspaceFolderMap(raw: unknown, customFolders: readonly WorkspaceFolder[]): WorkspaceFolderMap {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const validFolderIds = new Set(allWorkspaceFolders(customFolders).map((folder) => folder.id));
  const out: WorkspaceFolderMap = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_WORKSPACE_FOLDER_ASSIGNMENTS) break;
    if (typeof key !== "string" || key.length === 0 || key.length > 300) continue;
    if (typeof value !== "string" || !validFolderIds.has(value)) continue;
    out[key] = value;
    count += 1;
  }
  return out;
}

/** Return a new assignment map with `key` placed in `folderId` (or moved back to priority when null). */
export function assignWorkspaceFolder(
  map: Readonly<WorkspaceFolderMap>,
  key: string,
  folderId: string | null,
): WorkspaceFolderMap {
  const next: WorkspaceFolderMap = { ...map };
  if (folderId === null) delete next[key];
  else next[key] = folderId;
  return next;
}

/** Create a new custom folder with a slugged unique id; returns null if the name is blank or limit reached. */
export function createWorkspaceFolder(
  customFolders: readonly WorkspaceFolder[],
  rawName: string,
): { folder: WorkspaceFolder; folders: WorkspaceFolder[] } | null {
  const name = rawName.trim().slice(0, MAX_WORKSPACE_FOLDER_NAME);
  if (!name || customFolders.length >= MAX_WORKSPACE_FOLDERS) return null;
  const existing = new Set(allWorkspaceFolders(customFolders).map((folder) => folder.id));
  const baseSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "folder";
  let id = baseSlug;
  let suffix = 2;
  while (existing.has(id)) {
    id = `${baseSlug}-${suffix}`;
    suffix += 1;
  }
  const folder: WorkspaceFolder = { id, name };
  return { folder, folders: [...customFolders, folder] };
}

/** Delete a custom folder (builtin folders cannot be deleted) and move its workspaces back to priority. */
export function deleteWorkspaceFolder(
  customFolders: readonly WorkspaceFolder[],
  map: Readonly<WorkspaceFolderMap>,
  folderId: string,
): { folders: WorkspaceFolder[]; map: WorkspaceFolderMap } {
  if (BUILTIN_WORKSPACE_FOLDERS.some((folder) => folder.id === folderId)) {
    return { folders: [...customFolders], map: { ...map } };
  }
  const folders = customFolders.filter((folder) => folder.id !== folderId);
  const nextMap: WorkspaceFolderMap = {};
  for (const [key, assigned] of Object.entries(map)) {
    if (assigned !== folderId) nextMap[key] = assigned;
  }
  return { folders, map: nextMap };
}

/** Partition top-level workspace groups into priority (unfoldered) and per-folder buckets. */
export function partitionWorkspaceGroups<T extends { workspace: { workspace_id: string } }>(
  groups: readonly T[],
  machineId: string,
  folderMap: Readonly<WorkspaceFolderMap>,
  customFolders: readonly WorkspaceFolder[],
): {
  priority: T[];
  folders: Array<{ folder: WorkspaceFolder; groups: T[] }>;
} {
  const folders = allWorkspaceFolders(customFolders);
  const buckets = new Map<string, T[]>(folders.map((folder) => [folder.id, []]));
  const priority: T[] = [];

  for (const group of groups) {
    const assigned = folderMap[workspaceFolderKey(machineId, group.workspace.workspace_id)];
    const bucket = assigned ? buckets.get(assigned) : undefined;
    if (bucket) bucket.push(group);
    else priority.push(group);
  }

  return {
    priority,
    folders: folders.map((folder) => ({ folder, groups: buckets.get(folder.id) ?? [] })),
  };
}
