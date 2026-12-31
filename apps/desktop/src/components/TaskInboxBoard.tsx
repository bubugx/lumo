import { t as translate } from "../lib/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox, Empty } from "@lumo/ui";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleHelp,
  Clock3,
  Folder,
  GripVertical,
  Inbox,
  ListTodo,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  Users,
} from "lucide-react";
import type { CollaborationStage } from "@lumo/protocol/team-collaboration";
import type { TaskInboxItem, TaskWorkflowColumn } from "@lumo/protocol/task-inbox";
import {
  taskInboxStage,
  taskInboxStatus,
  taskInboxCanMove,
  taskInboxMissing,
  taskInboxWorkspaceIds,
} from "@lumo/protocol/task-inbox";
import { Menu } from "./Select";
import { computerReference } from "../lib/computer-identity";
import { isComputerSessionExecution } from "../lib/computer-tasks";
import { useTaskBoardMotion } from "../lib/task-board-motion";
import { useTaskBoardColumnDrag } from "../lib/task-board-column-drag";
import { TaskExecutionRoles } from "./TaskExecutionRoles";
import { Popover } from "./Popover";
import { inboxStages, type InboxBoardStage } from "../lib/task-board-columns";
export { inboxStages, type InboxBoardStage } from "../lib/task-board-columns";

type BoardDropTarget =
  { stage: InboxBoardStage; before?: string } | { stage: "delete"; before?: never };
const emptyColumn: Record<InboxBoardStage, string> = {
  get clarify() {
    return translate("暂无待澄清任务", "No pending clarifications");
  },
  get ready() {
    return translate("暂无待执行任务", "No pending tasks");
  },
  get running() {
    return translate("暂无执行中的任务", "No tasks running");
  },
  get review() {
    return translate("暂无待审核交付", "No pending delivery");
  },
  get done() {
    return translate("暂无已完成任务", "No completed tasks");
  },
};
export function inboxStage(item: TaskInboxItem): InboxBoardStage {
  return taskInboxStage(item);
}
export function inboxStageName(item: TaskInboxItem) {
  return taskInboxStatus(item, translate);
}
export function canMoveInboxTask(item: TaskInboxItem, target: InboxBoardStage) {
  // Returning a delivery for rework requires a note in the execution conversation.
  if (taskInboxStage(item) === "review" && target === "running") return false;
  return taskInboxCanMove(item, target);
}

export function taskQueueMenuItems(
  columns: TaskWorkflowColumn[],
  currentId: string | undefined,
  onChange: (columnId?: string) => void,
  disabled: boolean,
) {
  return [
    ...(currentId
      ? [
          {
            label: translate("移出队列", "Move Out of Queue"),
            disabled,
            onSelect: () => onChange(),
          },
        ]
      : []),
    ...columns
      .filter((column) => column.id !== currentId)
      .map((column) => ({
        label: translate("移入{0}", "Move into {0}", column.name),
        disabled,
        onSelect: () => onChange(column.id),
      })),
  ];
}

export type TaskBoardMove = {
  id: string;
  revision: number;
  stage: InboxBoardStage;
  beforeId?: string;
};

type SharedCard = { stage: CollaborationStage; label: string; assignee: string };

type BoardProps = {
  items: TaskInboxItem[];
  moving?: TaskBoardMove;
  automationEnabled: boolean;
  columns?: TaskWorkflowColumn[];
  workflowOwner?: string;
  onQueue?: (item: TaskInboxItem, columnId?: string) => void;
  isReadOnly?: (item: TaskInboxItem) => boolean;
  canMoveShared?: (item: TaskInboxItem, stage: InboxBoardStage) => boolean;
  sharedCard?: (item: TaskInboxItem) => SharedCard | undefined;
  sharedActions?: (item: TaskInboxItem) => Parameters<typeof Menu>[0]["items"];
  selectedId?: string;
  checked: string[];
  selecting: boolean;
  busy: boolean;
  visibleStages: InboxBoardStage[];
  stageOrder: InboxBoardStage[];
  onReorder: (stage: InboxBoardStage, target: InboxBoardStage) => void;
  filtered: boolean;
  onResetFilters: () => void;
  agentName: (id: string) => string;
  projectName: (id: string) => string;
  onOpen: (item: TaskInboxItem) => void;
  onAssign?: (item: TaskInboxItem) => void;
  canAssign?: (item: TaskInboxItem) => boolean;
  onCreate?: (stage: InboxBoardStage) => void;
  onCheck: (id: string) => void;
  onSelectColumn: (items: TaskInboxItem[]) => void;
  onHide: (stage: InboxBoardStage) => void;
  onShow: (stage: InboxBoardStage) => void;
  onDelete: (items: TaskInboxItem[]) => void;
  onMove: (item: TaskInboxItem, stage: InboxBoardStage, beforeId?: string) => void;
};

