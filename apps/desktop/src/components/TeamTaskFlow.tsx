import type { CSSProperties, KeyboardEvent, ReactNode, Ref } from "react";
import { Button } from "@lumo/ui";
import { Check, ChevronDown } from "lucide-react";
import { type CollaborationStage, type CollaborationTask } from "@lumo/protocol/team-collaboration";
import { t } from "../lib/i18n";
import { collaborationStageName } from "../lib/team-collaboration";

export function TeamTaskStatus({
  stage,
  assignee,
  label = collaborationStageName(stage, assignee),
  className = "",
}: {
  stage: CollaborationStage;
  assignee?: string;
  label?: string;
  className?: string;
}) {
  return (
    <span className={`team-task-status ${className}`} data-stage={stage}>
      {stage === "done" && <Check size={12} aria-hidden="true" />}
      {label}
    </span>
  );
}

type FlowNode = { task: CollaborationTask; children: FlowNode[] };

export function teamTaskForest(
  tasks: CollaborationTask[],
  {
    root,
    matches,
    collapsed,
  }: {
    root?: CollaborationTask;
    matches?: ReadonlySet<string>;
    collapsed?: ReadonlySet<string>;
  } = {},
) {
  const teamsById = new Map(tasks.map((task) => [task.id, task.teamId]));
  const children = new Map<string, CollaborationTask[]>();
  const roots: CollaborationTask[] = [];
  for (const task of tasks) {
    if (task.parentId && teamsById.get(task.parentId) === task.teamId) {
      const siblings = children.get(task.parentId) ?? [];
      siblings.push(task);
      children.set(task.parentId, siblings);
    } else {
      roots.push(task);
    }
  }

  const tasksById = new Map<string, CollaborationTask>();
  const visible = new Set<string>();
  let depth = 0;
  function visit(task: CollaborationTask, level: number, shown = true): FlowNode[] {
    if (tasksById.has(task.id)) return [];
    tasksById.set(task.id, task);
    const showChildren = shown && !collapsed?.has(task.id);
    const descendants = (children.get(task.id) ?? []).flatMap((child) =>
      visit(child, level + 1, showChildren),
    );
    if (matches && !matches.has(task.id) && !descendants.length) return [];
    if (shown) {
      visible.add(task.id);
      depth = Math.max(depth, level);
    }
    return [{ task, children: descendants }];
  }

  // Tasks left over after visiting the roots belong to a malformed parent cycle.
  const nodes = (root ? [root] : [...roots, ...tasks]).flatMap((task) => visit(task, 0));
  return { nodes, depth, visible, tasksById };
}

function navigateRows(event: KeyboardEvent<HTMLUListElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  if (!(event.target instanceof HTMLButtonElement)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".team-flow-node")];
  const index = rows.indexOf(event.target);
  if (index < 0) return;
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? rows.length - 1
        : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
  event.preventDefault();
  rows[next]?.focus();
}

export function TeamTaskTree({
  nodes,
  depth,
  selectedId,
  selectedButton,
  matches,
  memberName,
  onSelect,
  collapsed,
  onToggle,
  renderActions,
  compact,
  label = t("父子任务关系", "Parent and child tasks"),
}: {
  nodes: FlowNode[];
  depth: number;
  selectedId?: string;
  selectedButton?: Ref<HTMLButtonElement>;
  matches?: ReadonlySet<string>;
  memberName: (id: string) => string;
  onSelect: (id: string, trigger: HTMLButtonElement) => void;
  collapsed?: ReadonlySet<string>;
  onToggle?: (id: string) => void;
  renderActions?: (task: CollaborationTask) => ReactNode;
  compact?: boolean;
  label?: string;
}) {
  function row({ task: entry, children }: FlowNode) {
    const selected = entry.id === selectedId;
    const expanded = !collapsed?.has(entry.id);
    return (
      <li key={entry.id} className="team-flow-branch">
        <div className="team-flow-row" data-branch={children.length > 0 || undefined}>
          <Button
            ref={selected ? selectedButton : undefined}
            type="button"
            className="team-flow-node"
            aria-current={selected ? "true" : undefined}
            data-context={matches && !matches.has(entry.id) ? "" : undefined}
            onClick={(event) => onSelect(entry.id, event.currentTarget)}
          >
            <span className="team-flow-node-dot" aria-hidden="true" />
            <span className="team-flow-node-copy">
              <strong title={entry.title}>{entry.title}</strong>
              {!compact && <small>{memberName(entry.assignee)}</small>}
            </span>
            {!compact && <TeamTaskStatus stage={entry.stage} assignee={entry.assignee} />}
          </Button>
          {!!children.length && onToggle && (
            <Button
              className="plain team-flow-toggle"
              aria-expanded={expanded}
              aria-label={t("“{0}”的子任务", "Subtasks of {0}", entry.title)}
              title={
                expanded ? t("收起子任务", "Collapse subtasks") : t("展开子任务", "Expand subtasks")
              }
              onClick={() => onToggle(entry.id)}
            >
              <ChevronDown size={15} aria-hidden="true" />
            </Button>
          )}
          {renderActions && <div className="team-flow-row-actions">{renderActions(entry)}</div>}
        </div>
        {expanded && !!children.length && <ul>{children.map(row)}</ul>}
      </li>
    );
  }

  return (
    <div
      className={compact ? "team-flow-graph team-flow-graph-compact" : "team-flow-graph"}
      data-disclosure={onToggle ? "" : undefined}
      data-task-actions={renderActions ? "" : undefined}
    >
      <ul
        className="team-flow-tree"
        aria-label={label}
        style={{ "--team-flow-depth": depth } as CSSProperties}
        onKeyDown={navigateRows}
      >
        {nodes.map(row)}
      </ul>
    </div>
  );
}
