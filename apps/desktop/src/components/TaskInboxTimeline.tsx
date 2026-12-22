import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button, message } from "@lumo/ui";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  FileText,
  History,
  Link2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
} from "lucide-react";
import {
  taskInboxNoteText,
  taskSourceLabel,
  type TaskInboxItem,
  type TaskInboxReview,
  type TaskTimelineCursor,
  type TaskTimelineEntry,
  type TaskTimelineNoteInput,
  type TaskTimelinePage,
} from "@lumo/protocol/task-inbox";
import { errorText, uid } from "../lib/bridge";
import { computerReference } from "../lib/computer-identity";
import { useComputerConnection } from "../lib/computer-workspace";
import {
  mergeTaskTimelineEntries,
  openTaskTimelineSession,
  readTaskTimeline,
  readTaskTimelineReferenceCatalog,
  taskSourceUpdates,
  taskTimelineOrder,
  type TaskTimelineReferenceOptions,
  type TaskTimelineSavedNote,
} from "../lib/task-timeline";
import { MessageMarkdown } from "./MessageMarkdown";
import { TaskTimelineComposer } from "./TaskTimelineComposer";
import { TaskTimelineNoteContent } from "./TaskTimelineNoteContent";
import "./TaskInboxTimeline.less";

type TimelineEntry =
  | TaskTimelineEntry
  | (TaskTimelineCursor &
      (
        | { kind: "origin" }
        | { kind: "sourceUpdate"; text: string }
        | { kind: "review"; review: TaskInboxReview }
      ));

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const runLabels: Record<string, string> = {
  accepted: "执行排队",
  queued: "执行排队",
  running: "正在执行",
  succeeded: "本轮执行完成",
  completed: "本轮执行完成",
  failed: "执行失败",
  error: "执行失败",
  interrupted: "执行中断",
  cancelled: "执行已停止",
  skipped: "执行已跳过",
};
const fieldLabels: Record<string, string> = {
  title: "任务名称",
  instruction: "任务说明",
  note: "补充要求",
  projects: "执行项目",
  executor: "执行器",
  model: "模型",
  reasoning: "思考深度",
  permissions: "操作权限",
  directory: "执行位置",
  parameters: "任务参数",
  attachments: "附件与引用",
  role: "负责角色",
  queue: "任务队列",
  rules: "任务规则",
  resources: "关联资源",
};

function Details({
  label,
  children,
  defaultOpen = false,
}: {
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className="task-timeline-disclosure"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={13} aria-hidden="true" />
        {label}
      </summary>
      {open && <div>{children}</div>}
    </details>
  );
}

function SourceSessionButton({ sessionId }: { sessionId: string }) {
  return (
    <Button
      type="button"
      className="secondary"
      onClick={() => {
        try {
          openTaskTimelineSession(sessionId);
        } catch (reason) {
          message(errorText(reason), "error");
        }
      }}
    >
      打开来源会话 <ArrowUpRight size={12} aria-hidden="true" />
    </Button>
  );
}

