import { t as translate } from "../lib/i18n";
import { MessageFeedback, Button } from "@lumo/ui";
import { GitBranch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { useToolDock } from "../lib/tool-dock";
import { Popover } from "./Popover";
import { Tooltip } from "./Tooltip";
import {
  cachedProjectBranch,
  cachedProjectBranches,
  invalidateProjectBranch,
  readProjectBranch,
  rememberProjectBranch,
  type BranchInfo,
} from "../lib/project-git-branch";

const pluginId = "lumo.git-workspace";

export function ProjectGitBranch({
  projectId,
  projectPath,
  sessionId,
  busy,
}: {
  projectId: string;
  projectPath: string;
  sessionId?: string;
  busy: boolean;
}) {
  const plugin = useHub((state) =>
    state.plugins.find(
      (item) => item.enabled && item.id === pluginId && item.manifest.contributes?.tool,
    ),
  );
  const scope = { projectId, projectPath, sessionId };
  const [info, setInfo] = useState(() => cachedProjectBranch(scope));
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState(() => cachedProjectBranches(scope));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const branchWrite = useRef({ pending: false, revision: 0 });
  const previousBusy = useRef(busy);

  useEffect(() => {
    if (!desktop) return;
    if (previousBusy.current && !busy) invalidateProjectBranch(scope);
    previousBusy.current = busy;
    let active = true;
    async function refresh() {
      if (document.hidden || branchWrite.current.pending) return;
      const revision = branchWrite.current.revision;
      try {
        const result = await readProjectBranch(scope);
        if (active && branchWrite.current.revision === revision)
          setInfo((previous) => (previous?.branch === result?.branch ? previous : result));
      } catch {
        // Keep the last branch until the next refresh.
      }
    }
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail?.sessionId !== (sessionId || "")) return;
      branchWrite.current.revision++;
      invalidateProjectBranch(scope);
      void refresh();
    };
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    window.addEventListener("lumo:project-git-change", changed);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("lumo:project-git-change", changed);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [projectId, projectPath, sessionId, busy]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setBranches(cachedProjectBranches(scope));
    setError("");
    void readProjectBranch(scope, true)
      .then((result) => {
        if (active) setBranches(result?.branches ?? []);
      })
      .catch((err) => {
        if (active) setError(errorText(err));
      });
    return () => {
      active = false;
    };
  }, [open, projectId, projectPath, sessionId]);

  async function switchBranch(branch: string) {
    branchWrite.current.pending = true;
    branchWrite.current.revision++;
    invalidateProjectBranch(scope);
    setPending(true);
    setError("");
    try {
      const result = await call<BranchInfo | null>("project_git_branch", {
        projectId,
        sessionId,
        list: false,
        switchTo: branch,
      });
      if (!result)
        throw Error(
          translate(
            "项目已切换，请重新打开分支列表",
            "Items have been switched. Please reopen the branch list",
          ),
        );
      rememberProjectBranch(scope, result);
      setInfo(result);
      setOpen(false);
      window.dispatchEvent(
        new CustomEvent("lumo:files-changed", { detail: { cwd: projectPath, sessionId } }),
      );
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
        title: plugin?.manifest.contributes?.tool?.label ?? translate("代码托管", "Code Host"),
      });
    hub.update({ page: "workbench", tool: "files", pluginId, pluginSurface: "tool" });
  }

  if (!info) return null;
  const name = info.branch || translate("分离的 HEAD", "ComputerConversation Separated HEAD");
  const label = plugin
    ? translate("当前分支 {0}，打开代码托管", "Current branch {0}, open code hosting", name)
    : translate("当前分支 {0}，切换分支", "Current branch {0}, toggle branch", name);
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
      label={translate("Git 分支", "ProjectGitBranch Git branch")}
      tooltip={label}
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      className="project-git-branches"
    >
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {!branches && !error && (
        <p role="status">{translate("正在读取分支…", "ProjectGitBranch reading branch…")}</p>
      )}
      {branches?.length === 0 && <p>{translate("还没有本地分支", "ProjectGitBranch no local branch")}</p>}
      {branches?.map((branch) => (
        <Button
          key={branch}
          type="button"
          disabled={busy || pending || branch === info.branch}
          aria-current={branch === info.branch ? "true" : undefined}
          onClick={() => void switchBranch(branch)}
        >
          <span>{branch}</span>
          {branch === info.branch && <small>{translate("当前", "This device")}</small>}
        </Button>
      ))}
    </Popover>
  );
}
