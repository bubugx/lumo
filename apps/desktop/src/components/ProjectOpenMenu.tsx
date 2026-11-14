import { Button as UiButton } from "@lumo/ui";
import { useState } from "react";
import {
  Code2,
  FolderOpen,
  FileText,
  Loader2,
  Terminal,
  ChevronDown,
} from "lucide-react";
import { Popover } from "./Popover";
import { useProjectApps, openProject } from "../lib/project-apps";
import type { Workspace } from "../lib/types";
export function ProjectOpenMenu({
  project,
  onChange,
  disabled,
}: {
  project: Workspace;
  onChange: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const apps = useProjectApps();
  return (
      <Popover
        label="项目打开方式"
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (value) void apps.refresh();
        }}
        trigger={
          <UiButton
            className="project-button project-actions"
            aria-label={`项目：${project.name}`}
            title={project.filePath || project.path}
          >
            {project.filePath ? <FileText size={15} /> : <FolderOpen size={15} />}
            <span>{project.filePath?.split(/[\\/]/).pop() || project.name}</span>
            <ChevronDown size={12} />
          </UiButton>
        }
      >
        {apps.loading && (
          <div className="project-menu-hint">
            <Loader2 size={14} className="spin" />
            检测本机应用…
          </div>
        )}
        {apps.apps.map((app) => (
          <UiButton
            className="project-menu-option"
            key={app.id}
            onClick={() => {
              setOpen(false);
              void openProject(project.path, app.id);
            }}
          >
            {app.kind === "terminal" ? (
              <Terminal size={16} />
            ) : (
              <Code2 size={16} />
            )}
            <span>在 {app.name} 中打开</span>
          </UiButton>
        ))}
        {!apps.loading && !apps.apps.length && (
          <p className="popover-empty">
            {apps.error || "未检测到可用应用，请在桌面端使用。"}
          </p>
        )}
        <div className="menu-separator" />
        <UiButton
          className="project-menu-option"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            setTimeout(onChange, 0);
          }}
        >
          <FolderOpen size={16} />
          <span>更换项目…</span>
        </UiButton>
      </Popover>
  );
}
