import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Empty } from "@lumo/ui";
import {
  Check,
  Circle,
  CircleHelp,
  Clock3,
  Folder,
  Inbox,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import type { TaskInboxItem, TaskWorkflowColumn } from "@lumo/protocol/task-inbox";
import {
  taskInboxStage,
  taskInboxStatus,
  taskInboxCanMove,
  taskInboxWorkspaceIds,
} from "@lumo/protocol/task-inbox";
import { Menu } from "./Select";
import { computerReference } from "../lib/computer-identity";
import { useTaskBoardMotion } from "../lib/task-board-motion";
import { TaskExecutionRoles } from "./TaskExecutionRoles";

export type InboxBoardStage = "clarify" | "ready" | "running" | "review" | "done";
type BoardDropTarget =
  { stage: InboxBoardStage; before?: string } | { stage: "delete"; before?: never };
export const inboxStages: { id: InboxBoardStage; label: string }[] = [
  { id: "clarify", label: "待澄清" },
  { id: "ready", label: "待执行" },
  { id: "running", label: "执行中" },
  { id: "review", label: "待审核" },
  { id: "done", label: "已完成" },
];
const emptyColumn: Record<InboxBoardStage, string> = {
  clarify: "暂无待澄清任务",
  ready: "暂无待执行任务",
  running: "暂无执行中的任务",
  review: "暂无待审核交付",
  done: "暂无已完成任务",
};
export function inboxStage(item: TaskInboxItem): InboxBoardStage {
  return taskInboxStage(item);
}
export function inboxStageName(item: TaskInboxItem) {
  return taskInboxStatus(item);
}
export function canMoveInboxTask(item: TaskInboxItem, target: InboxBoardStage) {
  return taskInboxCanMove(item, target);
}

type BoardProps = {
  items: TaskInboxItem[];
  columns?: TaskWorkflowColumn[];
  workflowOwner?: string;
  onQueue?: (item: TaskInboxItem, columnId?: string) => void;
  isReadOnly?: (item: TaskInboxItem) => boolean;
  selectedId?: string;
  checked: string[];
  selecting: boolean;
  busy: boolean;
  visibleStages: InboxBoardStage[];
  compact: boolean;
  filtered: boolean;
  onResetFilters: () => void;
  agentName: (id: string) => string;
  projectName: (id: string) => string;
  canExecute: (item: TaskInboxItem) => boolean;
  onOpen: (item: TaskInboxItem) => void;
  onCreate: (stage: InboxBoardStage) => void;
  onCheck: (id: string) => void;
  onSelectColumn: (items: TaskInboxItem[]) => void;
  onHide: (stage: InboxBoardStage) => void;
  onDelete: (items: TaskInboxItem[]) => void;
  onMove: (item: TaskInboxItem, stage: InboxBoardStage, beforeId?: string) => void;
  onRework: (item: TaskInboxItem) => void;
};

function TaskCardContent({
  item,
  agentName,
  projectName,
}: Pick<BoardProps, "agentName" | "projectName"> & { item: TaskInboxItem }) {
  return (
    <>
      <span className="inbox-task-title">{item.title || "未命名任务"}</span>
      <span className="inbox-task-context">
        <Folder size={11} />
        {taskInboxWorkspaceIds(item).map(projectName).join("、") || projectName("")}
      </span>
      <span
        className={`inbox-task-meta${item.executionWaiting || inboxStage(item) === "clarify" ? " attention" : ""}`}
      >
        <span>{item.management?.role?.name || agentName(item.agentId)}</span>
        <span>·</span>
        <span
          className={`inbox-status-badge${item.executionWaiting ? " is-waiting" : ""}${["error", "interrupted"].includes(item.executionStatus || "") ? " is-error" : ""}`}
        >
          {inboxStageName(item)}
        </span>
      </span>
      {item.automation?.enabled && !item.management?.archivedAt && (
        <span className="inbox-task-automation-label">
          自动执行 · 第 {item.management?.attempt || 0} 轮
        </span>
      )}
    </>
  );
}

export function TaskInboxBoard(props: BoardProps) {
  const board = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<TaskInboxItem>();
  const [drop, setDrop] = useState<BoardDropTarget>();
  const recycle = useRef<HTMLDivElement>(null);
  useTaskBoardMotion(
    board,
    JSON.stringify([props.visibleStages, props.compact, props.filtered, props.selecting]),
    !!dragged,
  );
  const gesture = useRef<
    | {
        item: TaskInboxItem;
        pointerId: number;
        x: number;
        y: number;
        element: HTMLElement;
        bounds: DOMRect;
        started: boolean;
      }
    | undefined
  >(undefined);
  const preview = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const canMove = (item: TaskInboxItem, stage: InboxBoardStage) =>
    !props.isReadOnly?.(item) && canMoveInboxTask(item, stage);
  const draggingValid = (stage: InboxBoardStage) =>
    !props.busy && !!dragged && canMove(dragged, stage);
  const clear = () => {
    const active = gesture.current;
    gesture.current = undefined;
    if (active?.element.hasPointerCapture(active.pointerId))
      active.element.releasePointerCapture(active.pointerId);
    setDragged(undefined);
    setDrop(undefined);
  };
  const destination = (x: number, y: number, item: TaskInboxItem): BoardDropTarget | undefined => {
    if (props.busy || props.isReadOnly?.(item)) return;
    const hit = document.elementFromPoint(x, y);
    if (recycle.current && hit?.closest("[data-board-delete]") === recycle.current)
      return { stage: "delete" };
    const column = hit?.closest<HTMLElement>("[data-board-column]");
    const stage = column?.dataset.boardColumn as InboxBoardStage | undefined;
    if (!stage || props.busy || !canMove(item, stage)) return;
    const target = hit?.closest<HTMLElement>("[data-inbox-card]");
    let before = target?.dataset.inboxCard;
    if (target && y > target.getBoundingClientRect().top + target.offsetHeight / 2) {
      before = target.nextElementSibling?.getAttribute("data-inbox-card") || undefined;
    }
    if (before === item.id) return;
    return { stage, before };
  };
  const callbacks = useRef({ destination, clear, props });
  callbacks.current = { destination, clear, props };
  useEffect(() => {
    let frame: number | undefined;
    let pointer: { x: number; y: number } | undefined;
    const cancelFrame = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      pointer = undefined;
    };
    const paint = () => {
      frame = undefined;
      const active = gesture.current;
      if (!active || !pointer) return;
      const { x, y } = pointer;
      if (preview.current)
        preview.current.style.transform = `translate3d(${active.bounds.left + x - active.x}px, ${active.bounds.top + y - active.y}px, 0)`;
      const next = callbacks.current.destination(x, y, active.item);
      setDrop((previous) =>
        previous?.stage === next?.stage && previous?.before === next?.before ? previous : next,
      );
      const scroller = active.element.closest<HTMLElement>(".inbox-board-scroll");
      if (scroller) {
        const bounds = scroller.getBoundingClientRect();
        if (x < bounds.left + 36) scroller.scrollLeft -= 20;
        else if (x > bounds.right - 36) scroller.scrollLeft += 20;
      }
    };
    const move = (event: PointerEvent) => {
      const active = gesture.current;
      if (!active || active.pointerId !== event.pointerId) return;
      if (!active.started) {
        if (Math.hypot(event.clientX - active.x, event.clientY - active.y) < 6) return;
        active.started = true;
        active.element.setPointerCapture(event.pointerId);
        suppressClick.current = true;
        setDragged(active.item);
      }
      event.preventDefault();
      pointer = { x: event.clientX, y: event.clientY };
      frame ??= requestAnimationFrame(paint);
    };
    const finish = (event: PointerEvent) => {
      const active = gesture.current;
      if (!active || active.pointerId !== event.pointerId) return;
      const target = active.started
        ? callbacks.current.destination(event.clientX, event.clientY, active.item)
        : undefined;
      cancelFrame();
      callbacks.current.clear();
      if (target?.stage === "delete") callbacks.current.props.onDelete([active.item]);
      else if (target) callbacks.current.props.onMove(active.item, target.stage, target.before);
    };
    const cancel = () => {
      cancelFrame();
      suppressClick.current = !!gesture.current?.started;
      callbacks.current.clear();
    };
    const lostCapture = (event: PointerEvent) => {
      if (gesture.current?.pointerId === event.pointerId) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    const hidden = () => {
      if (document.hidden) cancel();
    };
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("lostpointercapture", lostCapture);
    document.addEventListener("keydown", escape);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", cancel);
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", cancel);
      document.removeEventListener("lostpointercapture", lostCapture);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, []);
  const columns = [
    ...inboxStages.map((stage) => ({ ...stage, columnId: "" })),
    ...(props.columns || []).map((column) => ({
      id: column.stage,
      label: column.name,
      columnId: column.id,
    })),
  ];
  const columnFor = (item: TaskInboxItem) =>
    computerReference(item.id)?.deviceId !== props.workflowOwner
      ? ""
      : props.columns?.find(
          (column) => column.id === item.automation?.columnId && column.stage === inboxStage(item),
        )?.id || "";
  return (
    <>
      <div className={`inbox-board-scroll${dragged ? " is-dragging" : ""}`} ref={board}>
        <div className={`inbox-board${props.compact ? " compact" : ""}`}>
          {columns
            .filter((stage) => props.visibleStages.includes(stage.id))
            .map((stage) => {
              const items = props.items.filter(
                (item) => inboxStage(item) === stage.id && columnFor(item) === stage.columnId,
              );
              const invalid = !!dragged && !draggingValid(stage.id);
              const EmptyIcon = props.filtered ? Search : Inbox;
              return (
                <section
                  key={stage.columnId || stage.id}
                  className={`inbox-column${invalid ? " drop-disabled" : ""}${drop?.stage === stage.id ? " drop-active" : ""}`}
                  data-stage={stage.id}
                  data-board-column={stage.columnId ? undefined : stage.id}
                  data-workflow-column={stage.columnId || undefined}
                  aria-label={stage.label}
                  aria-disabled={invalid || undefined}
                >
                  <header className="inbox-column-heading">
                    <span className={`inbox-stage-icon ${stage.id}`}>
                      {stage.id === "done" ? (
                        <Check size={13} />
                      ) : stage.id === "clarify" ? (
                        <CircleHelp size={13} />
                      ) : stage.id === "running" ? (
                        <Clock3 size={13} />
                      ) : (
                        <Circle size={11} />
                      )}
                    </span>
                    <span>{stage.label}</span>
                    <small>{items.length}</small>
                    <span className="inbox-column-spacer" />
                    <TaskExecutionRoles
                      items={items}
                      label={`${stage.label}的执行角色`}
                      onTask={props.onOpen}
                    />
                    <Button
                      className="icon-button"
                      aria-label={`在${stage.label}新建任务`}
                      disabled={props.busy || !!stage.columnId}
                      onClick={() => props.onCreate(stage.id)}
                    >
                      <Plus size={15} />
                    </Button>
                    <Menu
                      label={`${stage.label}列操作`}
                      trigger={<MoreHorizontal size={16} />}
                      items={[
                        {
                          label: "新建任务",
                          onSelect: () => props.onCreate(stage.id),
                          disabled: props.busy || !!stage.columnId,
                        },
                        {
                          label: "选择本列任务",
                          onSelect: () =>
                            props.onSelectColumn(items.filter((item) => !props.isReadOnly?.(item))),
                          disabled: !items.some((item) => !props.isReadOnly?.(item)) || props.busy,
                        },
                        {
                          label: "隐藏此列",
                          onSelect: () => props.onHide(stage.id),
                          disabled: props.visibleStages.length === 1 || !!stage.columnId,
                        },
                        {
                          label: "永久删除本列任务",
                          onSelect: () =>
                            props.onDelete(items.filter((item) => !props.isReadOnly?.(item))),
                          disabled: !items.some((item) => !props.isReadOnly?.(item)) || props.busy,
                          danger: true,
                        },
                      ]}
                    />
                  </header>
                  <div className="inbox-column-items" role="list" aria-label={`${stage.label}任务`}>
                    {items.map((item) => {
                      const readOnly = !!props.isReadOnly?.(item);
                      const stageIndex = items.findIndex((entry) => entry.id === item.id);
                      return (
                        <article
                          key={item.id}
                          data-inbox-card={item.id}
                          data-task-id={item.id}
                          data-execution-state={inboxStageName(item)}
                          className={`inbox-task-card${props.selectedId === item.id ? " selected" : ""}${dragged?.id === item.id ? " dragging" : ""}${drop?.stage === stage.id && drop.before === item.id ? " drop-before" : ""}`}
                          role="listitem"
                          draggable={false}
                          onPointerDown={(event) => {
                            suppressClick.current = false;
                            if (
                              event.button !== 0 ||
                              !event.isPrimary ||
                              gesture.current ||
                              readOnly ||
                              props.busy ||
                              props.selecting ||
                              item.controlPending ||
                              !!item.management?.archivedAt ||
                              (event.target as HTMLElement).closest(
                                "input,.inbox-task-menu,.inbox-role-stack,[role=menuitem]",
                              )
                            )
                              return;
                            gesture.current = {
                              item,
                              pointerId: event.pointerId,
                              x: event.clientX,
                              y: event.clientY,
                              element: event.currentTarget,
                              bounds: event.currentTarget.getBoundingClientRect(),
                              started: false,
                            };
                          }}
                          onClickCapture={(event) => {
                            if (!suppressClick.current) return;
                            suppressClick.current = false;
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                        >
                          {props.selecting && (
                            <Checkbox
                              aria-label={`选择任务：${item.title}`}
                              checked={props.checked.includes(item.id)}
                              disabled={props.busy || readOnly}
                              onChange={() => props.onCheck(item.id)}
                            />
                          )}
                          <Button
                            className="inbox-task-open"
                            aria-label={`查看任务：${item.title}`}
                            onClick={() =>
                              props.selecting && !readOnly
                                ? props.onCheck(item.id)
                                : props.onOpen(item)
                            }
                          >
                            <TaskCardContent
                              item={item}
                              agentName={props.agentName}
                              projectName={props.projectName}
                            />
                          </Button>
                          {!props.selecting && (
                            <div className="inbox-task-role-corner">
                              <TaskExecutionRoles
                                items={[item]}
                                label="任务执行角色"
                                onTask={props.onOpen}
                              />
                            </div>
                          )}
                          {!props.selecting && (
                            <div className="inbox-task-menu">
                              <Menu
                                label={`管理任务：${item.title}`}
                                items={
                                  readOnly
                                    ? [{ label: "打开原会话", onSelect: () => props.onOpen(item) }]
                                    : [
                                        { label: "查看任务", onSelect: () => props.onOpen(item) },
                                        {
                                          label: "置于本列顶部",
                                          disabled: props.busy || stageIndex === 0,
                                          onSelect: () =>
                                            props.onMove(item, stage.id, items[0]?.id),
                                        },
                                        {
                                          label: "向上移动",
                                          disabled: props.busy || stageIndex === 0,
                                          onSelect: () =>
                                            props.onMove(item, stage.id, items[stageIndex - 1]?.id),
                                        },
                                        {
                                          label: "向下移动",
                                          disabled: props.busy || stageIndex === items.length - 1,
                                          onSelect: () =>
                                            props.onMove(item, stage.id, items[stageIndex + 2]?.id),
                                        },
                                        ...(props.onQueue &&
                                        computerReference(item.id)?.deviceId ===
                                          props.workflowOwner &&
                                        !item.management?.archivedAt
                                          ? [
                                              ...(item.automation?.columnId
                                                ? [
                                                    {
                                                      label: "移回默认队列",
                                                      disabled: props.busy,
                                                      onSelect: () => props.onQueue?.(item),
                                                    },
                                                  ]
                                                : []),
                                              ...(props.columns || [])
                                                .filter(
                                                  (column) =>
                                                    column.stage === inboxStage(item) &&
                                                    column.id !== columnFor(item),
                                                )
                                                .map((column) => ({
                                                  label: `移入${column.name}`,
                                                  disabled: props.busy,
                                                  onSelect: () => props.onQueue?.(item, column.id),
                                                })),
                                            ]
                                          : []),
                                        ...inboxStages
                                          .filter((target) => target.id !== stage.id)
                                          .map((target) => ({
                                            label: `移至${target.label}`,
                                            disabled: props.busy || !canMove(item, target.id),
                                            onSelect: () => props.onMove(item, target.id),
                                          })),
                                        ...(stage.id === "review" && item.executionLinked
                                          ? [
                                              {
                                                label: "提出修改并继续",
                                                disabled: props.busy || !props.canExecute(item),
                                                onSelect: () => props.onRework(item),
                                              },
                                            ]
                                          : []),
                                        {
                                          label: "永久删除",
                                          danger: true,
                                          disabled: props.busy,
                                          onSelect: () => props.onDelete([item]),
                                        },
                                      ]
                                }
                              />
                            </div>
                          )}
                        </article>
                      );
                    })}
                    {!items.length &&
                      (dragged ? (
                        <div className="inbox-column-empty is-drop-zone">
                          <p>{invalid ? "当前任务不能移入此列" : "松开以移入此列"}</p>
                        </div>
                      ) : (
                        <Empty
                          size="compact"
                          className="inbox-column-empty"
                          image={<EmptyIcon size={28} strokeWidth={1.5} />}
                          title={
                            props.filtered
                              ? "没有匹配的任务"
                              : stage.columnId
                                ? `暂无${stage.label}任务`
                                : emptyColumn[stage.id]
                          }
                        >
                          {props.filtered && (
                            <Button
                              className="secondary inbox-empty-action"
                              disabled={props.busy}
                              aria-label={`清除${stage.label}列筛选`}
                              onClick={props.onResetFilters}
                            >
                              清除筛选
                            </Button>
                          )}
                        </Empty>
                      ))}
                    {drop?.stage === stage.id && !drop.before && (
                      <span className="inbox-drop-end" aria-hidden="true" />
                    )}
                  </div>
                </section>
              );
            })}
        </div>
        {dragged && gesture.current && (
          <div
            ref={preview}
            className={`inbox-task-card inbox-task-drag-preview${drop?.stage === "delete" ? " is-deleting" : ""}`}
            aria-hidden="true"
            style={{
              width: gesture.current.bounds.width,
              height: gesture.current.bounds.height,
              transform: `translate3d(${gesture.current.bounds.left}px, ${gesture.current.bounds.top}px, 0)`,
            }}
          >
            <div className="inbox-task-open">
              <TaskCardContent
                item={dragged}
                agentName={props.agentName}
                projectName={props.projectName}
              />
            </div>
            <span className="inbox-task-menu">
              <MoreHorizontal size={14} />
            </span>
          </div>
        )}
      </div>
      {dragged && (
        <div
          ref={recycle}
          className={`inbox-board-recycle${drop?.stage === "delete" ? " is-active" : ""}`}
          data-board-delete=""
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          <Trash2 size={16} strokeWidth={1.7} aria-hidden="true" />
          <span>{drop?.stage === "delete" ? "松开以删除" : "拖到此处删除"}</span>
        </div>
      )}
    </>
  );
}
