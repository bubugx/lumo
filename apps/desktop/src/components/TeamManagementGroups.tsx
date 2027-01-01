import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Button, MessageFeedback, message } from "@lumo/ui";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import { ArrowRightLeft, ChevronDown, GripVertical, LockKeyhole, Plus } from "lucide-react";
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
  source: HTMLSpanElement;
  pointerId: number;
  pointerType: string;
  x: number;
  y: number;
  started: boolean;
};

type GroupDragPreview = {
  task: CollaborationTask;
  x: number;
  y: number;
  group?: string;
};

function movedFromStart(event: MouseEvent, drag: GroupDrag) {
  return Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 6;
}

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
  const [preview, setPreview] = useState<GroupDragPreview>();
  const list = useRef<HTMLUListElement>(null);
  const drag = useRef<GroupDrag>(undefined);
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

  function destination(event: MouseEvent, task: CollaborationTask) {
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
    if (active.source.hasPointerCapture(active.pointerId))
      active.source.releasePointerCapture(active.pointerId);
    setPreview(undefined);
  }, []);

  const actions = useRef({ destination, move });
  actions.current = { destination, move };

  useEffect(() => {
    const update = (event: PointerEvent) => {
      const active = drag.current;
      if (!active || active.pointerId !== event.pointerId) return;
      if (!active.started) {
        if (!movedFromStart(event, active)) return;
        active.started = true;
      }
      event.preventDefault();
      setPreview({
        task: active.task,
        x: event.clientX,
        y: event.clientY,
        group: actions.current.destination(event, active.task),
      });
    };
    const finish = (event: MouseEvent) => {
      const active = drag.current;
      if (!active) return;
      const moved = active.started || movedFromStart(event, active);
      const group = moved ? actions.current.destination(event, active.task) : undefined;
      endDrag();
      if (group !== undefined) actions.current.move(active.task, group);
    };
    const pointerUp = (event: PointerEvent) => {
      if (drag.current?.pointerId === event.pointerId) finish(event);
    };
    const mouseUp = (event: MouseEvent) => {
      // Use the mouse release if pointerup did not reach the document.
      if (event.button === 0 && drag.current?.pointerType === "mouse") finish(event);
    };
    const cancel = (event: PointerEvent) => {
      if (drag.current?.pointerId === event.pointerId) endDrag();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") endDrag();
    };
    document.addEventListener("pointermove", update, { capture: true, passive: false });
    document.addEventListener("pointerup", pointerUp, true);
    document.addEventListener("mouseup", mouseUp, true);
    document.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", endDrag);
    return () => {
      document.removeEventListener("pointermove", update, true);
      document.removeEventListener("pointerup", pointerUp, true);
      document.removeEventListener("mouseup", mouseUp, true);
      document.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", endDrag);
    };
  }, [endDrag]);

  useEffect(() => {
    if (drag.current && (disabled || !drag.current.source.isConnected)) endDrag();
  }, [tasks, disabled, endDrag]);

  function startDrag(event: ReactPointerEvent<HTMLSpanElement>, task: CollaborationTask) {
    if (!event.isPrimary || event.button !== 0) return;
    endDrag();
    const source = event.currentTarget;
    source.setPointerCapture(event.pointerId);
    drag.current = {
      task,
      source,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      x: event.clientX,
      y: event.clientY,
      started: false,
    };
  }

  return (
    <section className="team-management-categories" aria-label={t("任务分组", "Task groups")}>
      <header className="team-management-section-heading">
        <p className="team-management-sync-status">
          {t(
            "按工作主题归集任务。任务的分派人或执行人可以调整分组。",
            "Organize tasks by initiative. Each task’s assigner or assignee can change its group.",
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
        data-dragging={!!preview || undefined}
        onLostPointerCapture={(event) => {
          const active = drag.current;
          if (active?.source === event.target && active.pointerId === event.pointerId) endDrag();
        }}
      >
        {groups.map((value) => {
          const related = tasksByGroup.get(value) ?? [];
          return (
            <li key={value}>
              <details
                open={opened === value}
                data-team-task-group={value}
                data-drop-target={preview?.group === value || undefined}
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
                        const canChangeGroup = canChangeTeamTaskGroup(task, memberId);
                        const canMove = canChangeGroup && groups.length > 1;
                        const canDrag = canMove && !disabled;
                        const dragHint = !canChangeGroup
                          ? t(
                              "任务分派人或执行人可调整分组",
                              "The assigner or assignee can change the group",
                            )
                          : canMove
                            ? t("拖动到其他分组", "Drag to another group")
                            : t("暂无其他可移入的分组", "No other groups to move this task to");
                        return (
                          <li
                            key={task.id}
                            data-dragging={preview?.task.id === task.id || undefined}
                          >
                            <span
                              className={
                                canMove
                                  ? "team-management-category-grip"
                                  : "team-management-category-lock"
                              }
                              data-movable={canDrag || undefined}
                              title={dragHint}
                              role={canMove ? undefined : "img"}
                              aria-label={canMove ? undefined : dragHint}
                              aria-hidden={canMove || undefined}
                              draggable={false}
                              onDragStart={(event) => event.preventDefault()}
                              onPointerDown={
                                canDrag ? (event) => startDrag(event, task) : undefined
                              }
                            >
                              {canMove ? <GripVertical size={15} /> : <LockKeyhole size={14} />}
                            </span>
                            <Button
                              className="plain team-management-category-task"
                              onClick={() => onOpenTask(task.id)}
                            >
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
      {preview &&
        createPortal(
          <div
            className="team-management-category-drag-preview"
            aria-hidden="true"
            style={{ transform: `translate3d(${preview.x}px, ${preview.y}px, 0)` }}
          >
            <GripVertical size={15} />
            <span>{preview.task.title}</span>
          </div>,
          document.body,
        )}
    </section>
  );
}
