import { getLocale, t as translate } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button, Empty } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { AlertCircle, ArrowLeft, Clock3, FileText, GitBranch, RefreshCw } from "lucide-react";
import type { MobileSession } from "@lumo/protocol/remote-types";
import { call, errorText } from "../lib/bridge";
import { deviceCoordinator, devices } from "../lib/devices";
import { RemoteDeviceSession } from "./DevicesSettings";
import { Modal } from "./Modal";
import "./CollaborationInspection.less";

export interface CollaborationInspectionTarget {
  sessionId: string;
  taskId: string;
  deviceId: string;
  deviceName: string;
  remoteSessionId?: string;
  workflowId?: string;
  manifestId?: string;
  path?: string;
  view: "session" | "changes";
}
type DiffPage = { text: string; nextOffset: number | null; version?: string; baseCommit?: string };
type RecordedPage = DiffPage & { offset: number; readAt: number };
type Change = { path: string; status?: string; additions?: number; deletions?: number };
const deviceSnapshot = () => devices.state;
const dateTime = (time: number) => new Date(time).toLocaleString(getLocale(), { hour12: false });

/** Native and remote readers validate the requested workflow, session, task and
 * manifest again. The UI never obtains an arbitrary path-based file capability. */
export function CollaborationInspection({
  target,
  onClose,
}: {
  target: CollaborationInspectionTarget;
  onClose: () => void;
}) {
  const identity = [
    target.sessionId,
    target.taskId,
    target.deviceId,
    target.remoteSessionId,
    target.workflowId,
    target.manifestId,
    target.path,
    target.view,
  ].join(":");
  return target.deviceId === "local" ? (
    <LocalInspection key={identity} target={target} onClose={onClose} />
  ) : (
    <RemoteInspection key={identity} target={target} onClose={onClose} />
  );
}

function ReadError({ error, retry, busy }: { error: string; retry: () => void; busy: boolean }) {
  return error ? (
    <div className="collaboration-read-error" role="status">
      <AlertCircle size={15} />
      <div>
        <strong>{translate("暂时无法读取", "CollaborationInspection Unable to read at the moment")}</strong>
        <p>{error}</p>
      </div>
      <Button className="secondary" loading={busy} onClick={retry}>
        {translate("重新读取", "Re-read")}
      </Button>
    </div>
  ) : null;
}

function DiffText({ text }: { text: string }) {
  return (
    <pre
      className="collaboration-diff-text"
      data-selectable="true"
      aria-label={translate("文件差异", "File differences")}
    >
      {text.split("\n").map((line, index) => (
        <span
          key={index}
          className={
            line.startsWith("+++") ||
            line.startsWith("---") ||
            line.startsWith("diff ") ||
            line.startsWith("@@")
              ? "diff-heading"
              : line.startsWith("+")
                ? "diff-addition"
                : line.startsWith("-")
                  ? "diff-deletion"
                  : ""
          }
        >
          {line || "\u00a0"}
        </span>
      ))}
    </pre>
  );
}

