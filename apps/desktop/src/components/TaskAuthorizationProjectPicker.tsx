import { t as translate } from "../lib/i18n";
import { Button, Input } from "@lumo/ui";
import { Check, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ControlProject } from "../lib/control-mcp";

export function TaskAuthorizationProjectPicker({
  projects,
  selectedIds,
  onToggle,
  disabled,
}: {
  projects: ControlProject[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  disabled: boolean;
}) {
  const id = useId();
  const listId = `${id}-projects`;
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState("");
  const expanded = open && !disabled && projects.length > 0;
  const term = query.trim().toLocaleLowerCase();
  const matches = projects.filter(
    ({ name, id }) =>
      name.toLocaleLowerCase().includes(term) || id.toLocaleLowerCase().includes(term),
  );
  const activeIndex = matches.findIndex((project) => project.id === activeId);
  const activeOption = expanded && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined;
  const dismiss = () => {
    setOpen(false);
    setQuery("");
    setActiveId("");
  };
  const selected = projects.filter((project) => selectedIds.includes(project.id));

  useEffect(() => {
    if (activeOption) document.getElementById(activeOption)?.scrollIntoView({ block: "nearest" });
  }, [activeOption]);

  if (!projects.length) {
    return (
      <div className="task-authorization-project-picker">
        <span className="task-authorization-project-label">
          {translate("允许提交到哪些项目", "Task Authorization Project Picker · Which Projects Can Be Submitted To")}
        </span>
        <p className="form-hint">
          {translate("请先添加可用项目。", "Add available projects first.")}
        </p>
      </div>
    );
  }

  return (
    <div className="task-authorization-project-picker">
      <label className="task-authorization-project-label" htmlFor={id}>
        {translate("允许提交到哪些项目", "Task Authorization Project Picker · Which Projects Can Be Submitted To")}
      </label>
      <div
        className="task-authorization-project-control"
        data-modal-escape={expanded || undefined}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) dismiss();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || !expanded) return;
          event.preventDefault();
          dismiss();
          input.current?.focus();
        }}
      >
        <div className="lumo-composite-field task-authorization-project-field">
          <Search size={14} aria-hidden="true" />
          {selected.map((project) => {
            const duplicate = projects.some(
              (other) => other.id !== project.id && other.name === project.name,
            );
            const name = duplicate ? `${project.name} · ${project.id}` : project.name;
            return (
              <span className="task-authorization-project-tag" key={project.id}>
                <span title={`${project.name} · ${project.id}`}>{name}</span>
                <Button
                  type="button"
                  className="icon-button"
                  aria-label={translate("移除项目：{0}", "Remove project: {0}", name)}
                  disabled={disabled}
                  onClick={() => {
                    input.current?.focus();
                    onToggle(project.id);
                  }}
                >
                  <X size={12} aria-hidden="true" />
                </Button>
              </span>
            );
          })}
          <Input
            ref={input}
            id={id}
            className="lumo-composite-input"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            aria-activedescendant={activeOption}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            value={query}
            placeholder={translate("搜索项目名称或 ID", "Search by project name or ID")}
            onClick={() => setOpen(true)}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveId("");
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setOpen(true);
                const step = event.key === "ArrowDown" ? 1 : -1;
                const index = activeIndex < 0 && step < 0 ? matches.length - 1 : activeIndex + step;
                setActiveId(matches[Math.max(0, Math.min(index, matches.length - 1))]?.id || "");
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (!expanded) setOpen(true);
                else if (activeOption) onToggle(activeId);
              }
            }}
          />
        </div>
        {expanded && (
          <div className="task-authorization-project-menu" tabIndex={-1}>
            <div
              id={listId}
              role="listbox"
              aria-label={translate("可授权的项目", "Authorized Projects")}
              aria-multiselectable="true"
            >
              {matches.map((project, index) => {
                const checked = selectedIds.includes(project.id);
                return (
                  <div
                    id={`${listId}-${index}`}
                    key={project.id}
                    role="option"
                    aria-selected={checked}
                    data-active={activeIndex === index || undefined}
                    className="task-authorization-project-option"
                    title={`${project.name} · ${project.id}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      onToggle(project.id);
                      input.current?.focus();
                    }}
                  >
                    <span>{project.name}</span>
                    <small>{project.id}</small>
                    {checked && <Check size={15} aria-hidden="true" />}
                  </div>
                );
              })}
            </div>
            {!matches.length && (
              <p role="status">{translate("没有匹配的项目", "No matching items")}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
