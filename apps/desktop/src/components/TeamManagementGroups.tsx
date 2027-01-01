import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Button, MessageFeedback, message } from "@lumo/ui";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import { ArrowRightLeft, ChevronDown, GripVertical, Plus } from "lucide-react";
import { t } from "../lib/i18n";
import {
  canChangeTeamTaskGroup,
  teamTaskGroup,
  teamTaskGroupFields,
  teamTaskGroupLabel,
  teamTaskGroups,
} from "../lib/team-collaboration";
import { Menu } from "./Select";
import { useTeamAction } from "./TeamCollaborationForm";
import { TeamTaskStatus } from "./TeamTaskFlow";

type GroupDrag = {
  task: CollaborationTask;
  element: HTMLButtonElement;
  pointerId: number;
  x: number;
  y: number;
  started: boolean;
};

export function TeamManagementGroups({
  team,
  tasks,
  memberId,
  canManage,
  busy: workspaceBusy,
  onAdd,
  onOpenTask,
}: {
  team: CollaborationTeam;
  tasks: CollaborationTask[];
  memberId: string;
  canManage: boolean;
  busy: boolean;
  onAdd: () => void;
  onOpenTask: (id: string) => void;
}) {
  const { busy, error, submit } = useTeamAction();
  const disabled = workspaceBusy || busy;
  const [opened, setOpened] = useState<string | undefined>(() =>
    tasks.some((task) => !teamTaskGroup(task)) ? "" : undefined,
  );
  const [dragged, setDragged] = useState<string>();
  const [dropGroup, setDropGroup] = useState<string>();
  const list = useRef<HTMLUListElement>(null);
  const drag = useRef<GroupDrag>(undefined);
  const suppressClick = useRef(false);
  const dismissMoveNotice = useRef<() => void>(undefined);
  const headings = useRef(new Map<string, HTMLElement>());
  const groups = ["", ...teamTaskGroups(team, tasks).filter(Boolean)];
  const memberNames = new Map(team.members.map(({ id, name }) => [id, name]));
  const tasksByGroup = new Map<string, CollaborationTask[]>();
  for (const task of tasks) {
    const group = teamTaskGroup(task);
    const related = tasksByGroup.get(group);
    if (related) related.push(task);
    else tasksByGroup.set(group, [task]);
  }

  function move(task: CollaborationTask, group: string, focusHeading = false) {
    if (disabled || teamTaskGroup(task) === group || !canChangeTeamTaskGroup(task, memberId))
      return;
    void submit(
      {
        action: "classify-task",
        taskId: task.id,
        revision: task.revision,
        ...teamTaskGroupFields(team, group, task.type),
      },
      () => {
        setOpened(group);
        dismissMoveNotice.current?.();
        dismissMoveNotice.current = message(
          t("已移至「{0}」", "Moved to {0}", teamTaskGroupLabel(group)),
          "success",
        );
        if (focusHeading) requestAnimationFrame(() => headings.current.get(group)?.focus());
      },
    );
  }

  function destination(event: PointerEvent, task: CollaborationTask) {
    if (disabled) return;
    const target = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-team-task-group]");
    if (!target || !list.current?.contains(target)) return;
    const group = target.dataset.teamTaskGroup;
    if (group !== teamTaskGroup(task)) return group;
  }

  const endDrag = useCallback(() => {
    const active = drag.current;
    if (!active) return;
    drag.current = undefined;
    if (active.element.hasPointerCapture(active.pointerId))
      active.element.releasePointerCapture(active.pointerId);
    setDragged(undefined);
    setDropGroup(undefined);
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") endDrag();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", endDrag);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", endDrag);
    };
  }, [endDrag]);

  useEffect(() => {
    if (drag.current && (disabled || !drag.current.element.isConnected)) endDrag();
  }, [tasks, disabled, endDrag]);

  function cancelPointer(event: PointerEvent) {
    if (drag.current?.pointerId === event.pointerId) endDrag();
  }

  return (
    <section className="team-management-categories" aria-label={t("任务分组", "Task groups")}>
      <header className="team-management-section-heading">
        <p className="team-management-sync-status">
          {t(
            "按工作主题归集相关任务，例如版本发布、客户反馈。",
            "Organize related tasks by initiative, such as releases or customer feedback.",
          )}
        </p>
        {canManage && (
          <Button className="secondary" onClick={onAdd} disabled={disabled}>
            <Plus size={15} aria-hidden="true" />
            {t("添加分组", "Add group")}
          </Button>
        )}
      </header>
      <MessageFeedback>{error}</MessageFeedback>
      <ul
        ref={list}
        className="team-management-category-list"
        aria-busy={busy}
        data-dragging={!!dragged || undefined}
        onPointerMove={(event) => {
          const active = drag.current;
          if (!active || active.pointerId !== event.pointerId) return;
          if (!active.started) {
            if (Math.hypot(event.clientX - active.x, event.clientY - active.y) < 6) return;
            active.started = true;
            suppressClick.current = true;
            setDragged(active.task.id);
          }
          event.preventDefault();
          setDropGroup(destination(event, active.task));
        }}
        onPointerUp={(event) => {
          const active = drag.current;
          if (!active || active.pointerId !== event.pointerId) return;
          const group = active.started ? destination(event, active.task) : undefined;
          endDrag();
          if (group !== undefined) move(active.task, group);
        }}
        onPointerCancel={cancelPointer}
        onLostPointerCapture={cancelPointer}
      >
        {groups.map((value) => {
          const related = tasksByGroup.get(value) ?? [];
          return (
            <li key={value}>
              <details
                open={opened === value}
                data-team-task-group={value}
                data-drop-target={dropGroup === value || undefined}
              >
                <summary
                  ref={(element) => {
                    if (element) headings.current.set(value, element);
                    else headings.current.delete(value);
                  }}
                  onClick={(event) => {
                    event.preventDefault();
                    setOpened((group) => (group === value ? undefined : value));
                  }}
                >
                  <strong>{teamTaskGroupLabel(value)}</strong>
                  <small>
                    {t(
                      "{0} 项任务",
                      related.length === 1 ? "{0} task" : "{0} tasks",
                      related.length,
                    )}
                  </small>
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
                <div className="team-management-category-preview">
                  {related.length ? (
                    <ul className="team-management-category-tasks">
                      {related.map((task) => {
                        const canMove = groups.length > 1 && canChangeTeamTaskGroup(task, memberId);
                        return (
                          <li key={task.id} data-dragging={dragged === task.id || undefined}>
                            <Button
                              className="plain team-management-category-task"
                              data-movable={(canMove && !disabled) || undefined}
                              onPointerDown={(event) => {
                                if (!event.isPrimary || event.button !== 0 || drag.current) return;
                                suppressClick.current = false;
                                if (!canMove || disabled) return;
                                const element = event.currentTarget;
                                drag.current = {
                                  task,
                                  element,
                                  pointerId: event.pointerId,
                                  x: event.clientX,
                                  y: event.clientY,
                                  started: false,
                                };
                                element.setPointerCapture(event.pointerId);
                              }}
                              onClick={(event) => {
                                if (suppressClick.current && event.detail > 0) {
                                  suppressClick.current = false;
                                  return;
                                }
                                onOpenTask(task.id);
                              }}
                            >
                              {canMove && <GripVertical size={14} aria-hidden="true" />}
                              <span>{task.title}</span>
                              <small>
                                {memberNames.get(task.assignee) ??
                                  (task.assignee
                                    ? t("原团队成员", "Former member")
                                    : t("未分派", "Unassigned"))}
                              </small>
                              <TeamTaskStatus stage={task.stage} assignee={task.assignee} />
                            </Button>
                            {canMove && (
                              <Menu
                                trigger={
                                  <Button
                                    className="icon-button"
                                    aria-label={t(
                                      "调整「{0}」的分组",
                                      "Change group for {0}",
                                      task.title,
                                    )}
                                    disabled={disabled}
                                  >
                                    <ArrowRightLeft size={14} aria-hidden="true" />
                                  </Button>
                                }
                                items={groups
                                  .filter((group) => group !== value)
                                  .map((group) => ({
                                    label: teamTaskGroupLabel(group),
                                    onSelect: () => move(task, group, true),
                                  }))}
                              />
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="team-management-sync-status">
                      {t("此分组暂无任务。", "This group has no tasks yet.")}
                    </p>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
