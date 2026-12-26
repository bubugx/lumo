export const messageFilePreviewLimit = 3;

export type FileChange = {
  path: string;
  status: string;
  additions?: number;
  deletions?: number;
};

export type FileChangeSummary = { additions: number; deletions: number };

export function summarizeFileChanges(files: readonly FileChange[]): FileChangeSummary | undefined {
  let additions = 0;
  let deletions = 0;
  let known = false;
  for (const file of files) {
    if (typeof file.additions === "number") {
      additions += file.additions;
      known = true;
    }
    if (typeof file.deletions === "number") {
      deletions += file.deletions;
      known = true;
    }
  }
  return known ? { additions, deletions } : undefined;
}

export function filePathParts(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { directory: path.slice(0, index + 1), name: path.slice(index + 1) };
}
