import { getLocale, t as translate } from "../lib/i18n";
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
import { computerObjectId, computerReference } from "../lib/computer-identity";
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
import { PanelLoading } from "./PanelLoading";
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

const dateFormat = () =>
  new Intl.DateTimeFormat(getLocale(), {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
const timeFormat = () =>
  new Intl.DateTimeFormat(getLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
const runLabels: Record<string, string> = {
  get accepted() {
    return translate("执行排队", "Queue for execution");
  },
  get queued() {
    return translate("执行排队", "Queue for execution");
  },
  get running() {
    return translate("正在执行", "Running");
  },
  get succeeded() {
    return translate("本轮执行完成", "This round of execution completed in Task Inbox Timeline.");
  },
  get completed() {
    return translate("本轮执行完成", "This round of execution completed in Task Inbox Timeline.");
  },
  get failed() {
    return translate("执行失败", "Run failed");
  },
  get error() {
    return translate("执行失败", "Run failed");
  },
  get interrupted() {
    return translate("执行中断", "Run interrupted");
  },
  get cancelled() {
    return translate("执行已停止", "Run stopped");
  },
  get skipped() {
    return translate("执行已跳过", "Execute Skipped");
  },
};
const fieldLabels: Record<string, string> = {
  get title() {
    return translate("任务名称", "Task name");
  },
  get instruction() {
    return translate("任务说明", "Task instructions");
  },
  get note() {
    return translate("补充要求", "Additional requirements");
  },
  get projects() {
    return translate("执行项目", "Project for the run");
  },
  get executor() {
    return translate("执行器", "Agent");
  },
  get model() {
    return translate("模型", "Model");
  },
  get reasoning() {
    return translate("思考深度", "Thinking depth.");
  },
  get permissions() {
    return translate("操作权限", "Operation Permissions");
  },
  get directory() {
    return translate("执行位置", "Execute Location");
  },
  get parameters() {
    return translate("任务参数", "Task parameters");
  },
  get attachments() {
    return translate("附件与引用", "Annexes and references");
  },
  get role() {
    return translate("负责角色", "Responsible roles");
  },
  get queue() {
    return translate("任务队列", "Task queue");
  },
  get rules() {
    return translate("任务规则", "Task Rules");
  },
  get resources() {
    return translate("关联资源", "Associated resources");
  },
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

function SourceSessionButton({
  sessionId,
  label,
  messageId,
}: {
  sessionId: string;
  label?: string;
  messageId?: string;
}) {
  return (
    <Button
      type="button"
      className="secondary"
      onClick={() => {
        try {
          openTaskTimelineSession(sessionId, messageId);
        } catch (reason) {
          message(errorText(reason), "error");
        }
      }}
    >
      {label || translate("打开来源会话 ", "Open the source session ")}
      <ArrowUpRight size={12} aria-hidden="true" />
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
  const replyLabel = depth ? translate("回复", "Reply") : translate("评论", "Comments");
  let title = translate("任务记录", "Task Record");
  let Icon = History;
  let body: ReactNode;
  let detail: ReactNode;
  switch (entry.kind) {
    case "origin": {
      title = translate("任务创建", "Task Creation");
      Icon = FileText;
      const source = taskSourceLabel(item.source.kind, translate);
      const originalNote = item.original?.note?.trim();
      body = (
        <>
          <p className="task-timeline-secondary">
            {source === item.source.name ? source : `${source} · ${item.source.name}`}
          </p>
          {(item.source.sessionId || onOpenExecution) && (
            <div className="task-timeline-session-actions">
              {item.source.sessionId && (
                <SourceSessionButton
                  sessionId={item.source.sessionId}
                  messageId={item.source.kind === "agent" ? item.source.eventId : undefined}
                />
              )}
              {onOpenExecution && (
                <Button className="secondary" type="button" onClick={onOpenExecution}>
                  {translate("查看执行会话 ", "View execution session ")}
                  <ArrowUpRight size={12} aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
          <Details label={translate("原始提案", "Original proposal")} defaultOpen>
            {item.original && item.original.title !== item.title && (
              <strong>{item.original.title}</strong>
            )}
            <MessageMarkdown text={item.original?.instruction ?? item.instruction} />
            {originalNote && (
              <>
                <h4>{translate("补充要求", "Additional requirements")}</h4>
                <MessageMarkdown text={taskInboxNoteText(originalNote)} />
              </>
            )}
          </Details>
          {(evidence || item.source.eventId) && (
            <Details label={translate("发现依据", "Basis for Discovery")}>
              {evidence && <MessageMarkdown text={evidence} />}
              {item.source.eventId && (
                <p className="task-timeline-secondary">
                  {translate("事件标识 ", "Event Identifier ")}
                  {item.source.eventId}
                </p>
              )}
            </Details>
          )}
        </>
      );
      break;
    }
    case "sourceUpdate":
      title = translate("来源变更", "Source change");
      Icon = FileText;
      body =
        entry.text.length > 420 ? (
          <Details label={translate("查看变更内容", "View change content")}>
            <MessageMarkdown text={entry.text} />
          </Details>
        ) : (
          <MessageMarkdown text={entry.text} />
        );
      break;
    case "change": {
      title = translate("任务信息已更新", "Task information updated");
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
            <Details label={translate("查看修改内容", "View change content")}>
              {compared.map(({ field, before, after }) => (
                <div className="task-timeline-diff" key={field}>
                  <strong>{fieldLabels[field] || field}</strong>
                  <dl>
                    <dt>{translate("修改前", "Before modifying")}</dt>
                    <dd>{taskInboxNoteText(before || "") || "—"}</dd>
                    <dt>{translate("修改后", "Modified")}</dt>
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
      title =
        entry.to === "clarify"
          ? translate("标记为待澄清", "Mark as to clarify")
          : translate("确认待执行", "Confirm pending execution");
      if (entry.note) body = <MessageMarkdown text={entry.note} />;
      break;
    case "archive":
      title = entry.archived
        ? translate("任务已归档", "Task Archived")
        : translate("已恢复归档任务", "Archived task resumed");
      break;
    case "session":
      title = entry.previousSessionId
        ? entry.role
          ? translate("已改派给「{0}」", "Reassigned to {0}", entry.role)
          : translate("已改派执行角色", "Execution role reassigned")
        : translate("已关联执行会话", "Execution conversation linked");
      if (entry.previousSessionId) {
        const deviceId = computerReference(item.id)?.deviceId;
        const previous = deviceId
          ? computerObjectId(deviceId, entry.previousSessionId)
          : entry.previousSessionId;
        body = (
          <>
            {entry.previousRole && (
              <p className="task-timeline-secondary">
                {translate("上一角色：{0}", "Previous role: {0}", entry.previousRole)}
              </p>
            )}
            <SourceSessionButton
              sessionId={previous}
              label={translate("查看原执行会话", "View previous run conversation")}
            />
          </>
        );
      }
      Icon = Link2;
      break;
    case "run":
      title = runLabels[entry.status] || translate("执行记录", "Execute records");
      if (entry.id === `run/${item.runId}` && item.executionWaiting)
        title =
          item.executionWaiting === "question"
            ? translate("等待回答", "Waiting for answer")
            : translate("等待授权", "Awaiting approval");
      Icon = Play;
      body = (
        <>
          {!!entry.finishedAt && (
            <p className="task-timeline-secondary">
              {translate("结束于 ", "End at ")}
              {dateFormat().format(entry.finishedAt)} {timeFormat().format(entry.finishedAt)}
            </p>
          )}
          {entry.error && <p className="task-timeline-run-error">{entry.error}</p>}
        </>
      );
      break;
    case "review":
      title = {
        accept: translate("验收通过", "Receiving and inspection through"),
        rework: translate("退回修改", "Back to Modified"),
        record: translate("登记交付", "Registration for delivery"),
      }[entry.review.verdict];
      Icon = Check;
      if (entry.review.note) body = <MessageMarkdown text={entry.review.note} />;
      break;
    case "recordedProgress":
      title = translate("登记外部执行进度", "Register external execution progress");
      Icon = Play;
      body = <MessageMarkdown text={entry.text} />;
      break;
    case "note":
      title = entry.parentId
        ? translate("评论", "Comments")
        : translate("人工记录", "Manual record");
      Icon = Pencil;
      body = <TaskTimelineNoteContent item={item} entry={entry} />;
      detail = (
        <>
          {entry.editedAt && (
            <span
              className="task-timeline-edited"
              title={`${dateFormat().format(entry.editedAt)} ${timeFormat().format(entry.editedAt)}`}
            >
              {translate("已编辑", "Edited")}
            </span>
          )}
          {canEdit && (
            <Button
              type="button"
              className="icon-button"
              aria-label={translate("编辑记录", "Edit Records")}
              title={translate("编辑记录", "Edit Records")}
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
            {(depth > 0 || entry.kind === "origin") && `${dateFormat().format(entry.at)} `}
            {timeFormat().format(entry.at)}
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
            aria-label={depth ? translate("回复", "Reply") : translate("评论", "Comments")}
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
    const date = dateFormat().format(entry.at);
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
    <section className="task-timeline" aria-label={translate("任务时间线", "Task timeline")}>
      <div className="task-timeline-scroll" ref={scroll}>
        <ol
          className="task-timeline-origin"
          aria-label={translate("任务初始化", "Task initialization")}
        >
          {row({ id: "origin", at: item.createdAt, kind: "origin" })}
        </ol>
        {!online && (
          <p className="task-timeline-feedback" role="status">
            {translate(
              "执行电脑暂未连接，已加载的记录仍可查看。",
              "Computer execution is not connected yet and the loaded records are still accessible.",
            )}
          </p>
        )}
        {online && !supported && (
          <p className="task-timeline-feedback">
            {translate(
              "更新执行电脑的 Lumo 后可查看完整时间线并补充记录。",
              "After updating the Lumo on the execution computer, you can view the complete timeline and supplement the records.",
            )}
          </p>
        )}
        {reading && !page && (
          <PanelLoading label={translate("正在读取任务记录", "Reading task records")} />
        )}
        {error && (
          <div className="task-timeline-feedback" role="alert">
            {error}{" "}
            <Button className="secondary" disabled={!online || reading} onClick={() => void read()}>
              {translate("重试", "Try again")}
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
            {translate("加载更早记录", "Loading earlier records")}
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
            <Plus size={14} aria-hidden="true" />
            {translate(" 补充记录", " Supplementary records")}
          </Button>
          <div id={recordPanelId} hidden={!recordExpanded}>
            {catalogError && (
              <div className="task-timeline-feedback" role="status">
                {translate("引用加载失败。", "Could not load the reference.")}
                {catalogError}{" "}
                <Button
                  className="secondary"
                  onClick={() => setCatalogAttempt((attempt) => attempt + 1)}
                >
                  {translate("重试引用", "Retry reference")}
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