function StageIcon({ stage }: { stage: InboxBoardStage }) {
  return stage === "done" ? (
    <Check size={13} />
  ) : stage === "clarify" ? (
    <CircleHelp size={13} />
  ) : stage === "running" ? (
    <Clock3 size={13} />
  ) : (
    <Circle size={11} />
  );
}

function followsGlobalScheduler(item: TaskInboxItem, stage: InboxBoardStage) {
  const { management } = item;
  if (
    item.recordedStage ||
    item.controlPending ||
    item.clarificationRequired ||
    management?.archivedAt ||
    management?.error ||
    management?.workspaceCleanupRequested ||
    (management?.workspace && management.workspace.status !== "ready") ||
    ["error", "interrupted", "cancelled"].includes(item.executionStatus || "") ||
    taskInboxMissing(item, translate)
  )
    return false;
  if (item.state === "pending") return stage === "ready" && !item.sessionId && !item.runId;
  return (
    item.state === "started" &&
    !!item.executionLinked &&
    !!management?.workspace &&
    ["ready", "running", "review"].includes(stage)
  );
}

function TaskCardContent({
  item,
  board: {
    agentName,
    projectName,
    automationEnabled,
    columns,
    workflowOwner,
    isReadOnly,
    sharedCard,
  },
  moving,
}: {
  item: TaskInboxItem;
  board: Pick<
    BoardProps,
    | "agentName"
    | "projectName"
    | "automationEnabled"
    | "columns"
    | "workflowOwner"
    | "isReadOnly"
    | "sharedCard"
  >;
  moving?: boolean;
}) {
  const stage = inboxStage(item);
  const shared = sharedCard?.(item);
  const ownsWorkflow = computerReference(item.id)?.deviceId === workflowOwner;
  const queueId = item.automation?.columnId;
  const queue = ownsWorkflow ? columns?.find((column) => column.id === queueId) : undefined;
  const showAutomation =
    automationEnabled && ownsWorkflow && !isReadOnly?.(item) && followsGlobalScheduler(item, stage);
  return (
    <>
      <span className="inbox-task-title">
        {item.title || translate("未命名任务", "Untitled task")}
      </span>
      <span className="inbox-task-context">
        {shared ? <Users size={11} /> : <Folder size={11} />}
        {shared
          ? item.source.name
          : taskInboxWorkspaceIds(item).map(projectName).join("、") || projectName("")}
      </span>
      <span
        className={`inbox-task-meta${item.executionWaiting || stage === "clarify" ? " attention" : ""}`}
      >
        {(!shared || shared.assignee) && (
          <>
            <span>
              {shared?.assignee || item.management?.role?.name || agentName(item.agentId)}
            </span>
            <span>·</span>
          </>
        )}
        <span
          className={`inbox-status-badge${item.executionWaiting ? " is-waiting" : ""}${["error", "interrupted"].includes(item.executionStatus || "") ? " is-error" : ""}`}
        >
          {moving ? translate("正在移动", "Moving") : (shared?.label ?? inboxStageName(item))}
        </span>
        {showAutomation && (
          <span className="inbox-status-badge inbox-task-automation-badge">
            {translate("全局调度", "Global scheduling")}
          </span>
        )}
      </span>
      {queue?.name && (
        <span className="inbox-task-queue">
          <ListTodo size={11} aria-hidden="true" />
          {queue.name}
        </span>
      )}
    </>
  );
}

