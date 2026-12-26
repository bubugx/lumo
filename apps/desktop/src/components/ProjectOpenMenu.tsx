import { t as translate } from "../lib/i18n";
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
      label={translate("项目打开方式", "ProjectOpenMenu project open options")}
      tooltip={`${project.name} · ${projectDirectoryLabel(project)}`}
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) void apps.refresh();
      }}
      trigger={
        <UiButton
          className="project-button project-actions"
          aria-label={translate("项目：{0}", "ProjectOpenMenu project: {0}", project.name)}
        >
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
        <span>{translate("编辑名称与关联目录…", "ProjectOpenMenu editing name and associated directory…")}</span>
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
          {translate("检测本机应用…", "Detect local apps…")}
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
          <span>
            {translate("在 ", "In ")}
            {app.name}
            {translate(" 中打开", " Open")}
          </span>
        </UiButton>
      ))}
      {!apps.loading && !apps.apps.length && (
        <p className="popover-empty">
          {apps.error ||
            translate(
              "未检测到可用应用，请在桌面端使用。",
              "No applicable application detected, please use it on the desktop.",
            )}
        </p>
      )}
      <UiButton
        className="project-menu-option"
        onClick={() => {
          setOpen(false);
          void openProject(project.path, "folder");
        }}
      >
        <FolderOpen size={16} />
        <span>{translate("在文件夹中打开", "Open in folder")}</span>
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
        <span>{translate("更换项目…", "Replace Items...")}</span>
      </UiButton>
    </Popover>
  );
}

export function DirectoryOpenMenu({ path, disabled }: { path: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const apps = useProjectApps();
  return (
    <Popover
      label={translate("工作目录打开方式", "Open working directory with")}
      tooltip={path}
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) void apps.refresh();
      }}
      trigger={
        <UiButton
          className="secondary"
          disabled={disabled}
          aria-label={translate("打开工作目录", "Open working directory")}
        >
          <FolderOpen size={15} />
          <span>{translate("打开工作目录", "Open working directory")}</span>
          <ChevronDown size={12} />
        </UiButton>
      }
    >
      {apps.loading && (
        <p className="project-menu-hint">
          {translate("检测本机应用…", "Detect local apps…")}
        </p>
      )}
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
          <span>
            {translate("在 ", "In ")}
            {app.name}
            {translate(" 中打开", " Open")}
          </span>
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
        <span>{translate("在文件夹中打开", "Open in folder")}</span>
      </UiButton>
    </Popover>
  );
}