function TimelineRow({
  entry,
  item,
  evidence,
  rich,
  canEdit,
  catalog,
  replies,
  onEdit,
  onSaved,
  onOpenExecution,
  depth = 0,
}: {
  entry: TimelineEntry;
  item: TaskInboxItem;
  evidence: string;
  rich: boolean;
  canEdit: boolean;
  catalog?: TaskTimelineReferenceOptions;
  replies: ReadonlyMap<string, TaskTimelineSavedNote[]>;
  onEdit: (entry: TaskTimelineSavedNote) => void;
  onSaved: (entry: TaskTimelineSavedNote, editing: boolean) => void;
  onOpenExecution?: () => void;
  depth?: number;
}) {
  const [reply, setReply] = useState<TaskTimelineNoteInput>();
  const replyButton = useRef<HTMLButtonElement>(null);
  const replyBox = useRef<HTMLDivElement>(null);
  const closeReply = () => {
    setReply(undefined);
    replyButton.current?.focus({ preventScroll: true });
  };
  const children = replies.get(entry.id);
  const replyLabel = depth ? "回复" : "评论";
  let title = "任务记录";
  let Icon = History;
  let body: ReactNode;
  let detail: ReactNode;
  switch (entry.kind) {
    case "origin": {
      title = "任务创建";
      Icon = FileText;
      const source = taskSourceLabel(item.source.kind);
      const originalNote = item.original?.note?.trim();
      body = (
        <>
          <p className="task-timeline-secondary">
            {source === item.source.name ? source : `${source} · ${item.source.name}`}
          </p>
          {(item.source.sessionId || onOpenExecution) && (
            <div className="task-timeline-session-actions">
              {item.source.sessionId && <SourceSessionButton sessionId={item.source.sessionId} />}
              {onOpenExecution && (
                <Button className="secondary" type="button" onClick={onOpenExecution}>
                  查看执行会话 <ArrowUpRight size={12} aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
          <Details label="原始提案" defaultOpen>
            {item.original && item.original.title !== item.title && (
              <strong>{item.original.title}</strong>
            )}
            <MessageMarkdown text={item.original?.instruction ?? item.instruction} />
            {originalNote && (
              <>
                <h4>补充要求</h4>
                <MessageMarkdown text={taskInboxNoteText(originalNote)} />
              </>
            )}
          </Details>
          {(evidence || item.source.eventId) && (
            <Details label="发现依据">
              {evidence && <MessageMarkdown text={evidence} />}
              {item.source.eventId && (
                <p className="task-timeline-secondary">事件标识 {item.source.eventId}</p>
              )}
            </Details>
          )}
        </>
      );
      break;
    }
    case "sourceUpdate":
      title = "来源变更";
      Icon = FileText;
      body =
        entry.text.length > 420 ? (
          <Details label="查看变更内容">
            <MessageMarkdown text={entry.text} />
          </Details>
        ) : (
          <MessageMarkdown text={entry.text} />
        );
      break;
    case "change": {
      title = "任务信息已更新";
      Icon = Pencil;
      const compared = entry.fields.filter(
        (field) => field.before !== undefined && field.after !== undefined,
      );
      body = (
        <>
          <p className="task-timeline-secondary">
            {entry.fields.map(({ field }) => fieldLabels[field] || field).join("、")}
          </p>
          {compared.length > 0 && (
            <Details label="查看修改内容">
              {compared.map(({ field, before, after }) => (
                <div className="task-timeline-diff" key={field}>
                  <strong>{fieldLabels[field] || field}</strong>
                  <dl>
                    <dt>修改前</dt>
                    <dd>{taskInboxNoteText(before || "") || "—"}</dd>
                    <dt>修改后</dt>
                    <dd>{taskInboxNoteText(after || "") || "—"}</dd>
                  </dl>
                </div>
              ))}
            </Details>
          )}
        </>
      );
      break;
    }
    case "stage":
      title = entry.to === "clarify" ? "标记为待澄清" : "确认待执行";
      if (entry.note) body = <MessageMarkdown text={entry.note} />;
      break;
    case "archive":
      title = entry.archived ? "任务已归档" : "已恢复归档任务";
      break;
    case "session":
      title = "已关联执行会话";
      Icon = Link2;
      break;
    case "run":
      title = runLabels[entry.status] || "执行记录";
      if (entry.id === `run/${item.runId}` && item.executionWaiting)
        title = item.executionWaiting === "question" ? "等待回答" : "等待授权";
      Icon = Play;
      body = (
        <>
          {!!entry.finishedAt && (
            <p className="task-timeline-secondary">
              结束于 {dateFormat.format(entry.finishedAt)} {timeFormat.format(entry.finishedAt)}
            </p>
          )}
          {entry.error && <p className="task-timeline-run-error">{entry.error}</p>}
        </>
      );
      break;
    case "review":
      title = { accept: "验收通过", rework: "退回修改", record: "登记交付" }[entry.review.verdict];
      Icon = Check;
      if (entry.review.note) body = <MessageMarkdown text={entry.review.note} />;
      break;
    case "recordedProgress":
      title = "登记外部执行进度";
      Icon = Play;
      body = <MessageMarkdown text={entry.text} />;
      break;
    case "note":
      title = entry.parentId ? "评论" : "人工记录";
      Icon = Pencil;
      body = <TaskTimelineNoteContent item={item} entry={entry} />;
      detail = (
        <>
          {entry.editedAt && (
            <span
              className="task-timeline-edited"
              title={`${dateFormat.format(entry.editedAt)} ${timeFormat.format(entry.editedAt)}`}
            >
              已编辑
            </span>
          )}
          {canEdit && (
            <Button
              type="button"
              className="icon-button"
              aria-label="编辑记录"
              title="编辑记录"
              onClick={() => onEdit(entry)}
            >
              <Pencil size={13} aria-hidden="true" />
            </Button>
          )}
        </>
      );
      break;
  }
  return (
    <li
      className={depth ? "task-timeline-comment" : "task-timeline-entry"}
      data-kind={entry.kind}
      data-entry-id={entry.id}
    >
      {!depth && (
        <span className="task-timeline-marker">
          <Icon size={13} aria-hidden="true" />
        </span>
      )}
      <div className="task-timeline-copy">
        <div className="task-timeline-entry-head">
          {!depth && <strong>{title}</strong>}
          <time dateTime={new Date(entry.at).toISOString()}>
            {(depth > 0 || entry.kind === "origin") && `${dateFormat.format(entry.at)} `}
            {timeFormat.format(entry.at)}
          </time>
          {detail}
          {rich && (
            <Button
              ref={replyButton}
              type="button"
              className="task-timeline-reply-action"
              aria-expanded={!!reply}
              disabled={!canEdit}
              onClick={() => {
                if (reply)
                  replyBox.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus();
                else setReply({ id: uid(), parentId: entry.id, text: "" });
              }}
            >
              <MessageSquare size={13} aria-hidden="true" />
              {replyLabel}
            </Button>
          )}
        </div>
        {body && <div className="task-timeline-entry-body">{body}</div>}
        {reply && (
          <div className="task-timeline-reply-box" ref={replyBox}>
            <TaskTimelineComposer
              item={item}
              mode={depth ? "reply" : "comment"}
              initial={reply}
              rich={rich}
              disabled={!canEdit || !rich}
              catalog={catalog}
              onClose={closeReply}
              onSaved={(note, editing) => {
                closeReply();
                onSaved(note, editing);
              }}
            />
          </div>
        )}
        {!!children?.length && (
          <ol
            className="task-timeline-thread"
            data-flat={depth >= 2 || undefined}
            aria-label={depth ? "回复" : "评论"}
          >
            {children.map((note) => (
              <TimelineRow
                key={note.id}
                entry={note}
                item={item}
                evidence={evidence}
                rich={rich}
                canEdit={canEdit}
                catalog={catalog}
                replies={replies}
                onEdit={onEdit}
                onSaved={onSaved}
                depth={depth + 1}
              />
            ))}
          </ol>
        )}
      </div>
    </li>
  );
}

export function TaskInboxTimeline({
  item,
  disabled,
  onOpenExecution,
}: {
  item: TaskInboxItem;
  disabled: boolean;
  onOpenExecution?: () => void;
}) {
  const owner = computerReference(item.id);
  const connection = useComputerConnection(owner?.deviceId || "");
  const supported = !owner || !!connection?.snapshot.capabilities?.includes("task_timeline_v1");
  const rich = !owner || !!connection?.snapshot.capabilities?.includes("task_timeline_rich_v1");
  const online =
    !owner || (connection?.status === "connected" && connection.authorization !== "revoked");
  const canEdit = supported && online && !disabled;
  const [page, setPage] = useState<TaskTimelinePage>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<TaskTimelineNoteInput>();
  const [catalog, setCatalog] = useState<TaskTimelineReferenceOptions>();
  const [catalogError, setCatalogError] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [recordExpanded, setRecordExpanded] = useState<boolean>();
  const recordPanelId = useId();
  const footer = useRef<HTMLElement>(null);
  const generation = useRef(0);
  const oldest = useRef<TaskTimelineCursor | null | undefined>(undefined);
  const scroll = useRef<HTMLDivElement>(null);
  const addedNote = useRef<string>("");
  useLayoutEffect(() => {
    if (!addedNote.current) return;
    scroll.current
      ?.querySelector(`[data-entry-id="${CSS.escape(addedNote.current)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    addedNote.current = "";
  }, [page]);
  useEffect(() => {
    if (recordExpanded === undefined) return;
    footer.current
      ?.querySelector<HTMLElement>(
        recordExpanded ? '[role="textbox"]' : ".task-timeline-record-toggle",
      )
      ?.focus({ preventScroll: true });
  }, [recordExpanded]);
  const read = async (more = false) => {
    const version = ++generation.current;
    setReading(true);
    setError("");
    try {
      let result = await readTaskTimeline(item.id, more ? page?.before : null);
      const floor = oldest.current;
      // Keep records already on screen when new activity moves the page boundary.
      while (
        !more &&
        floor !== undefined &&
        result.before &&
        (!floor || taskTimelineOrder(result.before, floor) > 0) &&
        version === generation.current
      ) {
        const next = await readTaskTimeline(item.id, result.before);
        result = {
          entries: [...result.entries, ...next.entries],
          replies: [...(result.replies || []), ...(next.replies || [])],
          before: next.before,
        };
      }
      if (version !== generation.current) return;
      oldest.current = result.before;
      setPage((previous) => ({
        entries: mergeTaskTimelineEntries(more ? previous?.entries || [] : [], result.entries),
        replies: mergeTaskTimelineEntries(
          more ? previous?.replies || [] : [],
          result.replies || [],
        ),
        before: result.before,
      }));
    } catch (reason) {
      if (version === generation.current) setError(errorText(reason));
    } finally {
      if (version === generation.current) setReading(false);
    }
  };
  useEffect(() => {
    if (supported && online) void read();
    else setReading(false);
    return () => {
      generation.current++;
    };
  }, [
    item.id,
    item.revision,
    item.notesUpdatedAt,
    item.runId,
    item.executionStatus,
    item.executionWaiting,
    supported,
    online,
  ]);

  const catalogScope = JSON.stringify([
    item.sessionId,
    item.workspaceId,
    item.workspaceIds,
    item.workspacePath,
  ]);
  useEffect(() => {
    if (!rich || !online) return;
    let active = true;
    setCatalogError("");
    void readTaskTimelineReferenceCatalog(item).then(
      (value) => {
        if (active) setCatalog(value);
      },
      (reason) => {
        if (active) setCatalogError(errorText(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [item.id, catalogScope, rich, online, catalogAttempt]);

  const save = (note: TaskTimelineSavedNote, editing: boolean) => {
    if (editing) setEditor(undefined);
    else addedNote.current = note.id;
    setPage((previous) => ({
      entries: mergeTaskTimelineEntries(previous?.entries || [], note.parentId ? [] : [note]),
      replies: mergeTaskTimelineEntries(previous?.replies || [], note.parentId ? [note] : []),
      before: previous?.before || null,
    }));
    void read();
  };
  const replies = useMemo(() => {
    const grouped = new Map<string, TaskTimelineSavedNote[]>();
    for (const note of page?.replies || []) {
      if (!note.parentId) continue;
      const siblings = grouped.get(note.parentId);
      if (siblings) siblings.push(note);
      else grouped.set(note.parentId, [note]);
    }
    return grouped;
  }, [page?.replies]);

  const evidence = item.source.evidence || "";
  const source = useMemo(() => taskSourceUpdates(evidence), [evidence]);
  const local: TimelineEntry[] = [
    ...source.updates.map((update) => ({ ...update, kind: "sourceUpdate" as const })),
    ...(item.reviews || []).map((review) => ({
      id: `review/${review.id}`,
      at: review.at,
      kind: "review" as const,
      review,
    })),
  ];
  if (item.recordedStage === "running" && item.recordedEvidence)
    local.push({
      id: "recorded-progress",
      at: item.createdAt,
      kind: "recordedProgress",
      text: item.recordedEvidence,
    });
  const entries = mergeTaskTimelineEntries<TimelineEntry>(
    local.filter((entry) => !page?.before || entry.at >= page.before.at),
    page?.entries || [],
  );
  const days = new Map<string, TimelineEntry[]>();
  for (const entry of entries) {
    const date = dateFormat.format(entry.at);
    const group = days.get(date);
    if (group) group.push(entry);
    else days.set(date, [entry]);
  }
  const row = (entry: TimelineEntry) => (
    <TimelineRow
      key={entry.id}
      entry={entry}
      item={item}
      evidence={source.initial}
      rich={rich}
      canEdit={canEdit}
      catalog={catalog}
      replies={replies}
      onSaved={save}
      onOpenExecution={entry.kind === "origin" ? onOpenExecution : undefined}
      onEdit={(note) =>
        setEditor({
          id: note.id.slice("note/".length),
          revision: note.revision,
          parentId: note.parentId,
          text: note.text,
          mentionIds: note.mentionIds,
          attachments: note.attachments,
        })
      }
    />
  );
  return (
    <section className="task-timeline" aria-label="任务时间线">
      <div className="task-timeline-scroll" ref={scroll}>
        <ol className="task-timeline-origin" aria-label="任务初始化">
          {row({ id: "origin", at: item.createdAt, kind: "origin" })}
        </ol>
        {!online && (
          <p className="task-timeline-feedback" role="status">
            执行电脑暂未连接，已加载的记录仍可查看。
          </p>
        )}
        {online && !supported && (
          <p className="task-timeline-feedback">
            更新执行电脑的 Lumo 后可查看完整时间线并补充记录。
          </p>
        )}
        {reading && !page && (
          <p className="task-timeline-feedback" role="status">
            正在读取任务记录…
          </p>
        )}
        {error && (
          <div className="task-timeline-feedback" role="alert">
            {error}{" "}
            <Button className="secondary" disabled={!online || reading} onClick={() => void read()}>
              重试
            </Button>
          </div>
        )}
        {page?.before && (
          <Button
            className="secondary task-timeline-more"
            disabled={reading || !online}
            loading={reading}
            onClick={() => void read(true)}
          >
            加载更早记录
          </Button>
        )}
        {[...days].map(([date, rows]) => (
          <div className="task-timeline-day" key={date}>
            <h3>{date}</h3>
            <ol>{rows.map(row)}</ol>
          </div>
        ))}
      </div>
      {supported && (
        <footer className="task-timeline-footer" ref={footer}>
          <Button
            type="button"
            className="primary task-timeline-record-toggle"
            aria-expanded={!!recordExpanded}
            aria-controls={recordPanelId}
            hidden={recordExpanded}
            disabled={!canEdit}
            onClick={() => setRecordExpanded(true)}
          >
            <Plus size={14} aria-hidden="true" /> 补充记录
          </Button>
          <div id={recordPanelId} hidden={!recordExpanded}>
            {catalogError && (
              <div className="task-timeline-feedback" role="status">
                引用加载失败。{catalogError}{" "}
                <Button
                  className="secondary"
                  onClick={() => setCatalogAttempt((attempt) => attempt + 1)}
                >
                  重试引用
                </Button>
              </div>
            )}
            {/* Keep the editor mounted after its first expansion so the draft can be resumed. */}
            {recordExpanded !== undefined && (
              <TaskTimelineComposer
                item={item}
                mode="record"
                rich={rich}
                disabled={!canEdit || !recordExpanded}
                catalog={catalog}
                onClose={() => setRecordExpanded(false)}
                onSaved={(note, editing) => {
                  setRecordExpanded(false);
                  save(note, editing);
                }}
              />
            )}
          </div>
        </footer>
      )}
      {editor && (
        <TaskTimelineComposer
          key={editor.id}
          item={item}
          mode="edit"
          initial={editor}
          disabled={!canEdit}
          rich={rich}
          catalog={catalog}
          onClose={() => setEditor(undefined)}
          onSaved={save}
        />
      )}
    </section>
  );
}