function PaginatedDiff({
  read,
  immutable,
  identity,
}: {
  read: (offset: number) => Promise<DiffPage>;
  immutable: boolean;
  identity: string;
}) {
  const [pages, setPages] = useState<RecordedPage[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);
  const readRef = useRef(read);
  readRef.current = read;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const retryOffset = useRef(0);
  const load = async (offset: number) => {
    if (pending.current) return;
    pending.current = true;
    retryOffset.current = offset;
    setBusy(true);
    setError("");
    try {
      const page = await readRef.current(offset);
      if (!alive.current) return;
      if (
        typeof page.text !== "string" ||
        (page.nextOffset !== null &&
          (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset))
      )
        throw Error(
          translate(
            "返回的差异分页无效，请重新读取。",
            "CollaborationInspection The difference pages returned are invalid. Please re-read.",
          ),
        );
      const previousVersion = pagesRef.current[0]?.version;
      if (immutable && offset > 0 && previousVersion && page.version !== previousVersion)
        throw Error(
          translate(
            "成果版本已变化，保留已读取内容。请从第一页重新读取。",
            "The deliverable version has changed. Please read from the first page again. The read content will be retained.",
          ),
        );
      const entry = { ...page, offset, readAt: Date.now() };
      setPages((old) => (offset === 0 ? [entry] : [...old, entry]));
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void load(0);
    return () => {
      alive.current = false;
    };
  }, [identity]);
  const next = pages.at(-1)?.nextOffset;
  return (
    <div className="collaboration-diff-reader" data-testid="collaboration-diff-reader">
      <div className="collaboration-diff-toolbar">
        <span>
          <GitBranch size={14} />
          {immutable
            ? translate("交付版本的不可变差异", "Irreversible differences in deliverable versions")
            : translate("远端工作目录的现场差异", "Field differences in remote work directory")}
        </span>
        <Button
          className="text-button"
          loading={busy && retryOffset.current === 0}
          disabled={busy}
          onClick={() => void load(0)}
        >
          <RefreshCw size={13} />
          {translate("重新读取", "Re-read")}
        </Button>
      </div>
      {pages[0]?.version && (
        <dl className="collaboration-version">
          <dt>{translate("成果版本", "Outcome version")}</dt>
          <dd>{pages[0].version}</dd>
          <dt>{translate("输入基线", "Enter baseline")}</dt>
          <dd>{pages[0].baseCommit || translate("未记录", "No record")}</dd>
        </dl>
      )}
      {!immutable && (
        <p className="collaboration-reading-note">
          {translate(
            "每页标明实际读取时间。工作目录可能继续变化，现场差异不作为固定交付版本或最终验收。",
            "Every page indicates the actual read time. The project directory may continue to change, and site differences are not considered a fixed deliverable or final acceptance.",
          )}
        </p>
      )}
      <ReadError error={error} retry={() => void load(retryOffset.current)} busy={busy} />
      {!pages.length && busy && (
        <p className="collaboration-reading-note" role="status">
          {translate("正在读取差异…", "Reading differences...")}
        </p>
      )}
      <div className="collaboration-diff-pages">
        {pages.map((page) => (
          <section key={page.offset}>
            {!immutable && (
              <p className="collaboration-page-caption">
                <Clock3 size={12} />
                {translate("截至 ", "As at ")}
                {dateTime(page.readAt)}
                {page.offset > 0
                  ? translate(" · 后续范围 {0}", " • Follow-up coverage {0}", page.offset)
                  : ""}
              </p>
            )}
            {page.text ? (
              <DiffText text={page.text} />
            ) : (
              <Empty
                size="compact"
                image={false}
                title={translate(
                  "当前范围没有文本差异",
                  "There are no text differences in the current scope",
                )}
                description={translate(
                  "二进制成果或仍在执行的变更请回到源会话核对。",
                  "CollaborationInspection · Binary deliverables or ongoing changes in a session need to be reviewed at the source session.",
                )}
              />
            )}
          </section>
        ))}
      </div>
      {next !== undefined && next !== null && (
        <div className="collaboration-read-more">
          <Button
            className="secondary"
            loading={busy && retryOffset.current > 0}
            disabled={busy}
            onClick={() => void load(next)}
          >
            {translate("读取下一页", "Read Next Page")}
          </Button>
        </div>
      )}
    </div>
  );
}

