import { getUiLocale, uiText, useUiLocale } from "@lumo/ui/locale";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Empty, ErrorState, SearchInput, message, useMotion } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { Pipeline } from "@lumo/team-view/Pipeline";
import { ResourceDeliveries } from "@lumo/team-view/ResourceDeliveries";
import { durationLabel, timeLabel } from "@lumo/team-view/pipeline";
import { labels, timelineFor } from "@lumo/team-view/model";
import {
  executionIsolationLabel,
  executionVerificationStatus,
  type ExecutionSite,
} from "@lumo/protocol/execution-site";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock3,
  FilePenLine,
  FileText,
  GitBranch,
  Link2,
  Loader2,
  Monitor,
  Network,
  Package,
  Pause,
  RefreshCw,
  ShieldCheck,
  Square,
  Terminal,
  Users,
  Workflow,
  X,
} from "lucide-react";
import {
  canOfferRecovery,
  connectionLabels,
  taskPresentation,
  taskStatusLabels,
  workspaceView,
} from "./model.ts";
import { DeckResizeHandle } from "./DeckResizeHandle.tsx";

type View = "roles" | "devices" | "handoffs";
type DetailTab = "record" | "artifacts" | "environment";
type Selection = { taskId: string; attemptId?: string } | null;
type Preference = {
  view: View;
  query: string;
  filter: string;
  relation: boolean;
  selection: Selection;
  detailTab: DetailTab;
  scroll: number;
};
const defaults = (): Preference => ({
  view: "roles",
  query: "",
  filter: "all",
  relation: false,
  selection: null,
  detailTab: "record",
  scroll: 0,
});
const preferences = new Map<string, Preference>();
const detailLabels = {
  get record() {
    return uiText("成果与记录", "Results and history");
  },
  get artifacts() {
    return uiText("变更与产物", "Changes and artifacts");
  },
  get environment() {
    return uiText("环境与会话", "Environment and session");
  },
};
const asKey = (value: any) => (value === undefined || value === null ? "" : String(value));
const actionTitles: Record<string, string> = {
  get focus() {
    return uiText("前往处理", "Open to respond");
  },
  get supplement() {
    return uiText("补充要求", "Add instructions");
  },
  get reconcile() {
    return uiText("核对任务", "Review task");
  },
  get "source-session"() {
    return uiText("回到这次执行", "Return to this execution");
  },
  get changes() {
    return uiText("查看变更", "View changes");
  },
  get artifact() {
    return uiText("打开成果", "Open deliverable");
  },
  get "manage-role"() {
    return uiText("管理角色", "Manage role");
  },
};
const phaseLabels: Record<string, string> = {
  get plan() {
    return uiText("规划", "Planning");
  },
  get work() {
    return uiText("执行", "Execution");
  },
  get coordinate() {
    return uiText("调度", "Coordination");
  },
  get review() {
    return uiText("复核", "Review");
  },
  get deliver() {
    return uiText("交付", "Delivery");
  },
};

function Status({ task }: { task: any }) {
  const Icon =
    task.state === "completed"
      ? CheckCircle2
      : ["error", "failed", "uncertain", "approval", "waiting"].includes(task.state)
        ? AlertCircle
        : ["cancelled", "stopped", "superseded"].includes(task.state)
          ? Square
          : task.state === "paused"
            ? Pause
            : ["running", "retrying", "dispatching", "preparing", "stopping"].includes(task.state)
              ? Activity
              : Clock3;
  return (
    <span className={`task-status status-${task.state}`} title={task.detail}>
      <Icon size={13} aria-hidden="true" />
      {task.label}
    </span>
  );
}

function Tabs({
  value,
  options,
  onChange,
  label,
  testPrefix,
}: {
  value: string;
  options: { id: string; label: string; count?: number; icon?: any }[];
  onChange: (id: string) => void;
  label: string;
  testPrefix?: string;
}) {
  return (
    <div
      className="console-tabs"
      role="tablist"
      aria-label={label}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const focused = (event.target as HTMLElement).closest('[role="tab"]');
        const index = Math.max(
          0,
          options.findIndex((option) =>
            focused ? focused.id === `${testPrefix}-${option.id}` : option.id === value,
          ),
        );
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? options.length - 1
              : (index + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
        event.preventDefault();
        onChange(options[next].id);
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}
    >
      {options.map(({ id, label: text, count, icon: Icon }) => (
        <Button
          key={id}
          id={`${testPrefix}-${id}`}
          data-testid={`${testPrefix}-${id}`}
          role="tab"
          tabIndex={value === id ? 0 : -1}
          aria-selected={value === id}
          aria-controls={`${testPrefix}-panel-${id}`}
          className={value === id ? "selected" : ""}
          onClick={() => onChange(id)}
        >
          {Icon && <Icon size={14} aria-hidden="true" />}
          <span>{text}</span>
          {count !== undefined && <small>{count}</small>}
        </Button>
      ))}
    </div>
  );
}

function ActionButton({
  action,
  target = {},
  execute,
  capabilities,
  busy,
  children,
  className = "",
  ...props
}: any) {
  if (!capabilities.has(action)) return null;
  const identity = [action, target.taskId, target.attemptId, target.requestId, target.path].join(
    ":",
  );
  return (
    <Button
      type="button"
      className={`text-button ${className}`}
      data-testid={`action-${action}`}
      disabled={Boolean(busy)}
      loading={busy === identity}
      onClick={() => execute(action, target)}
      {...props}
    >
      {children || actionTitles[action]}
    </Button>
  );
}

function TaskRow({ task, selected, onSelect, actionProps }: any) {
  const branch = task.attempt?.branch || task.branch;
  const latest = task.detail || task.message?.text?.trim().split(/\n/).filter(Boolean).at(-1);
  return (
    <article
      className={`task-row ${selected ? "is-selected" : ""}`}
      data-task-id={task.id}
      data-testid={`console-task-${task.id}`}
    >
      <Button
        type="button"
        className="task-open"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(task.id, task.attempt?.id)}
        aria-label={uiText("查看执行现场：{0}", "View workspace: {0}", task.title)}
      >
        <strong className="task-row-title" title={task.title}>
          {task.title}
        </strong>
        <span className="task-row-meta">
          <span title={task.deviceName}>
            <Monitor size={13} aria-hidden="true" />
            <span>{task.deviceName}</span>
          </span>
          <span>{phaseLabels[task.phase] || uiText("任务", "Task")}</span>
          {branch && (
            <span className="task-row-branch" title={branch}>
              <GitBranch size={13} aria-hidden="true" />
              <span>{branch}</span>
            </span>
          )}
          {task.timing?.elapsedMs !== undefined && (
            <span>
              <Clock3 size={13} aria-hidden="true" />
              {durationLabel(task.timing.elapsedMs)}
            </span>
          )}
        </span>
        {latest && (
          <span className="task-row-summary" title={latest}>
            {latest}
          </span>
        )}
      </Button>
      <div className="task-row-status">
        <Status task={task} />
      </div>
      <div className="task-row-actions">
        {task.canSupplement && (
          <ActionButton
            {...actionProps}
            action="supplement"
            className="icon-button"
            title={actionTitles.supplement}
            aria-label={actionTitles.supplement}
            target={{ taskId: task.id, attemptId: task.attempt?.id }}
          >
            <FilePenLine size={14} aria-hidden="true" />
          </ActionButton>
        )}
        <Button
          type="button"
          className="text-button task-workspace-button"
          title={uiText("查看现场", "View workspace")}
          onClick={() => onSelect(task.id, task.attempt?.id)}
        >
          <span>{uiText("查看现场", "View workspace")}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </Button>
      </div>
    </article>
  );
}

