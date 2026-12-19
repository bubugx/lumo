import { Button as UiButton } from "@lumo/ui";
import { useState } from "react";
import { Code2, FolderOpen, FileText, Loader2, Terminal, ChevronDown } from "lucide-react";
import { Popover } from "./Popover";
import { useProjectApps, openProject } from "../lib/project-apps";
import type { Workspace } from "../lib/types";
import { openProjectEditor } from "../lib/project-editor";
import { projectRoots, projectDirectoryLabel } from "../lib/projects";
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
  const roots = projectRoots(project);
  return (
    <Popover
      label="项目打开方式"
      tooltip={`${project.name} · ${projectDirectoryLabel(project)}`}
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) void apps.refresh();
      }}
      trigger={
        <UiButton className="project-button project-actions" aria-label={`项目：${project.name}`}>
          {project.filePath ? <FileText size={15} /> : <FolderOpen size={15} />}
          <span>{project.name}</span>
          <ChevronDown size={12} />
        </UiButton>
      }
    >
      <UiButton
        className="project-menu-option"
        disabled={disabled}
        onClick={() => {
          setOpen(false);
          setTimeout(() => {
            void openProjectEditor(project.id);
          }, 0);
        }}
      >
        <FolderOpen size={16} />
        <span>编辑名称与关联目录…</span>
      </UiButton>
      {roots.length > 1 &&
        roots.map((root) => (
          <UiButton
            className="project-menu-option"
            key={root.id}
            onClick={() => {
              setOpen(false);
              void openProject(root.path, "folder");
            }}
          >
            <FolderOpen size={16} />
            <span>{root.name}</span>
          </UiButton>
        ))}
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
          {app.kind === "terminal" ? <Terminal size={16} /> : <Code2 size={16} />}
          <span>在 {app.name} 中打开</span>
        </UiButton>
      ))}
      {!apps.loading && !apps.apps.length && (
        <p className="popover-empty">{apps.error || "未检测到可用应用，请在桌面端使用。"}</p>
      )}
      <UiButton
        className="project-menu-option"
        onClick={() => {
          setOpen(false);
          void openProject(project.path, "folder");
        }}
      >
        <FolderOpen size={16} />
        <span>在文件夹中打开</span>
      </UiButton>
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

export function DirectoryOpenMenu({ path, disabled }: { path: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const apps = useProjectApps();
  return (
    <Popover
      label="工作目录打开方式"
      tooltip={path}
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) void apps.refresh();
      }}
      trigger={
        <UiButton className="secondary" disabled={disabled} aria-label="打开工作目录">
          <FolderOpen size={15} />
          <span>打开工作目录</span>
          <ChevronDown size={12} />
        </UiButton>
      }
    >
      {apps.loading && <p className="project-menu-hint">检测本机应用…</p>}
      {apps.apps.map((app) => (
        <UiButton
          className="project-menu-option"
          key={app.id}
          onClick={() => {
            setOpen(false);
            void openProject(path, app.id);
          }}
        >
          {app.kind === "terminal" ? <Terminal size={16} /> : <Code2 size={16} />}
          <span>在 {app.name} 中打开</span>
        </UiButton>
      ))}
      {apps.error && <p className="popover-empty">{apps.error}</p>}
      <UiButton
        className="project-menu-option"
        onClick={() => {
          setOpen(false);
          void openProject(path, "folder");
        }}
      >
        <FolderOpen size={16} />
        <span>在文件夹中打开</span>
      </UiButton>
    </Popover>
  );
}
