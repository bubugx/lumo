import { MessageFeedback, Button } from "@lumo/ui";
import { GitBranch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { useToolDock } from "../lib/tool-dock";
import { Popover } from "./Popover";
import { Tooltip } from "./Tooltip";

const pluginId = "lumo.git-workspace";
type BranchInfo = { branch: string | null; branches: string[] };

export function ProjectGitBranch({
  projectId,
  sessionId,
  busy,
}: {
  projectId: string;
  sessionId?: string;
  busy: boolean;
}) {
  const plugin = useHub((state) =>
    state.plugins.find(
      (item) => item.enabled && item.id === pluginId && item.manifest.contributes?.tool,
    ),
  );
  const [info, setInfo] = useState<BranchInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const branchWrite = useRef({ pending: false, revision: 0 });

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let reading = false;
    async function refresh() {
      if (document.hidden || reading || branchWrite.current.pending) return;
      const revision = branchWrite.current.revision;
      reading = true;
      try {
        const result = await call<BranchInfo | null>("project_git_branch", {
          projectId,
          sessionId,
          list: false,
        });
        if (active && branchWrite.current.revision === revision)
          setInfo((previous) => (previous?.branch === result?.branch ? previous : result));
      } catch {
        // Keep the last branch until the next refresh.
      } finally {
        reading = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [projectId, sessionId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setBranches(undefined);
    setError("");
    void call<BranchInfo | null>("project_git_branch", { projectId, sessionId, list: true })
      .then((result) => {
        if (active) setBranches(result?.branches ?? []);
      })
      .catch((err) => {
        if (active) setError(errorText(err));
      });
    return () => {
      active = false;
    };
  }, [open, projectId, sessionId]);

  async function switchBranch(branch: string) {
    branchWrite.current.pending = true;
    branchWrite.current.revision++;
    setPending(true);
    setError("");
    try {
      const result = await call<BranchInfo | null>("project_git_branch", {
        projectId,
        sessionId,
        list: false,
        switchTo: branch,
      });
      if (!result) throw Error("项目已切换，请重新打开分支列表");
      setInfo(result);
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      branchWrite.current.pending = false;
      setPending(false);
    }
  }

  function openPlugin() {
    const hub = useHub.getState();
    const dock = useToolDock.getState();
    const id = sessionId || "";
    const existing = dock.tabs.find(
      (tab) => tab.sessionId === id && tab.kind === "plugin" && tab.pluginId === pluginId,
    );
    if (existing) dock.select(existing.id);
    else
      dock.open("plugin", {
        sessionId: id,
        pluginId,
        title: plugin?.manifest.contributes?.tool?.label ?? "代码托管",
      });
    hub.update({ page: "workbench", tool: "files", pluginId, pluginSurface: "tool" });
  }

  if (!info) return null;
  const name = info.branch || "分离的 HEAD";
  const label = plugin ? `当前分支 ${name}，打开代码托管` : `当前分支 ${name}，切换分支`;
  const trigger = (
    <Button
      type="button"
      className="project-button project-git-branch"
      aria-label={label}
      disabled={!plugin && busy}
      onClick={plugin ? openPlugin : undefined}
    >
      <GitBranch size={14} aria-hidden="true" />
      <span>{name}</span>
    </Button>
  );

  if (plugin) return <Tooltip label={label}>{trigger}</Tooltip>;
  return (
    <Popover
      label="Git 分支"
      tooltip={label}
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      className="project-git-branches"
    >
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {!branches && !error && <p role="status">正在读取分支…</p>}
      {branches?.length === 0 && <p>还没有本地分支</p>}
      {branches?.map((branch) => (
        <Button
          key={branch}
          type="button"
          disabled={busy || pending || branch === info.branch}
          aria-current={branch === info.branch ? "true" : undefined}
          onClick={() => void switchBranch(branch)}
        >
          <span>{branch}</span>
          {branch === info.branch && <small>当前</small>}
        </Button>
      ))}
    </Popover>
  );
}