function TaskGroups({ groups, kind, selected, matches, onSelect, actionProps }: any) {
  const visible = groups
    .map((group) => ({ ...group, filtered: group.tasks.filter(matches) }))
    .filter((group) => group.filtered.length || (!group.tasks.length && matches.empty));
  if (!visible.length)
    return (
      <Empty
        size="compact"
        image={false}
        title={uiText("没有匹配的任务", "No matching tasks")}
        description={uiText(
          "试试其他关键词或切换任务状态。",
          "Change the search or task status filter.",
        )}
      />
    );
  return (
    <div className="task-groups">
      {visible.map((group) => {
        const running = group.tasks.filter((task) =>
          ["running", "retrying", "model_wait", "tool_wait", "checkpoint"].includes(task.state),
        ).length;
        const waiting = group.tasks.filter((task) =>
          ["pending", "approval", "waiting", "paused", "uncertain", "stopping"].includes(
            task.state,
          ),
        ).length;
        const complete = group.tasks.filter((task) => task.status === "completed").length;
        return (
          <section className="task-group" key={group.id} data-testid={`${kind}-group-${group.id}`}>
            <header className="group-heading">
              <span
                className={`group-avatar ${kind === "devices" ? "is-device" : ""}`}
                aria-hidden="true"
              >
                {kind === "devices" ? (
                  <Monitor size={17} />
                ) : (
                  group.name?.slice(0, 1) || <Users size={16} />
                )}
              </span>
              <div>
                <h2>
                  <span className="group-name" title={group.name}>
                    {group.name || uiText("未命名", "Untitled")}
                  </span>
                  {group.coordinator && (
                    <span className="quiet-tag">{uiText("总调度", "Coordinator")}</span>
                  )}
                </h2>
                <p>
                  {kind === "devices" ? (
                    <>
                      <span className={`connection-state ${group.status}`}>
                        <Circle size={7} fill="currentColor" aria-hidden="true" />
                        {connectionLabels[group.status] ||
                          uiText("状态未记录", "Status not recorded")}
                      </span>
                      {group.workspaceName && (
                        <span title={group.projectPath || group.workspaceName}>
                          {group.workspaceName}
                        </span>
                      )}
                    </>
                  ) : (
                    <span>
                      {running
                        ? uiText("{0} 项执行中", "Running: {0}", running)
                        : waiting
                          ? uiText("{0} 项等待中", "Waiting: {0}", waiting)
                          : complete === group.tasks.length && complete
                            ? uiText("本轮任务已结束", "This run has ended")
                            : uiText("按任务调度", "Assigned per task")}
                    </span>
                  )}
                </p>
              </div>
              <span className="group-completion">
                {complete} / {group.tasks.length} {uiText("项完成", "completed")}
              </span>
              {kind === "devices" && running > 0 && (
                <span className="group-occupancy">
                  {running} {uiText("项占用", "in use")}
                </span>
              )}
            </header>
            {group.filtered.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                selected={asKey(selected?.taskId) === asKey(task.id)}
                onSelect={onSelect}
                actionProps={actionProps}
              />
            ))}
            {!group.filtered.length && (
              <p className="section-empty">
                {uiText("本轮尚未分配任务", "No tasks assigned in this run")}
                {kind === "devices" && group.enabled
                  ? uiText("，已允许调度。", ", available for assignment.")
                  : "。"}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Handoffs({ items, model, query, onSelect }: any) {
  const filtered = items.filter(
    (handoff) =>
      !query ||
      [handoff.title, handoff.summary, model.roleById.get(asKey(handoff.fromRoleId))?.name]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()),
  );
  if (!filtered.length)
    return (
      <Empty
        size="compact"
        image={<Link2 size={25} />}
        title={
          query
            ? uiText("没有匹配的交接", "No matching handoffs")
            : uiText("尚未形成共享交接", "No shared handoffs yet")
        }
        description={
          query
            ? uiText("试试其他关键词。", "Try another search.")
            : uiText(
                "角色公开的结论、成果版本和实际交接关系会显示在这里。",
                "Shared conclusions, deliverable versions, and recorded handoffs will appear here.",
              )
        }
      />
    );
  return (
    <div className="handoff-list">
      {filtered.map((handoff) => {
        const recipients = (handoff.toTaskIds || []).map(
          (id) => model.taskById.get(asKey(id))?.title || id,
        );
        const consumed = handoff.consumedByTaskIds?.length > 0;
        const provided = handoff.providedToTaskIds?.length > 0;
        return (
          <article className="handoff-row" key={handoff.id} data-testid={`handoff-${handoff.id}`}>
            <div className="handoff-title">
              <Link2 size={15} />
              <strong>{handoff.title || uiText("公开交接", "Shared handoff")}</strong>
              <span className="quiet-tag">
                {consumed
                  ? uiText("已记录使用", "Use recorded")
                  : provided
                    ? uiText("已随任务提供", "Included with the task")
                    : uiText("可供引用", "Available to reference")}
              </span>
            </div>
            <p className="handoff-route">
              {model.roleById.get(asKey(handoff.fromRoleId))?.name ||
                handoff.task?.roleName ||
                uiText("来源角色未记录", "Source role not recorded")}
              {recipients.length > 0 && (
                <>
                  <ArrowRight size={12} />
                  <span>{recipients.join("、")}</span>
                </>
              )}
              {handoff.at !== undefined && <time>{timeLabel(handoff.at)}</time>}
            </p>
            <p className="handoff-summary" data-selectable="true">
              {handoff.summary ||
                uiText("公开结论尚未记录。", "A shared conclusion has yet to be recorded.")}
            </p>
            <div className="handoff-footer">
              <span>
                {handoff.artifactVersion
                  ? uiText("成果版本 {0}", "Deliverable version {0}", handoff.artifactVersion)
                  : uiText("成果版本未记录", "Deliverable version not recorded")}
                {handoff.partial && uiText(" · 阶段交接，尚未完成", " · Interim handoff")}
              </span>
              {handoff.task && (
                <Button className="text-button" onClick={() => onSelect(handoff.task.id)}>
                  {uiText("查看来源", "View source")}
                  <ChevronRight size={13} />
                </Button>
              )}
            </div>
            {handoff.contextSources?.length > 0 && (
              <details>
                <summary>{uiText("派发时的资料引用", "References at dispatch")}</summary>
                <p className="record-text">{handoff.contextSources.join("、")}</p>
              </details>
            )}
          </article>
        );
      })}
    </div>
  );
}

function AttentionSection({
  title,
  testId,
  kind,
  rows,
  previewCount,
}: {
  title: string;
  testId: string;
  kind: "input" | "recovery";
  rows: React.ReactNode[];
  previewCount: number;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return null;
  const Icon = kind === "input" ? AlertCircle : Activity;
  return (
    <section className={`attention attention-${kind}`} aria-label={title} data-testid={testId}>
      <div className="attention-heading">
        <Icon size={16} aria-hidden="true" />
        <h2>{title}</h2>
        <span className="attention-count">{rows.length}</span>
        {rows.length > previewCount && (
          <Button
            className="text-button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? uiText("收起", "Collapse") : uiText("查看全部", "View all")}
            <ChevronDown size={13} />
          </Button>
        )}
      </div>
      {expanded ? rows : rows.slice(0, previewCount)}
    </section>
  );
}

function Attention({ model, onSelect, actionProps }: any) {
  if (!model.requests.length && !model.recoveryRequests.length && !model.alerts.length) return null;
  const requestRow = (request) => {
    const metadata = [request.roleName, request.taskTitle, request.deviceName]
      .filter(Boolean)
      .join(" · ");
    const task = model.taskById.get(asKey(request.taskId));
    const canOpenAttempt =
      task &&
      (!request.attemptId ||
        task.attempts.some((item) => asKey(item.id) === asKey(request.attemptId)));
    const reconcile = request.kind === "reconcile";
    return (
      <div className="attention-row" key={request.id}>
        <div className="attention-copy">
          <strong>{request.title || uiText("需要处理", "Action required")}</strong>
          {metadata && (
            <p className="attention-meta" title={metadata}>
              {metadata}
            </p>
          )}
          {request.detail && <p className="attention-summary">{request.detail}</p>}
        </div>
        <div className="attention-actions">
          <ActionButton
            {...actionProps}
            className="attention-primary"
            action={reconcile ? "reconcile" : "focus"}
            target={{
              requestId: request.id,
              taskId: request.taskId,
              attemptId: request.attemptId,
            }}
          >
            {request.kind === "question" ? uiText("前往回答", "Open to answer") : undefined}
          </ActionButton>
          {canOpenAttempt && (
            <Button
              className="text-button attention-view"
              onClick={() => onSelect(request.taskId, request.attemptId)}
            >
              {uiText("查看执行", "View execution")}
            </Button>
          )}
        </div>
      </div>
    );
  };
  const alerts = model.alerts.map((alert) => (
    <div className="attention-row" key={alert.task.id}>
      <div className="attention-copy">
        <strong>
          {alert.label} · {model.taskById.get(asKey(alert.task.id))?.roleName}
        </strong>
        {alert.detail && <p className="attention-summary">{alert.detail}</p>}
      </div>
      <div className="attention-actions">
        <Button className="text-button attention-view" onClick={() => onSelect(alert.task.id)}>
          {uiText("查看现场", "View workspace")}
          <ChevronRight size={13} aria-hidden="true" />
        </Button>
      </div>
    </div>
  ));
  return (
    <div className="attention-stack">
      <AttentionSection
        title={uiText("需要我处理", "Needs my input")}
        testId="console-attention"
        kind="input"
        rows={model.requests.map(requestRow)}
        previewCount={3}
      />
      <AttentionSection
        title={uiText("执行异常与等待", "Execution issues and waits")}
        testId="console-execution-alerts"
        kind="recovery"
        rows={[...model.recoveryRequests.map(requestRow), ...alerts]}
        previewCount={1}
      />
    </div>
  );
}

function ExecutionEnvironment({
  site,
  deviceName,
  offline,
}: {
  site?: ExecutionSite;
  deviceName: string;
  offline: boolean;
}) {
  const verification = site?.verification;
  const date = verification && new Date(verification.at);
  const recordedTime = date && Number.isFinite(date.getTime()) ? date : undefined;
  const directoryLabel =
    site?.locationSource === "queue"
      ? uiText("派发工作目录", "Dispatch directory")
      : uiText("执行工作目录", "Run working directory");
  return (
    <details className="detail-execution-site" data-testid="console-execution-environment">
      <summary>
        <Monitor size={14} aria-hidden="true" />
        {uiText("执行环境", "Execution environment")}
        <ChevronRight size={14} aria-hidden="true" />
      </summary>
      <dl className="detail-facts">
        <dt>{uiText("执行电脑", "Execution computer")}</dt>
        <dd>{deviceName}</dd>
        <dt>{directoryLabel}</dt>
        <dd>
          {site?.directory ? (
            <code dir="ltr">{site.directory}</code>
          ) : (
            uiText("目录未记录", "Directory not recorded")
          )}
        </dd>
        {!!site?.additionalDirectories?.length && (
          <>
            <dt>{uiText("附加目录", "Additional directories")}</dt>
            <dd>
              {site.additionalDirectories.map((path, index) => (
                <code key={`${index}:${path}`} dir="ltr">
                  {path}
                </code>
              ))}
            </dd>
          </>
        )}
        <dt>{uiText("隔离方式", "Isolation")}</dt>
        <dd>{executionIsolationLabel(site?.isolation || "unknown", uiText)}</dd>
        <dt>
          {offline
            ? uiText("上次宿主核验", "Last known host verification")
            : uiText("最近宿主核验", "Latest host verification")}
        </dt>
        <dd className="site-verification-value">
          {verification && recordedTime ? (
            <>
              <span>
                {verification.status === "not-started"
                  ? uiText("宿主未启动本轮执行", "Host skipped this attempt")
                  : executionVerificationStatus(verification.status, uiText)}
              </span>
              <time dateTime={recordedTime.toISOString()}>
                {new Intl.DateTimeFormat(getUiLocale(), {
                  dateStyle: "medium",
                  timeStyle: "medium",
                }).format(recordedTime)}
              </time>
            </>
          ) : (
            uiText("暂无宿主核验记录", "No host verification recorded")
          )}
        </dd>
      </dl>
    </details>
  );
}

function TaskDetails({
  task,
  selectedAttempt,
  tab,
  onTab,
  onAttempt,
  onBack,
  model,
  actionProps,
}: any) {
  const attempt =
    task.attempts.find((item) => asKey(item.id) === asKey(selectedAttempt)) || task.attempt;
  const historical = Boolean(
    attempt && task.attempt && asKey(attempt.id) !== asKey(task.attempt.id),
  );
  const selectedMessage = historical
    ? model.messages
        .filter(
          (item) =>
            asKey(item.taskId) === asKey(task.id) && asKey(item.attemptId) === asKey(attempt.id),
        )
        .at(-1)
    : task.message;
  const shown = historical
    ? {
        ...task,
        attempt,
        message: selectedMessage,
        ...taskPresentation({
          ...task,
          status: attempt.status,
          attempt,
          message: selectedMessage,
          decision: undefined,
        }),
      }
    : task;
  const artifacts = historical ? attempt.artifacts || [] : task.artifacts;
  const deviceId = attempt?.deviceId || task.deviceId;
  const device =
    model.deviceGroups.find((item) => item.id === deviceId) ||
    (deviceId === task.deviceId ? task.device : undefined);
  const target = {
    taskId: task.id,
    attemptId: attempt?.id,
    deviceId,
    sessionId: attempt?.sessionId,
  };
  const canOpenSource =
    (!historical || model.exactExecutionNavigation) &&
    (target.deviceId === "local" ? attempt?.id || selectedMessage?.id : target.sessionId);
  const relevantChecks = historical
    ? []
    : model.requirements.filter((requirement) =>
        requirement.taskIds?.some((id) => asKey(id) === asKey(task.id)),
      );
  const roleName = historical
    ? selectedMessage?.name ||
      model.roleById.get(asKey(attempt.roleId))?.name ||
      uiText("未记录角色", "Role not recorded")
    : task.roleName;
  const deviceName =
    attempt?.deviceName ||
    device?.name ||
    (deviceId === task.deviceId ? task.deviceName : uiText("电脑未记录", "Computer not recorded"));
  const site = attempt?.executionSite;
  const offline = deviceId !== "local" && device?.status === "offline";
  const stopStatus = attempt?.stopStatus;
  const environmentWarnings = [
    offline && uiText("执行电脑离线", "Host offline"),
    stopStatus === "requested" && executionVerificationStatus("stopping", uiText),
    stopStatus === "uncertain" && executionVerificationStatus("stop-unconfirmed", uiText),
  ].filter(Boolean);
  return (
    <section
      className="task-detail"
      data-testid="console-detail"
      aria-label={uiText("任务执行现场", "Task workspace")}
    >
      <header className="detail-heading">
        <Button
          className="text-button detail-back"
          onClick={onBack}
          aria-label={uiText("返回协作列表", "Back to collaboration list")}
        >
          <ArrowLeft size={14} />
          {uiText("返回", "Back")}
        </Button>
        <span className="detail-location">{uiText("执行现场", "Workspace")}</span>
        {historical && (
          <span className="detail-history-label">{uiText("历史执行", "Past run")}</span>
        )}
        <Button
          className="icon-button detail-close"
          aria-label={uiText("关闭执行现场", "Close workspace")}
          onClick={onBack}
        >
          <X size={15} />
        </Button>
      </header>
      <div className="detail-identity">
        <h2 tabIndex={-1} data-selectable="true">
          {task.title}
        </h2>
        <div className="detail-meta">
          <span className="detail-role" title={roleName}>
            {roleName}
          </span>
          <Status task={shown} />
        </div>
        {task.attempts.length > 1 && (
          <Select
            className="detail-attempt-trigger"
            classes={{ menu: "detail-attempt-menu" }}
            label={uiText("查看执行尝试", "View execution attempt")}
            value={asKey(attempt?.id)}
            options={task.attempts.map((item, index) => ({
              value: asKey(item.id),
              label: uiText("第 {0} 次执行", "Attempt {0}", index + 1),
              description: [
                asKey(item.id) === asKey(task.attempt?.id)
                  ? uiText("当前执行", "Current run")
                  : uiText("历史执行", "Past run"),
                item.deviceName ||
                  model.deviceGroups.find((device) => device.id === item.deviceId)?.name,
                item.executionSite?.directory,
              ]
                .filter(Boolean)
                .join(" · "),
            }))}
            onValueChange={onAttempt}
          />
        )}
        <ExecutionEnvironment
          key={`${asKey(task.id)}:${asKey(attempt?.id)}`}
          site={site}
          deviceName={deviceName}
          offline={offline}
        />
        {environmentWarnings.length > 0 && (
          <p className="site-verification-notice" role="status">
            <AlertCircle size={13} aria-hidden="true" />
            <span>{environmentWarnings.join(" · ")}</span>
          </p>
        )}
        <div className="detail-actions">
          {!historical && task.canSupplement && (
            <ActionButton {...actionProps} action="supplement" target={target} />
          )}
          {canOfferRecovery(task, attempt, historical) && (
            <ActionButton {...actionProps} action="reconcile" target={target}>
              {uiText("核对与接续", "Review and continue")}
            </ActionButton>
          )}
          {canOpenSource && (
            <ActionButton
              {...actionProps}
              action="source-session"
              target={target}
              className="detail-source-action"
            >
              <span>{actionTitles["source-session"]}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </ActionButton>
          )}
          {model.roleGroups.some(
            (role) => asKey(role.id) === asKey(task.roleId) && role.manageable,
          ) && <ActionButton {...actionProps} action="manage-role" target={target} />}
        </div>
      </div>
      <Tabs
        value={tab}
        label={uiText("执行现场内容", "Workspace section")}
        testPrefix="detail-tab"
        options={Object.entries(detailLabels).map(([id, label]) => ({ id, label }))}
        onChange={onTab}
      />
      <div
        className="detail-panel"
        role="tabpanel"
        id={`detail-tab-panel-${tab}`}
        aria-labelledby={`detail-tab-${tab}`}
        tabIndex={0}
      >
        {tab === "record" && (
          <>
            {shown.detail && (
              <section className="detail-section">
                <h3>{uiText("当前情况", "Current state")}</h3>
                <p data-selectable="true">{shown.detail}</p>
              </section>
            )}
            <section className="detail-section">
              <h3>{uiText("任务要求", "Task instructions")}</h3>
              <p className="record-text" data-selectable="true">
                {task.instruction ||
                  uiText(
                    "任务详细要求未包含在当前记录中。",
                    "The current record has no detailed task instructions.",
                  )}
              </p>
            </section>
            <section className="detail-section">
              <h3>{uiText("公开执行输出", "Shared execution output")}</h3>
              {selectedMessage?.text ? (
                <pre className="record-text" data-selectable="true">
                  {selectedMessage.text}
                </pre>
              ) : (
                <p className="muted">
                  {historical
                    ? uiText(
                        "本次历史执行的公开输出未包含在当前记录中。",
                        "The current record has no shared output for this past run.",
                      )
                    : uiText(
                        "尚未收到公开输出，后续进展会在这里显示。",
                        "Shared output will appear here as the run progresses.",
                      )}
                </p>
              )}
            </section>
            {relevantChecks.length > 0 && (
              <section className="detail-section">
                <h3>{uiText("验收证据", "Acceptance evidence")}</h3>
                {relevantChecks.map((requirement) => {
                  const check = model.checks.find((item) => item.requirementId === requirement.id);
                  return (
                    <div className="check-row" key={requirement.id}>
                      <ShieldCheck size={14} />
                      <div>
                        <strong>{requirement.description}</strong>
                        <p>
                          {check
                            ? `${check.passed ? uiText("通过", "Passed") : uiText("需修正", "Changes needed")} · ${check.evidence}`
                            : uiText("尚未形成复核证据", "No review evidence yet")}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
            <section className="detail-section">
              <h3>{uiText("任务资料来源", "Task sources")}</h3>
              <p className="record-text" data-selectable="true">
                {(attempt?.contextSources || task.contextSources)?.join("、") ||
                  uiText("派发资料来源尚未记录。", "Dispatch references have yet to be recorded.")}
              </p>
            </section>
            {!!selectedMessage?.tools?.length && (
              <details className="detail-section">
                <summary>
                  {uiText("工具记录 ·", "Tool activity ·")} {selectedMessage.tools.length}{" "}
                  {uiText("项", "items")}
                </summary>
                <ul className="tool-records">
                  {selectedMessage.tools.map((tool) => (
                    <li key={tool.id}>
                      <Terminal size={12} />
                      <span>{tool.name}</span>
                      <small>
                        {labels[tool.status] ||
                          tool.status ||
                          uiText("状态未记录", "Status not recorded")}
                      </small>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <section className="detail-section">
              <h3>{uiText("执行时间", "Execution time")}</h3>
              <dl className="detail-facts">
                <dt>{uiText("开始", "Start")}</dt>
                <dd>
                  {timeLabel(
                    attempt?.startedAt ?? (!historical ? task.timing?.startedAt : undefined),
                  )}
                </dd>
                <dt>{uiText("结束", "End")}</dt>
                <dd>
                  {timeLabel(attempt?.endedAt ?? (!historical ? task.timing?.endedAt : undefined))}
                </dd>
                {!historical && (
                  <>
                    <dt>{uiText("累计执行", "Total run time")}</dt>
                    <dd>{durationLabel(task.timing?.elapsedMs)}</dd>
                  </>
                )}
              </dl>
            </section>
          </>
        )}
        {tab === "artifacts" && (
          <>
            <section className="detail-section">
              <h3>{uiText("代码与文件变更", "Code and file changes")}</h3>
              <p className="muted">
                {uiText(
                  "现场变更反映读取时的工作目录；已交付成果以其记录的版本为准。",
                  "Workspace changes reflect the files at the time of inspection. Delivered results use their recorded versions.",
                )}
              </p>
              <ActionButton {...actionProps} action="changes" target={target}>
                <GitBranch size={13} />
                {uiText("查看本次变更", "View changes for this run")}
              </ActionButton>
            </section>
            <section className="detail-section">
              <h3>
                {uiText("文件成果", "File deliverables")}
                {artifacts.length > 0 && <small>{artifacts.length}</small>}
              </h3>
              {artifacts.map((artifact, index) => (
                <article className="artifact-row" key={`${artifact.path || artifact.id}:${index}`}>
                  <FileText size={15} />
                  <div>
                    <strong>
                      {artifact.title || artifact.path || uiText("文件成果", "File deliverables")}
                    </strong>
                    {artifact.path && <code data-selectable="true">{artifact.path}</code>}
                    {artifact.summary && <p data-selectable="true">{artifact.summary}</p>}
                    <span className="muted">
                      {artifact.version
                        ? uiText("交付版本 {0}", "Delivery version {0}", artifact.version)
                        : uiText("版本未记录", "Version not recorded")}
                      {artifact.availability ? ` · ${artifact.availability}` : ""}
                    </span>
                    {(artifact.path || artifact.key) && (
                      <ActionButton
                        {...actionProps}
                        action="artifact"
                        target={{
                          ...target,
                          path: artifact.path,
                          artifactId: artifact.id,
                          key: artifact.key,
                        }}
                      />
                    )}
                  </div>
                </article>
              ))}
              {!artifacts.length && (
                <p className="muted">
                  {historical
                    ? uiText(
                        "当前记录没有包含本次历史执行的成果。",
                        "The current record has no deliverables for this past run.",
                      )
                    : uiText("尚未登记文件成果。", "No file deliverables recorded yet.")}
                </p>
              )}
            </section>
            {!historical && <ResourceDeliveries resources={task.resources} />}
          </>
        )}
        {tab === "environment" && (
          <>
            <section className="detail-section">
              <h3>{uiText("执行位置", "Execution location")}</h3>
              <dl className="detail-facts">
                <dt>{uiText("连接", "Connection")}</dt>
                <dd>
                  {connectionLabels[device?.status] ||
                    (deviceId === "local"
                      ? uiText("本机", "Local computer")
                      : uiText("尚未核实", "Unverified"))}
                </dd>
                <dt>{uiText("项目", "Project")}</dt>
                <dd>
                  {attempt?.workspaceName ||
                    device?.workspaceName ||
                    uiText("未记录", "Not recorded")}
                </dd>
                <dt>{uiText("分支", "Branch")}</dt>
                <dd>{attempt?.branch || uiText("未记录", "Not recorded")}</dd>
                <dt>{uiText("输入基线", "Input baseline")}</dt>
                <dd>{attempt?.baseRevision || uiText("未记录", "Not recorded")}</dd>
              </dl>
            </section>
            <section className="detail-section">
              <h3>{uiText("实际运行配置", "Execution configuration used")}</h3>
              <dl className="detail-facts">
                <dt>{uiText("执行器", "Executor")}</dt>
                <dd>
                  {attempt?.agentName || attempt?.agentId || uiText("未记录", "Not recorded")}
                </dd>
                <dt>{uiText("模型", "Model")}</dt>
                <dd>
                  {attempt?.model ||
                    selectedMessage?.configuration?.model ||
                    uiText("尚未返回", "Awaiting response")}
                </dd>
                <dt>{uiText("思考深度", "Reasoning effort")}</dt>
                <dd>
                  {attempt?.reasoningEffort ||
                    selectedMessage?.configuration?.reasoningEffort ||
                    uiText("未记录", "Not recorded")}
                </dd>
                <dt>{uiText("角色配置版本", "Role configuration version")}</dt>
                <dd>
                  {attempt?.roleVersion ||
                    selectedMessage?.roleExecution?.configurationVersion ||
                    uiText("未记录", "Not recorded")}
                </dd>
                {selectedMessage?.roleExecution && (
                  <>
                    <dt>{uiText("远端派发范围", "Remote dispatch scope")}</dt>
                    <dd>
                      {selectedMessage.roleExecution.allowedDeviceIds === undefined
                        ? uiText("沿用会话授权", "Inherit session authorization")
                        : uiText(
                            "固定允许 {0} 台电脑",
                            "Allow {0} selected computers",
                            selectedMessage.roleExecution.allowedDeviceIds.length,
                          )}
                    </dd>
                    <dt>{uiText("执行偏好", "Execution preference")}</dt>
                    <dd>
                      {selectedMessage.roleExecution.preferredDeviceId === "local"
                        ? uiText("优先本机", "Prefer local computer")
                        : selectedMessage.roleExecution.preferredDeviceId
                          ? model.deviceGroups.find(
                              (device) =>
                                device.id === selectedMessage.roleExecution.preferredDeviceId,
                            )?.name || uiText("指定协作电脑", "Choose a paired computer")
                          : uiText("按任务选择", "Select per task")}
                    </dd>
                  </>
                )}
                <dt>{uiText("接纳情况", "Acceptance status")}</dt>
                <dd>
                  {taskStatusLabels[attempt?.acceptanceStatus] ||
                    (attempt?.acceptanceStatus
                      ? uiText("状态待核实", "Awaiting verification")
                      : uiText("未记录", "Not recorded"))}
                </dd>
              </dl>
            </section>
            <details className="detail-section">
              <summary>{uiText("关联记录标识", "Linked record IDs")}</summary>
              <dl className="detail-facts">
                <dt>{uiText("任务", "Task")}</dt>
                <dd>{task.id}</dd>
                <dt>{uiText("本次执行", "Current attempt")}</dt>
                <dd>{attempt?.id || uiText("旧记录未提供", "Unavailable in this older record")}</dd>
                <dt>{uiText("来源执行", "Source attempt")}</dt>
                <dd>{attempt?.sourceAttemptId || uiText("无", "None")}</dd>
                <dt>{uiText("源会话", "Source session")}</dt>
                <dd>{attempt?.sessionId || uiText("未记录", "Not recorded")}</dd>
              </dl>
            </details>
          </>
        )}
      </div>
    </section>
  );
}

function RuntimeDeck({ data, model, onSelect }: any) {
  const [mode, setMode] = useState("");
  const locale = useUiLocale();
  const events = useMemo(() => timelineFor(data), [data, locale]);
  return (
    <section
      className={`runtime-deck ${mode ? "is-expanded" : ""}`}
      aria-label={uiText("协作记录与交付", "Collaboration history and deliverables")}
    >
      {mode && <DeckResizeHandle />}
      <div className="deck-toolbar">
        <div
          role="group"
          aria-label={uiText("查看执行记录或交付", "View execution records or deliverables")}
        >
          <Button
            className={mode === "logs" ? "selected" : ""}
            aria-expanded={mode === "logs"}
            onClick={() => setMode(mode === "logs" ? "" : "logs")}
          >
            <Terminal size={13} />
            {uiText("执行记录", "Execution records")}
            <small>{events.length}</small>
          </Button>
          <Button
            className={mode === "results" ? "selected" : ""}
            aria-expanded={mode === "results"}
            onClick={() => setMode(mode === "results" ? "" : "results")}
          >
            <Package size={13} />
            {uiText("交付成果", "Deliverables")}
            <small>{(data.run?.artifacts || []).length + (data.resources || []).length}</small>
          </Button>
        </div>
        {mode && (
          <Button
            className="icon-button"
            aria-label={uiText("收起执行记录", "Collapse execution records")}
            onClick={() => setMode("")}
          >
            <ChevronDown size={14} />
          </Button>
        )}
      </div>
      {mode && (
        <div className="deck-content" id="runtime-deck-content">
          {mode === "logs" ? (
            <div className="event-list">
              {events
                .slice(-80)
                .reverse()
                .map((event) => (
                  <Button
                    className="event-row"
                    key={event.id}
                    disabled={!model.taskById.has(asKey(event.taskId))}
                    onClick={() => onSelect(event.taskId)}
                  >
                    <time>{timeLabel(event.at)}</time>
                    <span className="event-state">
                      {labels[event.status] || uiText("交流", "Messages")}
                    </span>
                    <span>
                      {model.roleById.get(asKey(event.roleId))?.name ||
                        uiText("调度记录", "Dispatch history")}
                    </span>
                    <strong>{event.title}</strong>
                    <ChevronRight size={12} />
                  </Button>
                ))}
              {!events.length && (
                <p className="section-empty">
                  {uiText("尚未记录任务事件。", "No task events recorded yet.")}
                </p>
              )}
            </div>
          ) : (
            <div className="delivery-list">
              <ResourceDeliveries resources={data.resources || []} />
              {model.requirements.map((requirement) => {
                const check = model.checks.find((item) => item.requirementId === requirement.id);
                return (
                  <article className="check-row" key={requirement.id}>
                    <ShieldCheck size={15} />
                    <div>
                      <strong>{requirement.description}</strong>
                      <p>
                        {check
                          ? `${check.passed ? uiText("通过", "Passed") : uiText("需修正", "Changes needed")} · ${check.evidence}`
                          : uiText("等待复核证据", "Waiting for review evidence")}
                      </p>
                    </div>
                  </article>
                );
              })}
              {(data.run?.artifacts || []).map((artifact, index) => (
                <article className="artifact-row" key={index}>
                  <FileText size={15} />
                  <div>
                    <strong>{artifact.title}</strong>
                    <code data-selectable="true">{artifact.path}</code>
                    <p>{artifact.summary}</p>
                  </div>
                </article>
              ))}
              {!model.requirements.length &&
                !data.run?.artifacts?.length &&
                !data.resources?.length && (
                  <p className="section-empty">
                    {uiText("尚未登记交付成果。", "No deliverables registered yet.")}
                  </p>
                )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function App() {
  const locale = useUiLocale();
  const [data, setData] = useState<any>(undefined);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [clock, setClock] = useState(Date.now);
  const [visible, setVisible] = useState(!document.hidden);
  const [preference, setPreference] = useState<Preference>(defaults);
  const [busy, setBusy] = useState("");
  const [showBrief, setShowBrief] = useState(false);
  const scrolling = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const currentSession = useRef("");
  const preferenceRef = useRef(preference);
  const actionPending = useRef(false);
  const refreshRef = useRef<() => void>(() => {});
  const motion = useMotion() && visible;
  preferenceRef.current = {
    ...preference,
    scroll: scrolling.current?.scrollTop ?? preference.scroll,
  };
  const patch = (next: Partial<Preference>) => setPreference((old) => ({ ...old, ...next }));
  useEffect(() => {
    let disposed = false,
      pending = false,
      again = false;
    const refresh = async () => {
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      setRefreshing(true);
      try {
        const value = await lumo.invoke("collaboration.snapshot");
        if (disposed) return;
        const session = value?.session?.id || "";
        if (session !== currentSession.current) {
          if (currentSession.current)
            preferences.set(currentSession.current, preferenceRef.current);
          currentSession.current = session;
          setPreference(preferences.get(session) || defaults());
          setShowBrief(false);
        }
        setData(value);
        setClock(Date.now());
        setError("");
      } catch (error) {
        if (!disposed) setError(error.message || String(error));
      } finally {
        pending = false;
        if (!disposed) {
          setLoading(false);
          setRefreshing(false);
          if (again) {
            again = false;
            void refresh();
          }
        }
      }
    };
    refreshRef.current = refresh;
    void refresh();
    const off = lumo.on("collaboration.changed", refresh);
    const context = lumo.on("context.changed", refresh);
    const focus = lumo.on("collaboration.focus", (target) => {
      if (target?.taskId)
        setPreference((old) => ({
          ...old,
          relation: false,
          selection: { taskId: asKey(target.taskId), attemptId: target.attemptId },
        }));
    });
    const surface = lumo.on("surface.changed", (event) =>
      setVisible(Boolean(event.visible) && !document.hidden),
    );
    const visibility = () =>
      setVisible(!document.hidden && document.documentElement.dataset.surface !== "hidden");
    document.addEventListener("visibilitychange", visibility);
    return () => {
      disposed = true;
      off();
      context();
      focus();
      surface();
      document.removeEventListener("visibilitychange", visibility);
      if (currentSession.current) preferences.set(currentSession.current, preferenceRef.current);
    };
  }, []);
  useEffect(() => {
    if (!visible || data?.run?.status !== "active") return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [data?.run?.status, visible]);
  const model = useMemo(() => workspaceView(data, clock), [data, clock, locale]);
  const task = model.taskById.get(asKey(preference.selection?.taskId));
  const missingAttempt =
    task &&
    preference.selection?.attemptId &&
    !task.attempts.some((item) => asKey(item.id) === asKey(preference.selection.attemptId));
  const select = useCallback((taskId: string, attemptId?: string) => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPreference((old) => ({
      ...old,
      scroll: scrolling.current?.scrollTop ?? old.scroll,
      relation: false,
      selection: { taskId: asKey(taskId), attemptId },
      detailTab: "record",
    }));
  }, []);
  const closeDetail = () => {
    const oldId = preference.selection?.taskId;
    patch({ selection: null });
    requestAnimationFrame(() => {
      if (scrolling.current) scrolling.current.scrollTop = preference.scroll;
      if (returnFocus.current?.isConnected && returnFocus.current.getClientRects().length)
        returnFocus.current.focus({ preventScroll: true });
      else
        scrolling.current
          ?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(asKey(oldId))}"] .task-open`)
          ?.focus({ preventScroll: true });
    });
  };
  useLayoutEffect(() => {
    if (scrolling.current && !preference.selection) scrolling.current.scrollTop = preference.scroll;
  }, [data?.session?.id, preference.view, Boolean(preference.selection)]);
  useEffect(() => {
    if (!preference.selection) return;
    const frame = requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(".detail-identity h2")?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [preference.selection?.taskId]);
  useEffect(() => {
    if (!preference.selection) return;
    const escape = (event) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector('[role="listbox"]')
      ) {
        event.preventDefault();
        closeDetail();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [preference.selection]);
  const execute = async (action: string, target: any) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy([action, target.taskId, target.attemptId, target.requestId, target.path].join(":"));
    try {
      await lumo.invoke("collaboration.action", { action, ...target });
    } catch (error) {
      message(error.message || String(error), "error");
    } finally {
      actionPending.current = false;
      setBusy("");
    }
  };
  const actionProps = { execute, capabilities: model.capabilities, busy };
  const matches: any = (task) => {
    const query = preference.query.trim().toLocaleLowerCase();
    if (
      query &&
      ![task.title, task.roleName, task.deviceName, task.detail, task.attempt?.branch]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query)
    )
      return false;
    return (
      preference.filter === "all" ||
      (preference.filter === "running"
        ? task.status === "running"
        : preference.filter === "completed"
          ? task.status === "completed"
          : preference.filter === "attention"
            ? [
                "error",
                "failed",
                "uncertain",
                "approval",
                "waiting",
                "retrying",
                "stopping",
              ].includes(task.state)
            : task.status === "pending")
    );
  };
  matches.empty = !preference.query && preference.filter === "all";
  if (loading && data === undefined)
    return (
      <main className="console console-initial" data-testid="console-loading">
        <Loader2 size={22} aria-hidden="true" />
        <p role="status">{uiText("正在读取协作记录…", "Loading collaboration records…")}</p>
      </main>
    );
  if (!data)
    return (
      <main className="console console-initial" data-testid="console-empty">
        {error ? (
          <ErrorState
            error={error}
            title={uiText("暂时无法读取协作记录", "Could not load collaboration records")}
          >
            <Button className="secondary" loading={refreshing} onClick={() => refreshRef.current()}>
              <RefreshCw size={14} />
              {uiText("重新读取", "Reload")}
            </Button>
          </ErrorState>
        ) : (
          <Empty
            image={<Users size={28} />}
            title={uiText("当前会话还没有协作任务", "No collaboration tasks in this session yet")}
            description={uiText(
              "在原输入框交代目标、指派角色或电脑，实际分工与结果会显示在这里。",
              "Describe the goal and assign roles or computers in the session composer. Assignments and results will appear here.",
            )}
          />
        )}
      </main>
    );
  return (
    <main
      className={`console${preference.selection ? " has-detail" : ""}`}
      data-testid="team-console"
    >
      <header className="console-header">
        <div className="console-title">
          <Workflow size={17} />
          <h1>{uiText("团队执行台", "Team Console")}</h1>
          <span className="run-label">{model.summary.phase}</span>
          <Button
            className="icon-button"
            loading={refreshing}
            aria-label={uiText("刷新协作记录", "Refresh collaboration records")}
            title={uiText("刷新协作记录", "Refresh collaboration records")}
            onClick={() => refreshRef.current()}
          >
            <RefreshCw size={14} />
          </Button>
        </div>
        <p className="mission-title" title={data.session.name}>
          {data.session.name}
        </p>
        <div className="console-overview">
          <span>
            {model.running} {uiText("项执行中", "running")}
          </span>
          <span>
            {uiText("已知任务", "known tasks")} {model.completed} / {model.activeTasks.length}
          </span>
          <span>
            {uiText("历时", "elapsed")} {durationLabel(model.summary.elapsedMs)}
          </span>
          {data.run?.planning?.brief && (
            <Button
              className="text-button"
              aria-expanded={showBrief}
              onClick={() => setShowBrief(!showBrief)}
            >
              {uiText("任务简报", "Task brief")}
              <ChevronDown size={12} />
            </Button>
          )}
        </div>
        {showBrief && (
          <div className="mission-brief">
            <p data-selectable="true">{data.run.planning.brief}</p>
            {data.run.planning.reason && (
              <details>
                <summary>{uiText("为什么这样分工", "Assignment rationale")}</summary>
                <p data-selectable="true">{data.run.planning.reason}</p>
              </details>
            )}
          </div>
        )}
        {error && (
          <div className="refresh-error" role="status">
            <AlertCircle size={14} />
            <span>
              {uiText(
                "更新失败，保留已读取的记录。",
                "Update failed. Showing previously loaded records.",
              )}
            </span>
            <Button className="text-button" onClick={() => refreshRef.current()}>
              {uiText("重试", "Retry")}
            </Button>
            <details>
              <summary>{uiText("详情", "Details")}</summary>
              <p>{error}</p>
            </details>
          </div>
        )}
      </header>
      <div className="console-body">
        <section
          className="console-list-pane"
          aria-label={uiText("协作任务列表", "Collaboration task list")}
        >
          <Tabs
            value={preference.view}
            label={uiText("协作查看方式", "Collaboration view")}
            testPrefix="console-view"
            onChange={(view) =>
              patch({ view: view as View, selection: null, scroll: 0, relation: false })
            }
            options={[
              {
                id: "roles",
                label: uiText("角色流水", "Role activity"),
                count: model.roleGroups.length,
                icon: Users,
              },
              {
                id: "devices",
                label: uiText("协作电脑", "Paired computers"),
                count: model.deviceGroups.length,
                icon: Monitor,
              },
              {
                id: "handoffs",
                label: uiText("共享交接", "Shared handoffs"),
                count: model.handoffs.length,
                icon: Link2,
              },
            ]}
          />
          <div className="list-tools">
            <SearchInput
              aria-label={
                preference.view === "handoffs"
                  ? uiText("搜索共享交接", "Search shared handoffs")
                  : uiText("搜索任务、角色或电脑", "Search tasks, roles, or computers")
              }
              placeholder={
                preference.view === "handoffs"
                  ? uiText("搜索交接结论", "Search handoff conclusions")
                  : uiText("搜索任务、角色或电脑", "Search tasks, roles, or computers")
              }
              value={preference.query}
              onChange={(event) => patch({ query: event.target.value })}
            />
            {preference.view !== "handoffs" && (
              <Select
                label={uiText("任务状态", "Task status")}
                value={preference.filter}
                onValueChange={(filter) => patch({ filter })}
                options={[
                  { value: "all", label: uiText("全部状态", "All statuses") },
                  { value: "running", label: uiText("执行中", "Running") },
                  { value: "pending", label: uiText("等待中", "Waiting") },
                  { value: "attention", label: uiText("需要关注", "Needs attention") },
                  { value: "completed", label: uiText("已完成", "Completed") },
                ]}
              />
            )}
            {preference.view === "roles" && (
              <Button
                className={`icon-button${preference.relation ? " selected" : ""}`}
                title={
                  preference.relation
                    ? uiText("返回角色流水", "Back to role activity")
                    : uiText("查看任务关系图", "View task relationships")
                }
                aria-label={uiText("查看任务关系图", "View task relationships")}
                aria-pressed={preference.relation}
                onClick={() => patch({ relation: !preference.relation })}
              >
                <Network size={16} />
              </Button>
            )}
          </div>
          <div
            className="console-scroll"
            ref={scrolling}
            role="tabpanel"
            id={`console-view-panel-${preference.view}`}
            aria-labelledby={`console-view-${preference.view}`}
            onScroll={(event) => {
              preferenceRef.current = {
                ...preferenceRef.current,
                scroll: event.currentTarget.scrollTop,
              };
            }}
          >
            <Attention model={model} onSelect={select} actionProps={actionProps} />
            {preference.view === "handoffs" ? (
              <Handoffs
                items={model.handoffs}
                model={model}
                query={preference.query}
                onSelect={select}
              />
            ) : preference.relation ? (
              <div className="relationship-view">
                <p className="relationship-note">
                  {uiText(
                    "实线为任务依赖，虚线为派工与结果交接。点击任务查看执行现场。",
                    "Solid lines show dependencies. Dashed lines show assignments and handoffs. Select a task to open its workspace.",
                  )}
                </p>
                <Pipeline
                  view={data}
                  onSelect={(roleId, taskId) => {
                    if (taskId) select(taskId);
                    else {
                      const first = model.tasks.find((task) => task.roleId === roleId);
                      if (first) select(first.id);
                    }
                  }}
                  motion={motion}
                  visible={visible}
                  network
                />
              </div>
            ) : model.activeTasks.length || model.deviceGroups.length ? (
              <TaskGroups
                kind={preference.view}
                groups={preference.view === "devices" ? model.deviceGroups : model.roleGroups}
                selected={preference.selection}
                matches={matches}
                onSelect={select}
                actionProps={actionProps}
              />
            ) : (
              <Empty
                size="compact"
                image={false}
                title={uiText("尚未派发任务", "No tasks dispatched yet")}
                description={uiText(
                  "协调者正在准备实际分工，收到宿主记录后会显示。",
                  "The coordinator is preparing assignments. They will appear when the host records them.",
                )}
              />
            )}
          </div>
        </section>
        {task && !missingAttempt && (
          <TaskDetails
            key={task.id}
            task={task}
            selectedAttempt={preference.selection?.attemptId}
            tab={preference.detailTab}
            onTab={(detailTab) => patch({ detailTab })}
            onAttempt={(attemptId) => patch({ selection: { taskId: asKey(task.id), attemptId } })}
            onBack={closeDetail}
            model={model}
            actionProps={actionProps}
          />
        )}
        {preference.selection && (!task || missingAttempt) && (
          <section className="task-detail" data-testid="console-detail-missing">
            <Button className="text-button" onClick={closeDetail}>
              <ArrowLeft size={14} />
              {uiText("返回", "Back")}
            </Button>
            <Empty
              size="compact"
              image={false}
              title={
                missingAttempt
                  ? uiText("这次执行的记录已不可用", "This execution record is unavailable")
                  : uiText(
                      "当前记录中没有这项任务",
                      "This task is unavailable in the current record",
                    )
              }
              description={uiText(
                "任务可能已调整或记录被省略，请返回列表查看最新状态。",
                "The task may have changed or its record may be incomplete. Return to the list for the latest status.",
              )}
            />
          </section>
        )}
      </div>
      <RuntimeDeck key={data.session.id} data={data} model={model} onSelect={select} />
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
