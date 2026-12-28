import { Button, ErrorState } from "@lumo/ui";
import { useEffect, useState, type ReactNode } from "react";
import { useGitRead, type GitDiff } from "../lib/file-workbench-git";
import { t } from "../lib/i18n";
import { WorkspaceCode } from "./WorkspaceCode";

export function FileGitDiff({
  id,
  cwd,
  path,
  diff,
  revision,
  toolbar,
}: {
  id: string;
  cwd: string;
  path: string;
  diff: GitDiff;
  revision: number;
  toolbar: ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  useEffect(() => {
    const update = () => setDark(document.documentElement.dataset.theme === "dark");
    window.addEventListener("lumo:theme-change", update);
    return () => window.removeEventListener("lumo:theme-change", update);
  }, []);
  const action = "target" in diff ? "commitDiff" : "diff";
  const conflict = "conflict" in diff && diff.conflict;
  const refresh = ("target" in diff ? 0 : revision) + attempt;
  const comparison = useGitRead<{ original: string; modified: string }>(
    cwd,
    conflict ? undefined : action,
    { ...diff, path, editor: true },
    refresh,
  );
  const content = comparison?.value;
  const hasComparison = content && content.original !== content.modified;
  const patch = useGitRead<{ patch: string; truncated: boolean }>(
    cwd,
    conflict || comparison?.error || (content && !hasComparison) ? action : undefined,
    { ...diff, path },
    refresh,
  );
  return (
    <>
      {toolbar}
      <div
        className="workspace-file-pane"
        id={`file-pane-${id}`}
        role="tabpanel"
        aria-labelledby={`file-tab-${id}`}
      >
        {hasComparison && !comparison?.error ? (
          <WorkspaceCode
            dark={dark}
            path={path}
            original={content.original}
            value={content.modified}
          />
        ) : patch?.error ? (
          <ErrorState error={patch.error} title={t("无法读取文件差异", "Could not read file diff")}>
            <Button onClick={() => setAttempt((value) => value + 1)}>{t("重试", "Retry")}</Button>
          </ErrorState>
        ) : patch?.value ? (
          patch.value.patch ? (
            <div className="workspace-git-patch">
              {patch.value.truncated && (
                <p role="status">
                  {t("仅显示差异的前 2 MiB", "Showing the first 2 MiB of the diff")}
                </p>
              )}
              <pre tabIndex={0} aria-label={t("统一差异", "Unified diff")}>
                {patch.value.patch}
              </pre>
            </div>
          ) : (
            <div className="tool-empty">
              {t("此范围已没有文件变更", "No file changes remain in this section")}
            </div>
          )
        ) : (
          <div className="tool-empty" role="status">
            {t("正在读取文件差异…", "Reading file diff…")}
          </div>
        )}
      </div>
    </>
  );
}