function LocalInspection({
  target,
  onClose,
}: {
  target: CollaborationInspectionTarget;
  onClose: () => void;
}) {
  const read = async (offset: number) => {
    if (!target.workflowId || !target.manifestId)
      throw Error(
        translate(
          "当前任务没有可追溯的成果版本，请返回执行现场检查成果清单。",
          "There is no retroactive version of the results of the current mandate, and please return to the list of results of the on-site inspection.",
        ),
      );
    return call<DiffPage>("host_collaboration_diff", {
      id: target.workflowId,
      sessionId: target.sessionId,
      manifestId: target.manifestId,
      path: target.path,
      offset,
    });
  };
  return (
    <Modal
      title={
        target.path ||
        translate("本机协作成果差异", "Differences in the results of this collaboration")
      }
      className="collaboration-inspection-modal"
      onClose={onClose}
    >
      <div className="collaboration-inspection" data-testid="collaboration-inspection">
        <PaginatedDiff
          read={read}
          immutable
          identity={`${target.workflowId}:${target.manifestId}:${target.path || ""}`}
        />
      </div>
    </Modal>
  );
}

function remoteRecord(target: CollaborationInspectionTarget) {
  const task = deviceCoordinator.runs
    .filter((run) => run.origin?.sessionId === target.sessionId)
    .flatMap((run) => run.tasks)
    .find(
      (task) =>
        task.id === target.taskId &&
        task.deviceId === target.deviceId &&
        task.sessionId === target.remoteSessionId,
    );
  if (!task || !target.remoteSessionId)
    throw Error(
      translate(
        "该远端执行不属于当前会话或已移除，请返回执行台重新选择。",
        "This remote execution does not belong to the current session or has been removed. Please return to the executory and re-select it.",
      ),
    );
  return task;
}

function ownedRemote(target: CollaborationInspectionTarget) {
  const task = remoteRecord(target);
  if (devices.snapshotFor(target.deviceId)?.status !== "connected")
    throw Error(
      translate(
        "执行电脑未连接。已读取的内容保留，请在电脑重新上线后重试。",
        "Executing computers is not connected. Keep the readable contents, try again after the computer has been re-connected.",
      ),
    );
  return task;
}

