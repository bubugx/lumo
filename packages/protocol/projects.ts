/** A project owns conversations; mounted directories are optional. */
export type ProjectRoot = { id: string; name: string; path: string; filePath?: string };
export type ProjectDefinition = {
  id: string;
  name: string;
  /** Legacy launch path; every root remains an equal execution directory. */
  path: string;
  filePath?: string;
  /** Missing on legacy single-directory projects; [] means a virtual project. */
  roots?: ProjectRoot[];
  revision?: number;
  homePath?: string;
  /** Original single-directory location, retained only for legacy content and memory. */
  legacyPath?: string;
};

export function projectRoots(project: ProjectDefinition): ProjectRoot[] {
  return (
    project.roots ??
    (project.path
      ? [{ id: project.id, name: project.name, path: project.path, filePath: project.filePath }]
      : [])
  );
}

export function projectResourcePaths(project: ProjectDefinition): string[] {
  return [
    ...new Set(
      [project.homePath, ...projectRoots(project).map((root) => root.path)].filter(
        (value): value is string => !!value,
      ),
    ),
  ];
}

export function projectDirectoryLabel(project: ProjectDefinition): string {
  const count = projectRoots(project).length;
  return count ? `${count} 个关联目录` : "未关联目录";
}
