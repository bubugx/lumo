import { useEffect, useState } from "react";
import { GitBranch, GitFork } from "lucide-react";
import { call, desktop } from "../lib/bridge";

export function ProjectGitInfo({ cwd }: { cwd?: string }) {
  const [info, setInfo] = useState<{
    repository: boolean;
    branch?: string;
    worktree?: string;
  }>();
  useEffect(() => {
    let alive = true;
    setInfo(undefined);
    const refresh = () => {
      if (cwd && desktop)
        void call<typeof info>("project_git_info", { cwd })
          .then((value) => {
            if (alive) setInfo(value);
          })
          .catch(() => {
            if (alive) setInfo(undefined);
          });
    };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 15000);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [cwd]);
  if (!info?.repository) return null;
  return (
    <div className="project-git-info" aria-label="项目 Git 信息">
      <GitBranch size={12} />
      <span title={info.branch}>{info.branch}</span>
      {info.worktree && (
        <>
          <GitFork size={12} />
          <span title={`Worktree: ${info.worktree}`}>
            worktree · {info.worktree}
          </span>
        </>
      )}
    </div>
  );
}
