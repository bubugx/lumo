import { Button } from "@lumo/ui";
import { GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { useToolDock } from "../lib/tool-dock";
import { Popover } from "./Popover";

const pluginId = "lumo.git-workspace";
type BranchInfo = { branch: string | null; branches: string[] };

export function ProjectGitBranch({ projectId, sessionId, busy }: {
  projectId: string;
  sessionId?: string;
  busy: boolean;
}) {
  const plugin = useHub(state => state.plugins.find(item =>
    item.enabled && item.id === pluginId && item.manifest.contributes?.tool));
  const [info, setInfo] = useState<BranchInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    function refresh() {
      void call<BranchInfo | null>("project_git_branch", { projectId, sessionId, list: false })
        .then(result => { if (active) setInfo(result); })
        .catch(() => {});
    }
    refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [projectId, sessionId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setBranches(undefined);
    setError("");
    void call<BranchInfo | null>("project_git_branch", { projectId, sessionId, list: true })
      .then(result => { if (active) setBranches(result?.branches ?? []); })
      .catch(err => { if (active) setError(errorText(err)); });
    return () => { active = false; };
  }, [open, projectId, sessionId]);

  async function switchBranch(branch: string) {
    setPending(true);
    setError("");
    try {
      const result = await call<BranchInfo | null>("project_git_branch", { projectId, sessionId, list: false, switchTo: branch });
      if (!result) throw Error("项目已切换，请重新打开分支列表");
      setInfo(result);
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  function openPlugin() {
    const hub = useHub.getState();
    const dock = useToolDock.getState();
    const id = sessionId || "";
    const existing = dock.tabs.find(tab => tab.sessionId === id && tab.kind === "plugin" && tab.pluginId === pluginId);
    if (existing) dock.select(existing.id);
    else dock.open("plugin", { sessionId: id, pluginId, title: plugin?.manifest.contributes?.tool?.label ?? "代码托管" });
    hub.update({ page: "workbench", tool: "files", pluginId, pluginSurface: "tool" });
  }

  if (!info) return null;
  const name = info.branch || "分离的 HEAD";
  const trigger = <Button type="button" className="project-button project-git-branch"
    aria-label={plugin ? `当前分支 ${name}，打开代码托管` : `当前分支 ${name}，切换分支`}
    title={name} disabled={!plugin && busy} onClick={plugin ? openPlugin : undefined}>
    <GitBranch size={14} aria-hidden="true" /><span>{name}</span>
  </Button>;

  if (plugin) return trigger;
  return <Popover label="Git 分支" open={open} onOpenChange={setOpen} trigger={trigger} className="project-git-branches">
    {error && <p role="alert">{error}</p>}
    {!branches && !error && <p role="status">正在读取分支…</p>}
    {branches?.length === 0 && <p>还没有本地分支</p>}
    {branches?.map(branch => <Button key={branch} type="button" disabled={busy || pending || branch === info.branch}
      aria-current={branch === info.branch ? "true" : undefined} onClick={() => void switchBranch(branch)}>
      <span>{branch}</span>{branch === info.branch && <small>当前</small>}
    </Button>)}
  </Popover>;
}
