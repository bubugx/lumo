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
  const name = (id: string) => workspaces.find((item) => item.id === id)?.name || "项目不可用";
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
          label="选择执行项目"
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
              aria-label="执行项目"
              disabled={disabled || choosing}
              loading={choosing}
            >
              <span>{value.length ? value.map(name).join("、") : "独立任务"}</span>
              <span className="lumo-select-icon" aria-hidden="true">
                <ChevronDown size={14} />
              </span>
            </Button>
          }
        >
          <SearchInput
            aria-label="搜索执行项目"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索项目名称或路径…"
          />
          {onBrowse && (
            <Button
              type="button"
              className="text-button inbox-project-browse"
              aria-label="从系统文件夹选择执行项目"
              disabled={disabled || choosing}
              onClick={() => {
                setOpen(false);
                setQuery("");
                void onBrowse();
              }}
            >
              <FolderOpen size={16} aria-hidden="true" />
              创建项目…
            </Button>
          )}
          <p className="inbox-project-list-label">已添加的工作项目</p>
          <div className="inbox-project-options" role="group" aria-label="已添加的工作项目">
            {projects.map((item) => (
              <label key={item.id} className="inbox-project-option">
                <Checkbox
                  aria-label={`选择工作项目：${item.name}`}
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
                    {remote ? "远程项目" : projectDirectoryLabel(item)}
                  </small>
                </span>
              </label>
            ))}
            {!projects.length && <p className="inbox-muted">没有匹配的项目</p>}
          </div>
          <div className="inbox-project-picker-footer">
            <Button
              type="button"
              className="text-button"
              disabled={!value.length}
              onClick={() => onChange([])}
            >
              清除选择
            </Button>
            <Button type="button" className="secondary" onClick={() => setOpen(false)}>
              完成
            </Button>
          </div>
        </Popover>
      </div>
      {value.length > 1 && (
        <div className="inbox-selected-projects" aria-label="已选执行项目">
          {value.map((id) => (
            <span key={id}>
              <span>{name(id)}</span>
              <Button
                type="button"
                className="icon-button"
                aria-label={`移除执行项目：${name(id)}`}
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