function RemoteInspection({
  target,
  onClose,
}: {
  target: CollaborationInspectionTarget;
  onClose: () => void;
}) {
  useSyncExternalStore(devices.subscribe, deviceSnapshot);
  let authorized = false;
  try {
    authorized = Boolean(remoteRecord(target));
  } catch {
    /* An invalid target must not reveal cached messages. */
  }
  const session = authorized
    ? devices
        .snapshotFor(target.deviceId)
        ?.snapshot.sessions.find((session) => session.id === target.remoteSessionId)
    : undefined;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sourceApproval, setSourceApproval] = useState(false);
  const [older, setOlder] = useState<MobileSession["messages"]>([]);
  const [selectedMessage, setSelectedMessage] = useState("");
  const [readingAt, setReadingAt] = useState<number>();
  const [historyEnd, setHistoryEnd] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);
  const refresh = async (history = false) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      ownedRemote(target);
      if (history) {
        const before = older[0]?.id || session?.messages[0]?.id;
        if (!before) return;
        const result = await devices.requestToDevice<MobileSession>(
          target.deviceId,
          "message_history",
          { sessionId: target.remoteSessionId, before },
        );
        if (result.id !== target.remoteSessionId)
          throw Error(
            translate(
              "返回的历史记录不属于所选会话。",
              "CollaborationInspection The history records do not belong to the selected session.",
            ),
          );
        if (!alive.current) return;
        const additions = result.messages.filter(
          (message) =>
            !older.some((old) => old.id === message.id) &&
            !session?.messages.some((current) => current.id === message.id),
        );
        setOlder((old) => [...additions, ...old]);
        if (!additions.length || result.messages.length >= (result.messageTotal ?? Infinity))
          setHistoryEnd(true);
      } else {
        await devices.viewSession(target.deviceId, target.remoteSessionId!);
        if (alive.current) setReadingAt(Date.now());
      }
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, []);
  const messages = useMemo(
    () =>
      [...older, ...(session?.messages || [])].filter(
        (message, index, all) => all.findIndex((other) => other.id === message.id) === index,
      ),
    [older, session?.messages],
  );
  const candidates = messages.filter(
    (message) => message.fileChanges?.length || message.fileChangeCount,
  );
  const chosen = candidates.find((message) => message.id === selectedMessage) || candidates.at(-1);
  if (sourceApproval)
    return (
      <RemoteDeviceSession
        task={{
          deviceId: target.deviceId,
          deviceName: target.deviceName,
          sessionId: target.remoteSessionId,
        }}
        onClose={() => setSourceApproval(false)}
      />
    );
  return (
    <Modal
      title={`${target.deviceName} · ${target.view === "session" ? translate("源会话", "Source Session") : translate("现场变更", "Change of scene")}`}
      className="collaboration-inspection-modal"
      onClose={onClose}
    >
      <div className="collaboration-inspection" data-testid="collaboration-inspection">
        <div className="collaboration-inspection-toolbar">
          <p>
            {session?.name || translate("正在读取源会话", "Reading source session")}
            {readingAt && (
              <small>
                {translate("截至 ", "As at ")}
                {dateTime(readingAt)}
              </small>
            )}
          </p>
          <Button className="secondary" loading={busy} onClick={() => void refresh()}>
            <RefreshCw size={13} />
            {translate("刷新记录", "Refresh Records")}
          </Button>
        </div>
        <ReadError error={error} retry={() => void refresh()} busy={busy} />
        {target.view === "session" ? (
          <div className="collaboration-source-session">
            {!historyEnd && (session?.messageTotal || 0) > messages.length && (
              <Button className="text-button" loading={busy} onClick={() => void refresh(true)}>
                {translate("读取更早消息", "Read Earlier Messages")}
              </Button>
            )}
            {messages.map((message) => (
              <article key={message.id}>
                <header>
                  <strong>
                    {message.role === "user"
                      ? translate("任务", "Task")
                      : message.name || translate("执行器", "Agent")}
                  </strong>
                  <time>{dateTime(message.time)}</time>
                </header>
                <pre data-selectable="true">
                  {message.text ||
                    translate("此条记录没有公开文本。", "The record is not publicly available.")}
                </pre>
                {message.approval && (
                  <Button
                    className="secondary"
                    onClick={() => {
                      try {
                        ownedRemote(target);
                        setSourceApproval(true);
                      } catch (reason) {
                        setError(errorText(reason));
                      }
                    }}
                  >
                    {translate("前往源会话处理审批", "Go to source session processing clearance")}
                  </Button>
                )}
              </article>
            ))}
            {!messages.length && !busy && !error && (
              <Empty
                size="compact"
                image={false}
                title={translate(
                  "源会话暂无公开消息",
                  "There's no public information on the source session.",
                )}
              />
            )}
          </div>
        ) : target.manifestId &&
          devices
            .snapshotFor(target.deviceId)
            ?.snapshot.capabilities?.includes("device_task_diff") ? (
          <PaginatedDiff
            immutable
            identity={`${target.taskId}:${target.manifestId}:${target.path || ""}`}
            read={async (offset) => {
              ownedRemote(target);
              return devices.requestToDevice<DiffPage>(target.deviceId, "device_task_diff", {
                taskId: target.taskId,
                sessionId: target.remoteSessionId,
                manifestId: target.manifestId,
                path: target.path,
                offset,
              });
            }}
          />
        ) : (
          <>
            {candidates.length > 1 && (
              <Select
                label={translate(
                  "选择变更来源消息",
                  "Choose the message that produced these changes",
                )}
                value={chosen?.id || ""}
                onValueChange={setSelectedMessage}
                options={candidates.map((message) => ({
                  value: message.id,
                  label: translate(
                    "{0} · {1} · {2} 个文件",
                    "CollaborationInspection · {0} · {1} · {2} files",
                    message.name || translate("执行器", "Agent"),
                    dateTime(message.time),
                    message.fileChangeCount || message.fileChanges?.length || 0,
                  ),
                }))}
              />
            )}
            {chosen ? (
              <RemoteChanges key={chosen.id} target={target} messageId={chosen.id} />
            ) : (
              !busy &&
              !error && (
                <Empty
                  size="compact"
                  image={false}
                  title={translate(
                    "尚未记录可查看的文件变更",
                    "CollaborationInspection No recorded changes to view have been recorded.",
                  )}
                  description={translate(
                    "执行中的变更可能尚未形成回执；可以刷新记录或回到源会话查看。",
                    "CollaborationInspection Changes in execution may not yet have been confirmed; you can refresh the record or return to the source session to view.",
                  )}
                />
              )
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function RemoteChanges({
  target,
  messageId,
}: {
  target: CollaborationInspectionTarget;
  messageId: string;
}) {
  const [changes, setChanges] = useState<Change[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [file, setFile] = useState(target.path || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const alive = useRef(true);
  const retryOffset = useRef(0);
  const read = async (offset: number) => {
    if (pending.current) return;
    pending.current = true;
    retryOffset.current = offset;
    setBusy(true);
    setError("");
    try {
      ownedRemote(target);
      const result = await devices.requestToDevice<{
        changes: Change[];
        total: number;
        nextOffset: number | null;
      }>(target.deviceId, "get_message_changes", {
        sessionId: target.remoteSessionId,
        messageId,
        offset,
      });
      if (!alive.current) return;
      if (
        !Array.isArray(result.changes) ||
        (result.nextOffset !== null &&
          (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset))
      )
        throw Error(
          translate("返回的变更清单分页无效。", "CollaborationInspection The change list pages returned are invalid."),
        );
      setChanges((old) => (offset === 0 ? result.changes : [...old, ...result.changes]));
      setNext(result.nextOffset);
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void read(0);
    return () => {
      alive.current = false;
    };
  }, []);
  const selected = changes.some((change) => change.path === file) ? file : "";
  if (selected)
    return (
      <div className="collaboration-selected-diff">
        <Button className="text-button" onClick={() => setFile("")}>
          <ArrowLeft size={13} />
          {translate("返回变更清单", "Returns Change List")}
        </Button>
        <h3>{selected}</h3>
        <PaginatedDiff
          key={`${messageId}:${selected}`}
          immutable={false}
          identity={`${messageId}:${selected}`}
          read={async (offset) => {
            ownedRemote(target);
            return devices.requestToDevice<DiffPage>(target.deviceId, "get_message_diff", {
              sessionId: target.remoteSessionId,
              messageId,
              path: selected,
              offset,
            });
          }}
        />
      </div>
    );
  return (
    <section
      className="collaboration-change-list"
      aria-label={translate("远端现场变更清单", "Remote Field Change List")}
    >
      <p className="collaboration-reading-note">
        {translate(
          "变更来自所选消息的已记录文件。读取 Diff 时核对实际工作目录，尚未绑定不可变交付版本。",
          "Changes from recorded files selected. When reading Diff, verify the actual working directory, and cannot be bound to immutable deliveries if not.",
        )}
      </p>
      <ReadError error={error} retry={() => void read(retryOffset.current)} busy={busy} />
      {changes.map((change) => (
        <Button
          className="collaboration-change-row"
          key={change.path}
          onClick={() => setFile(change.path)}
        >
          <FileText size={15} />
          <span>{change.path}</span>
          {change.additions !== undefined && <small>+{change.additions}</small>}
          {change.deletions !== undefined && <small>−{change.deletions}</small>}
        </Button>
      ))}
      {busy && !changes.length && (
        <p className="collaboration-reading-note" role="status">
          {translate("正在读取变更清单…", "Reading Change List...")}
        </p>
      )}
      {!busy && !changes.length && !error && (
        <Empty
          size="compact"
          image={false}
          title={translate(
            "此消息没有已登记的变更",
            "There are no registered changes to this message.",
          )}
        />
      )}
      {next !== null && changes.length > 0 && (
        <Button className="secondary" loading={busy} onClick={() => void read(next)}>
          {translate("读取更多文件", "Read More Files")}
        </Button>
      )}
    </section>
  );
}