export function TaskInboxBoard(props: BoardProps) {
  const board = useRef<HTMLDivElement>(null);
  const layout = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<TaskInboxItem>();
  const [drop, setDrop] = useState<BoardDropTarget>();
  const recycle = useRef<HTMLDivElement>(null);
  const [collapsedOpen, setCollapsedOpen] = useState(true);
  const collapsedId = useId();
  const [previewStage, setPreviewStage] = useState<InboxBoardStage>();
  const columnDrag = useTaskBoardColumnDrag(board, {
    disabled: props.busy || !!dragged,
    order: props.stageOrder,
    onReorder: props.onReorder,
    onStart: () => setPreviewStage(undefined),
  });
  const hasOffers = props.items.some((item) => props.sharedCard?.(item)?.stage === "offered");
  const orderedStages = props.stageOrder.map((id) => {
    const stage = inboxStages.find((entry) => entry.id === id)!;
    return id === "clarify" && hasOffers
      ? { id, label: translate("待澄清 / 待接收", "Clarify / Accept") }
      : stage;
  });
  const collapsedStages = orderedStages.filter((stage) => !props.visibleStages.includes(stage.id));
  const nextFocus = useRef<{ stage: InboxBoardStage; collapsed: boolean } | undefined>(undefined);
  const collapseColumn = (stage: InboxBoardStage) => {
    nextFocus.current = { stage, collapsed: true };
    setCollapsedOpen(true);
    props.onHide(stage);
  };
  const expandColumn = (stage: InboxBoardStage) => {
    setPreviewStage(undefined);
    nextFocus.current = { stage, collapsed: false };
    props.onShow(stage);
  };
  useEffect(() => {
    const target = nextFocus.current;
    if (!target) return;
    nextFocus.current = undefined;
    const button = layout.current?.querySelector<HTMLButtonElement>(
      target.collapsed
        ? `[data-collapsed-column="${target.stage}"] [data-collapsed-open]`
        : `[data-board-column="${target.stage}"] .inbox-column-handle`,
    );
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.visibleStages]);
  useTaskBoardMotion(
    board,
    JSON.stringify([props.visibleStages, props.filtered, props.selecting, columnDrag.dragging]),
    !!dragged || !!columnDrag.dragging,
  );
  useEffect(() => {
    const scroller = board.current;
    const viewport = scroller?.parentElement;
    if (!scroller || !viewport) return;
    const update = () => {
      viewport.toggleAttribute("data-scroll-left", scroller.scrollLeft > 1);
      viewport.toggleAttribute(
        "data-scroll-right",
        scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft > 1,
      );
    };
    const resize = new ResizeObserver(update);
    resize.observe(scroller);
    if (scroller.firstElementChild) resize.observe(scroller.firstElementChild);
    scroller.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      resize.disconnect();
      scroller.removeEventListener("scroll", update);
    };
  }, []);
  useEffect(() => {
    if (!collapsedOpen || (previewStage && props.visibleStages.includes(previewStage)))
      setPreviewStage(undefined);
  }, [collapsedOpen, previewStage, props.visibleStages]);
  const gesture = useRef<
    | {
        pointerId: number;
        x: number;
        y: number;
        element: HTMLElement;
        bounds: DOMRect;
        started: boolean;
        kind: "task";
        item: TaskInboxItem;
      }
    | undefined
  >(undefined);
  const preview = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const canMove = (item: TaskInboxItem, stage: InboxBoardStage) =>
    props.isReadOnly?.(item) ? !!props.canMoveShared?.(item, stage) : canMoveInboxTask(item, stage);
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
    if (props.busy) return;
    const hit = document.elementFromPoint(x, y);
    if (
      !props.isReadOnly?.(item) &&
      recycle.current &&
      hit?.closest("[data-board-delete]") === recycle.current
    )
      return { stage: "delete" };
    const collapsed = hit?.closest<HTMLElement>("[data-collapsed-column]");
    const collapsedStage = collapsed?.dataset.collapsedColumn as InboxBoardStage | undefined;
    if (collapsedStage)
      return canMove(item, collapsedStage) ? { stage: collapsedStage } : undefined;
    const column = hit?.closest<HTMLElement>("[data-board-column]");
    const stage = column?.dataset.boardColumn as InboxBoardStage | undefined;
    if (!stage || !canMove(item, stage)) return;
    if (props.isReadOnly?.(item)) return { stage };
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
        if (y >= bounds.top && y <= bounds.bottom && x >= bounds.left && x <= bounds.right) {
          if (x < bounds.left + 36) scroller.scrollLeft -= 20;
          else if (x > bounds.right - 36) scroller.scrollLeft += 20;
        }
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
        setPreviewStage(undefined);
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
    document.addEventListener("pointercancel", lostCapture);
    document.addEventListener("lostpointercapture", lostCapture);
    document.addEventListener("keydown", escape);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", cancel);
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", lostCapture);
      document.removeEventListener("lostpointercapture", lostCapture);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, []);
  const itemsForStage = (stage: InboxBoardStage) => {
    // Keep the drop position across snapshot refreshes while the host applies the move.
    const moving = props.moving;
    const items = props.items.filter(
      (item) => item.id !== moving?.id && inboxStage(item) === stage,
    );
    if (moving?.stage === stage) {
      const item = props.items.find((item) => item.id === moving.id);
      if (item) {
        const index = items.findIndex((item) => item.id === moving.beforeId);
        items.splice(index < 0 ? items.length : index, 0, item);
      }
    }
    return items;
  };
  const pendingMove = (item: TaskInboxItem) =>
    props.moving?.id === item.id &&
    (props.moving.revision >= item.revision || inboxStage(item) !== props.moving.stage);
  return (
    <>
      <div className="inbox-board-layout" ref={layout}>
        <div className="inbox-board-viewport">
          <div
            className={`inbox-board-scroll${dragged || columnDrag.dragging ? " is-dragging" : ""}`}
            ref={board}
          >
            <div className="inbox-board">
              {orderedStages
                .filter((stage) => props.visibleStages.includes(stage.id))
                .map((stage) => {
                  const items = itemsForStage(stage.id);
                  const invalid = !!dragged && !draggingValid(stage.id);
                  const EmptyIcon = props.filtered ? Search : Inbox;
                  return (
                    <section
                      key={stage.id}
                      className={`inbox-column${invalid ? " drop-disabled" : ""}${drop?.stage === stage.id ? " drop-active" : ""}${columnDrag.dragging === stage.id ? " is-column-dragging" : ""}`}
                      data-stage={stage.id}
                      data-board-column={stage.id}
                      aria-label={stage.label}
                      aria-disabled={invalid || undefined}
                    >
                      <header className="inbox-column-heading">
                        <Button
                          type="button"
                          className="icon-button inbox-column-handle"
                          aria-label={translate(
                            "拖动{0}列调整顺序",
                            "Drag {0} column adjustment order",
                            stage.label,
                          )}
                          title={translate(
                            "拖动调整列顺序，或使用左右方向键移动",
                            "Drag to adjust column order, or use left/right arrow keys to move",
                          )}
                          aria-keyshortcuts="ArrowLeft ArrowRight"
                          disabled={props.busy || props.visibleStages.length === 1}
                          onPointerDown={(event) => columnDrag.onPointerDown(event, stage.id)}
                          onKeyDown={(event) => columnDrag.onKeyDown(event, stage.id)}
                          onClick={columnDrag.onClick}
                        >
                          <GripVertical size={14} aria-hidden="true" />
                        </Button>
                        <span className={`inbox-stage-icon ${stage.id}`}>
                          <StageIcon stage={stage.id} />
                        </span>
                        <span>{stage.label}</span>
                        <small>{items.length}</small>
                        <span className="inbox-column-spacer" />
                        <TaskExecutionRoles
                          items={items}
                          label={translate("{0}的执行角色", "Executor for {0}", stage.label)}
                          onTask={props.onOpen}
                        />
                        {props.onCreate && (
                          <Button
                            className="icon-button"
                            aria-label={translate(
                              "在{0}新建任务",
                              "Create a new task in {0}",
                              stage.label,
                            )}
                            disabled={props.busy}
                            onClick={() => props.onCreate?.(stage.id)}
                          >
                            <Plus size={15} />
                          </Button>
                        )}
                        <Menu
                          label={translate("{0}列操作", "Column operations for {0}", stage.label)}
                          trigger={<MoreHorizontal size={16} />}
                          items={[
                            ...(props.onCreate
                              ? [
                                  {
                                    label: translate("新建任务", "New task"),
                                    onSelect: () => props.onCreate?.(stage.id),
                                    disabled: props.busy,
                                  },
                                ]
                              : []),
                            {
                              label: translate("选择本列任务", "Select this column task"),
                              onSelect: () =>
                                props.onSelectColumn(
                                  items.filter((item) => !props.isReadOnly?.(item)),
                                ),
                              disabled:
                                !items.some((item) => !props.isReadOnly?.(item)) || props.busy,
                            },
                            {
                              label: translate("折叠此列", "Collapse this column"),
                              onSelect: () => collapseColumn(stage.id),
                              disabled: props.visibleStages.length === 1,
                            },
                            ...([-1, 1] as const).map((offset) => ({
                              label:
                                offset === -1
                                  ? translate("向左移动此列", "Move this column to the left")
                                  : translate("向右移动此列", "Move this column to the right"),
                              disabled:
                                props.busy ||
                                !props.visibleStages[
                                  props.visibleStages.indexOf(stage.id) + offset
                                ],
                              onSelect: () =>
                                props.onReorder(
                                  stage.id,
                                  props.visibleStages[
                                    props.visibleStages.indexOf(stage.id) + offset
                                  ],
                                ),
                            })),
                            {
                              label: translate(
                                "永久删除本列任务",
                                "Permanently delete tasks in this column",
                              ),
                              onSelect: () =>
                                props.onDelete(items.filter((item) => !props.isReadOnly?.(item))),
                              disabled:
                                !items.some((item) => !props.isReadOnly?.(item)) || props.busy,
                              danger: true,
                            },
                          ]}
                        />
                      </header>
                      <div
                        className="inbox-column-items"
                        role="list"
                        aria-label={translate("{0}任务", "{0} Task", stage.label)}
                      >
                        {items.map((item) => {
                          const readOnly = !!props.isReadOnly?.(item);
                          const stageIndex = items.findIndex((entry) => entry.id === item.id);
                          const moves = inboxStages
                            .filter(
                              (target) =>
                                target.id !== stage.id && (!readOnly || canMove(item, target.id)),
                            )
                            .map((target) => ({
                              label: translate("移至{0}", "Move to {0}", target.label),
                              disabled: props.busy || !canMove(item, target.id),
                              onSelect: () => props.onMove(item, target.id),
                            }));
                          return (
                            <article
                              key={item.id}
                              data-inbox-card={item.id}
                              data-task-id={item.id}
                              data-execution-state={
                                props.sharedCard?.(item)?.label ?? inboxStageName(item)
                              }
                              className={`inbox-task-card${props.selectedId === item.id ? " selected" : ""}${dragged?.id === item.id ? " dragging" : ""}${drop?.stage === stage.id && drop.before === item.id ? " drop-before" : ""}`}
                              role="listitem"
                              draggable={false}
                              onPointerDown={(event) => {
                                suppressClick.current = false;
                                if (
                                  event.button !== 0 ||
                                  !event.isPrimary ||
                                  gesture.current ||
                                  !!columnDrag.dragging ||
                                  (readOnly && !moves.length) ||
                                  props.busy ||
                                  props.selecting ||
                                  item.controlPending ||
                                  !!item.management?.archivedAt ||
                                  (event.target as HTMLElement).closest(
                                    "input,.inbox-task-actions,.inbox-role-popover,[role=menuitem]",
                                  )
                                )
                                  return;
                                gesture.current = {
                                  kind: "task",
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
                                if (!suppressClick.current || event.detail === 0) return;
                                suppressClick.current = false;
                                event.preventDefault();
                                event.stopPropagation();
                              }}
                            >
                              {props.selecting && (
                                <Checkbox
                                  aria-label={translate(
                                    "选择任务：{0}",
                                    "Select a task: {0}",
                                    item.title,
                                  )}
                                  checked={props.checked.includes(item.id)}
                                  disabled={props.busy || readOnly}
                                  onChange={() => props.onCheck(item.id)}
                                />
                              )}
                              <Button
                                className="inbox-task-open"
                                aria-label={translate(
                                  "查看任务：{0}",
                                  "View Task: {0}",
                                  item.title,
                                )}
                                onClick={() =>
                                  props.selecting && !readOnly
                                    ? props.onCheck(item.id)
                                    : props.onOpen(item)
                                }
                              >
                                <TaskCardContent
                                  item={item}
                                  board={props}
                                  moving={pendingMove(item)}
                                />
                              </Button>
                              {!props.selecting && (
                                <div className="inbox-task-actions">
                                  <TaskExecutionRoles
                                    items={[item]}
                                    label={translate("任务执行角色", "Task execution role")}
                                    onTask={props.onOpen}
                                  />
                                  <Menu
                                    label={translate(
                                      "管理任务：{0}",
                                      "Manage tasks: {0}",
                                      item.title,
                                    )}
                                    items={
                                      readOnly
                                        ? [
                                            {
                                              label: isComputerSessionExecution(item)
                                                ? translate("打开原会话", "Open original session")
                                                : translate("查看任务", "View task"),
                                              onSelect: () => props.onOpen(item),
                                            },
                                            ...moves,
                                            ...(props.sharedActions?.(item) ?? []),
                                          ]
                                        : [
                                            {
                                              label:
                                                stage.id === "review" &&
                                                item.executionLinked &&
                                                !item.recordedStage
                                                  ? translate(
                                                      "查看执行会话",
                                                      "View executable session",
                                                    )
                                                  : translate("查看任务", "View task"),
                                              onSelect: () => props.onOpen(item),
                                            },
                                            ...(props.canAssign?.(item)
                                              ? [
                                                  {
                                                    label: translate(
                                                      "分派到团队",
                                                      "Assign to a team",
                                                    ),
                                                    disabled: props.busy,
                                                    onSelect: () => props.onAssign?.(item),
                                                  },
                                                ]
                                              : []),
                                            {
                                              label: translate(
                                                "置于本列顶部",
                                                "Place on top of this column",
                                              ),
                                              disabled: props.busy || stageIndex === 0,
                                              onSelect: () =>
                                                props.onMove(item, stage.id, items[0]?.id),
                                            },
                                            {
                                              label: translate("向上移动", "Move Up"),
                                              disabled: props.busy || stageIndex === 0,
                                              onSelect: () =>
                                                props.onMove(
                                                  item,
                                                  stage.id,
                                                  items[stageIndex - 1]?.id,
                                                ),
                                            },
                                            {
                                              label: translate("向下移动", "Move down"),
                                              disabled:
                                                props.busy || stageIndex === items.length - 1,
                                              onSelect: () =>
                                                props.onMove(
                                                  item,
                                                  stage.id,
                                                  items[stageIndex + 2]?.id,
                                                ),
                                            },
                                            ...(props.onQueue &&
                                            computerReference(item.id)?.deviceId ===
                                              props.workflowOwner &&
                                            !item.management?.archivedAt
                                              ? taskQueueMenuItems(
                                                  props.columns || [],
                                                  item.automation?.columnId,
                                                  (columnId) => props.onQueue?.(item, columnId),
                                                  props.busy,
                                                )
                                              : []),
                                            ...moves,
                                            {
                                              label: translate("永久删除", "Permanently delete"),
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
                              <p>
                                {invalid
                                  ? translate(
                                      "当前任务不能移入此列",
                                      "The current task cannot be moved to this column",
                                    )
                                  : translate("松开以移入此列", "Loose to move into this column")}
                              </p>
                            </div>
                          ) : (
                            <Empty
                              size="compact"
                              className="inbox-column-empty"
                              image={<EmptyIcon size={28} strokeWidth={1.5} />}
                              title={
                                props.filtered
                                  ? translate("没有匹配的任务", "No matching tasks")
                                  : emptyColumn[stage.id]
                              }
                            >
                              {props.filtered && (
                                <Button
                                  className="secondary inbox-empty-action"
                                  disabled={props.busy}
                                  aria-label={translate(
                                    "清除{0}列筛选",
                                    "Clear {0} Column Filter",
                                    stage.label,
                                  )}
                                  onClick={props.onResetFilters}
                                >
                                  {translate("清除筛选", "Clear filter")}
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
            {dragged && gesture.current?.kind === "task" && (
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
                  <TaskCardContent item={dragged} board={props} />
                </div>
                <span className="inbox-task-actions">
                  <MoreHorizontal size={14} />
                </span>
              </div>
            )}
          </div>
        </div>
        {!!collapsedStages.length && (
          <aside
            className="inbox-collapsed-columns"
            aria-label={translate("已折叠列", "Folded columns")}
          >
            <Button
              type="button"
              className="inbox-collapsed-heading"
              aria-label={
                collapsedOpen
                  ? translate("收起已折叠列", "Collapse Collapse")
                  : translate("展开已折叠列", "Expanding Collapse Bar")
              }
              aria-expanded={collapsedOpen}
              aria-controls={collapsedId}
              onClick={() => setCollapsedOpen(!collapsedOpen)}
            >
              {collapsedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span>{translate("已折叠列", "Folded columns")}</span>
              <small>{collapsedStages.length}</small>
            </Button>
            <div
              id={collapsedId}
              className="inbox-collapsed-list"
              role="list"
              hidden={!collapsedOpen}
            >
              {collapsedStages.map((stage) => (
                <div
                  key={stage.id}
                  className={`inbox-collapsed-column${dragged && !draggingValid(stage.id) ? " drop-disabled" : ""}${drop?.stage === stage.id ? " drop-active" : ""}`}
                  data-stage={stage.id}
                  data-collapsed-column={stage.id}
                  role="listitem"
                  aria-disabled={dragged && !draggingValid(stage.id) ? true : undefined}
                >
                  <Popover
                    label={translate("{0}任务预览", "{0} Job Preview", stage.label)}
                    className="inbox-collapsed-popover"
                    side="left"
                    open={previewStage === stage.id && collapsedOpen}
                    onOpenChange={(open) => setPreviewStage(open ? stage.id : undefined)}
                    trigger={
                      <Button
                        type="button"
                        className="inbox-collapsed-open"
                        data-collapsed-open=""
                        aria-label={translate("查看{0}列任务", "View {0} tasks", stage.label)}
                        title={translate("查看本列任务", "View tasks in this column")}
                      >
                        <span className={`inbox-stage-icon ${stage.id}`}>
                          <StageIcon stage={stage.id} />
                        </span>
                        <span>{stage.label}</span>
                        <small aria-label={translate("任务数量", "Task count")}>
                          {itemsForStage(stage.id).length}
                        </small>
                      </Button>
                    }
                  >
                    <header>
                      <span className={`inbox-stage-icon ${stage.id}`}>
                        <StageIcon stage={stage.id} />
                      </span>
                      <strong>{stage.label}</strong>
                      <small>{itemsForStage(stage.id).length}</small>
                      <Button
                        type="button"
                        className="secondary inbox-collapsed-expand"
                        aria-label={translate("展开{0}列", "Expand {0} Column", stage.label)}
                        onClick={() => expandColumn(stage.id)}
                      >
                        {translate("展开此列", "Expand this column")}
                      </Button>
                    </header>
                    <div
                      className="inbox-collapsed-tasks"
                      role="list"
                      aria-label={translate("{0}任务", "{0} Task", stage.label)}
                    >
                      {itemsForStage(stage.id).map((item) => (
                        <div role="listitem" key={item.id}>
                          <Button
                            type="button"
                            className="inbox-collapsed-task"
                            aria-label={translate("查看任务：{0}", "View Task: {0}", item.title)}
                            onClick={() => {
                              setPreviewStage(undefined);
                              props.onOpen(item);
                            }}
                          >
                            <TaskCardContent item={item} board={props} moving={pendingMove(item)} />
                          </Button>
                        </div>
                      ))}
                      {!itemsForStage(stage.id).length && (
                        <Empty
                          size="compact"
                          image={props.filtered ? <Search size={25} /> : <Inbox size={25} />}
                          title={
                            props.filtered
                              ? translate("没有匹配的任务", "No matching tasks")
                              : emptyColumn[stage.id]
                          }
                        />
                      )}
                    </div>
                  </Popover>
                  <Menu
                    label={translate("{0}折叠列操作", "{0} Collapse", stage.label)}
                    trigger={<MoreHorizontal size={16} />}
                    items={[
                      {
                        label: translate("展开此列", "Expand this column"),
                        onSelect: () => expandColumn(stage.id),
                      },
                    ]}
                  />
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>
      <span
        className="inbox-board-announcement"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {columnDrag.announcement}
      </span>
      {dragged && !props.isReadOnly?.(dragged) && (
        <div
          ref={recycle}
          className={`inbox-board-recycle${drop?.stage === "delete" ? " is-active" : ""}`}
          data-board-delete=""
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          <Trash2 size={16} strokeWidth={1.7} aria-hidden="true" />
          <span>
            {drop?.stage === "delete"
              ? translate("松开以删除", "Release to delete")
              : translate("拖到此处删除", "Drag to Delete")}
          </span>
        </div>
      )}
    </>
  );
}
