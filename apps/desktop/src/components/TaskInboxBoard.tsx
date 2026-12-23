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
} from "lucide-react";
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
import { useTaskBoardMotion } from "../lib/task-board-motion";
import { useTaskBoardColumnDrag } from "../lib/task-board-column-drag";
import { TaskExecutionRoles } from "./TaskExecutionRoles";
import { Popover } from "./Popover";
import { inboxStages, type InboxBoardStage } from "../lib/task-board-columns";
export { inboxStages, type InboxBoardStage } from "../lib/task-board-columns";

type BoardDropTarget =
  { stage: InboxBoardStage; before?: string } | { stage: "delete"; before?: never };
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
  if (!item.recordedStage && taskInboxStage(item) === "review" && target !== "review") return false;
  return taskInboxCanMove(item, target);
}

export type TaskBoardMove = { id: string; stage: InboxBoardStage; beforeId?: string };

type BoardProps = {
  items: TaskInboxItem[];
  moving?: TaskBoardMove;
  automationEnabled: boolean;
  columns?: TaskWorkflowColumn[];
  workflowOwner?: string;
  onQueue?: (item: TaskInboxItem, columnId?: string) => void;
  isReadOnly?: (item: TaskInboxItem) => boolean;
  selectedId?: string;
  checked: string[];
  selecting: boolean;
  busy: boolean;
  visibleStages: InboxBoardStage[];
  stageOrder: InboxBoardStage[];
  onReorder: (stage: InboxBoardStage, target: InboxBoardStage) => void;
  compact: boolean;
  filtered: boolean;
  onResetFilters: () => void;
  agentName: (id: string) => string;
  projectName: (id: string) => string;
  onOpen: (item: TaskInboxItem) => void;
  onCreate: (stage: InboxBoardStage) => void;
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
    taskInboxMissing(item)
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
  board: { agentName, projectName, automationEnabled, columns, workflowOwner, isReadOnly },
  moving,
}: {
  item: TaskInboxItem;
  board: Pick<
    BoardProps,
    "agentName" | "projectName" | "automationEnabled" | "columns" | "workflowOwner" | "isReadOnly"
  >;
  moving?: boolean;
}) {
  const stage = inboxStage(item);
  const ownsWorkflow = computerReference(item.id)?.deviceId === workflowOwner;
  const queueId = item.automation?.columnId;
  const queue = ownsWorkflow ? columns?.find((column) => column.id === queueId) : undefined;
  const showAutomation =
    automationEnabled && ownsWorkflow && !isReadOnly?.(item) && followsGlobalScheduler(item, stage);
  return (
    <>
      <span className="inbox-task-title">{item.title || "未命名任务"}</span>
      <span className="inbox-task-context">
        <Folder size={11} />
        {taskInboxWorkspaceIds(item).map(projectName).join("、") || projectName("")}
      </span>
      <span
        className={`inbox-task-meta${item.executionWaiting || stage === "clarify" ? " attention" : ""}`}
      >
        <span>{item.management?.role?.name || agentName(item.agentId)}</span>
        <span>·</span>
        <span
          className={`inbox-status-badge${item.executionWaiting ? " is-waiting" : ""}${["error", "interrupted"].includes(item.executionStatus || "") ? " is-error" : ""}`}
        >
          {moving ? "正在移动" : inboxStageName(item)}
        </span>
        {showAutomation && (
          <span className="inbox-status-badge inbox-task-automation-badge">全局调度</span>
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
  const orderedStages = props.stageOrder.map((id) => inboxStages.find((stage) => stage.id === id)!);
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
    JSON.stringify([
      props.visibleStages,
      props.compact,
      props.filtered,
      props.selecting,
      columnDrag.dragging,
    ]),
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
    const collapsed = hit?.closest<HTMLElement>("[data-collapsed-column]");
    const collapsedStage = collapsed?.dataset.collapsedColumn as InboxBoardStage | undefined;
    if (collapsedStage)
      return canMove(item, collapsedStage) ? { stage: collapsedStage } : undefined;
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
  return (
    <>
      <div className="inbox-board-layout" ref={layout}>
        <div className="inbox-board-viewport">
          <div
            className={`inbox-board-scroll${dragged || columnDrag.dragging ? " is-dragging" : ""}`}
            ref={board}
          >
            <div className={`inbox-board${props.compact ? " compact" : ""}`}>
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
                          aria-label={`拖动${stage.label}列调整顺序`}
                          title="拖动调整列顺序，或使用左右方向键移动"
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
                          label={`${stage.label}的执行角色`}
                          onTask={props.onOpen}
                        />
                        <Button
                          className="icon-button"
                          aria-label={`在${stage.label}新建任务`}
                          disabled={props.busy}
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
                              disabled: props.busy,
                            },
                            {
                              label: "选择本列任务",
                              onSelect: () =>
                                props.onSelectColumn(
                                  items.filter((item) => !props.isReadOnly?.(item)),
                                ),
                              disabled:
                                !items.some((item) => !props.isReadOnly?.(item)) || props.busy,
                            },
                            {
                              label: "折叠此列",
                              onSelect: () => collapseColumn(stage.id),
                              disabled: props.visibleStages.length === 1,
                            },
                            ...([-1, 1] as const).map((offset) => ({
                              label: offset === -1 ? "向左移动此列" : "向右移动此列",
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
                              label: "永久删除本列任务",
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
                        aria-label={`${stage.label}任务`}
                      >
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
                                  !!columnDrag.dragging ||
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
                                  board={props}
                                  moving={props.moving?.id === item.id}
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
                                        ? [
                                            {
                                              label: "打开原会话",
                                              onSelect: () => props.onOpen(item),
                                            },
                                          ]
                                        : [
                                            {
                                              label:
                                                stage.id === "review" && item.executionLinked
                                                  ? "查看执行会话"
                                                  : "查看任务",
                                              onSelect: () => props.onOpen(item),
                                            },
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
                                                props.onMove(
                                                  item,
                                                  stage.id,
                                                  items[stageIndex - 1]?.id,
                                                ),
                                            },
                                            {
                                              label: "向下移动",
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
                                                        column.id !== item.automation?.columnId,
                                                    )
                                                    .map((column) => ({
                                                      label: `移入${column.name}`,
                                                      disabled: props.busy,
                                                      onSelect: () =>
                                                        props.onQueue?.(item, column.id),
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
                              title={props.filtered ? "没有匹配的任务" : emptyColumn[stage.id]}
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
                <span className="inbox-task-menu">
                  <MoreHorizontal size={14} />
                </span>
              </div>
            )}
          </div>
        </div>
        {!!collapsedStages.length && (
          <aside className="inbox-collapsed-columns" aria-label="已折叠列">
            <Button
              type="button"
              className="inbox-collapsed-heading"
              aria-label={collapsedOpen ? "收起已折叠列" : "展开已折叠列"}
              aria-expanded={collapsedOpen}
              aria-controls={collapsedId}
              onClick={() => setCollapsedOpen(!collapsedOpen)}
            >
              {collapsedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span>已折叠列</span>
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
                    label={`${stage.label}任务预览`}
                    className="inbox-collapsed-popover"
                    side="left"
                    open={previewStage === stage.id && collapsedOpen}
                    onOpenChange={(open) => setPreviewStage(open ? stage.id : undefined)}
                    trigger={
                      <Button
                        type="button"
                        className="inbox-collapsed-open"
                        data-collapsed-open=""
                        aria-label={`查看${stage.label}列任务`}
                        title="查看本列任务"
                      >
                        <span className={`inbox-stage-icon ${stage.id}`}>
                          <StageIcon stage={stage.id} />
                        </span>
                        <span>{stage.label}</span>
                        <small aria-label="任务数量">{itemsForStage(stage.id).length}</small>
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
                        aria-label={`展开${stage.label}列`}
                        onClick={() => expandColumn(stage.id)}
                      >
                        展开此列
                      </Button>
                    </header>
                    <div
                      className="inbox-collapsed-tasks"
                      role="list"
                      aria-label={`${stage.label}任务`}
                    >
                      {itemsForStage(stage.id).map((item) => (
                        <div role="listitem" key={item.id}>
                          <Button
                            type="button"
                            className="inbox-collapsed-task"
                            aria-label={`查看任务：${item.title}`}
                            onClick={() => {
                              setPreviewStage(undefined);
                              props.onOpen(item);
                            }}
                          >
                            <TaskCardContent
                              item={item}
                              board={props}
                              moving={props.moving?.id === item.id}
                            />
                          </Button>
                        </div>
                      ))}
                      {!itemsForStage(stage.id).length && (
                        <Empty
                          size="compact"
                          image={props.filtered ? <Search size={25} /> : <Inbox size={25} />}
                          title={props.filtered ? "没有匹配的任务" : emptyColumn[stage.id]}
                        />
                      )}
                    </div>
                  </Popover>
                  <Menu
                    label={`${stage.label}折叠列操作`}
                    trigger={<MoreHorizontal size={16} />}
                    items={[{ label: "展开此列", onSelect: () => expandColumn(stage.id) }]}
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
