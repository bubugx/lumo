import { t as translate } from "../lib/i18n";
import { projectDirectoryLabel, projectRoots } from "../lib/projects";
import { useState } from "react";
import { Button, Checkbox, SearchInput } from "@lumo/ui";
import { ChevronDown, FolderClosed, FolderOpen, X } from "lucide-react";
import { Popover } from "./Popover";

export function TaskProjectPicker({
  value,
  workspaces,
  disabled,
  choosing,
  onChange,
  onBrowse,
  remote,
}: {
  value: string[];
  workspaces: import("../lib/types").Workspace[];
  disabled: boolean;
  choosing: boolean;
  onChange: (ids: string[]) => void;
  onBrowse?: () => Promise<void>;
  remote?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const name = (id: string) =>
    workspaces.find((item) => item.id === id)?.name || translate("项目不可用", "Not available");
  const projects = workspaces
    .filter((item) => !item.hidden || value.includes(item.id))
    .filter((item) =>
      `${item.name} ${projectRoots(item)
        .map((root) => root.path)
        .join(" ")}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
    );
  return (
    <>
      <div className="inbox-project-input">
        <Popover
          label={translate("选择执行项目", "Select execution project")}
          side="bottom"
          open={open && !disabled && !choosing}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setQuery("");
          }}
          className="inbox-project-picker"
          trigger={
            <Button
              type="button"
              className="lumo-select-trigger select-trigger"
              aria-label={translate("执行项目", "Schedule execution for projects")}
              disabled={disabled || choosing}
              loading={choosing}
            >
              <span>
                {value.length
                  ? value.map(name).join("、")
                  : translate("独立任务", "Independent task")}
              </span>
              <span className="lumo-select-icon" aria-hidden="true">
                <ChevronDown size={14} />
              </span>
            </Button>
          }
        >
          <SearchInput
            aria-label={translate("搜索执行项目", "Search execution projects")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={translate("搜索项目名称或路径…", "Search project name or path…")}
          />
          {onBrowse && (
            <Button
              type="button"
              className="text-button inbox-project-browse"
              aria-label={translate(
                "从系统文件夹选择执行项目",
                "Select Executing Item from System Folder",
              )}
              disabled={disabled || choosing}
              onClick={() => {
                setOpen(false);
                setQuery("");
                void onBrowse();
              }}
            >
              <FolderOpen size={16} aria-hidden="true" />
              {translate("创建项目…", "Create Item...")}
            </Button>
          )}
          <p className="inbox-project-list-label">
            {translate("已添加的工作项目", "Added projects")}
          </p>
          <div
            className="inbox-project-options"
            role="group"
            aria-label={translate("已添加的工作项目", "Added projects")}
          >
            {projects.map((item) => (
              <label key={item.id} className="inbox-project-option">
                <Checkbox
                  aria-label={translate("选择工作项目：{0}", "Select a project: {0}", item.name)}
                  checked={value.includes(item.id)}
                  onChange={(event) =>
                    onChange(
                      event.target.checked ? [item.id] : value.filter((id) => id !== item.id),
                    )
                  }
                />
                <FolderClosed size={16} aria-hidden="true" />
                <span>
                  {item.name}
                  <small
                    title={projectRoots(item)
                      .map((root) => root.path)
                      .join("\n")}
                  >
                    {remote
                      ? translate("远程项目", "Remote Projects")
                      : projectDirectoryLabel(item)}
                  </small>
                </span>
              </label>
            ))}
            {!projects.length && (
              <p className="inbox-muted">{translate("没有匹配的项目", "No matching items")}</p>
            )}
          </div>
          <div className="inbox-project-picker-footer">
            <Button
              type="button"
              className="text-button"
              disabled={!value.length}
              onClick={() => onChange([])}
            >
              {translate("清除选择", "Clear Selection")}
            </Button>
            <Button type="button" className="secondary" onClick={() => setOpen(false)}>
              {translate("完成", "Client Updates Completed")}
            </Button>
          </div>
        </Popover>
      </div>
      {value.length > 1 && (
        <div
          className="inbox-selected-projects"
          aria-label={translate("已选执行项目", "Selected execution projects")}
        >
          {value.map((id) => (
            <span key={id}>
              <span>{name(id)}</span>
              <Button
                type="button"
                className="icon-button"
                aria-label={translate("移除执行项目：{0}", "Remove execution project: {0}", name(id))}
                disabled={disabled || choosing}
                onClick={() => onChange(value.filter((other) => other !== id))}
              >
                <X size={12} />
              </Button>
            </span>
          ))}
        </div>
      )}
    </>
  );
}
