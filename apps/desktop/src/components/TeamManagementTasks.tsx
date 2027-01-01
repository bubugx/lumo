import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Empty, SearchInput } from "@lumo/ui";
import {
  teamDiscussionStatus,
  type CollaborationStage,
  type CollaborationState,
  type CollaborationTask,
  type CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import {
  Activity,
  ArrowUpRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CornerDownRight,
  GitGraph,
  FileCheck2,
  MessageSquare,
  MessagesSquare,
  List,
  ListTodo,
  Plus,
  X,
} from "lucide-react";
import { t, useLocale } from "../lib/i18n";
import {
  collaborationStageName,
  teamTaskGroup,
  teamTaskGroupLabel,
} from "../lib/team-collaboration";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { TeamTaskForm } from "./TeamCollaboration";
import { TeamDeliveryCard } from "./TeamDelivery";
import { TeamTaskComments } from "./TeamTaskComments";
import { TeamTaskDiscussionButton } from "./TeamTaskDiscussion";
import { DiscussionBadge } from "./TeamChatDiscussions";
import {
  TeamTaskAssignmentDialog,
  TeamTaskAssignmentMenu,
  type AssignmentAction,
} from "./TeamTaskAssignment";
import { TeamTaskStatus, TeamTaskTree, teamTaskForest } from "./TeamTaskFlow";

const additionalStages = ["offered", "clarify", "ready", "done"] as const;
type TaskStageFilter = "all" | CollaborationStage;

export function TeamManagementTasks({
  team,
  snapshot,
  tasks,
  onOpen,
}: {
  team: CollaborationTeam;
  snapshot: CollaborationState;
  tasks: CollaborationTask[];
  onOpen: (id: string) => void;
}) {
  const locale = useLocale();
  const workspace = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(false);
  const [mode, setMode] = useState<"tree" | "list">("tree");
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState<TaskStageFilter>("all");
  const [selectedId, setSelectedId] = useState("");
  const [previewId, setPreviewId] = useState("");
  const [creating, setCreating] = useState(false);
  const [assignment, setAssignment] = useState<{
    id: string;
    action: AssignmentAction;
    fromDetail?: boolean;
  }>();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const element = workspace.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (!width) return;
      const next = width < 720;
      setCompact(next);
      if (!next) setPreviewId("");
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const members = useMemo(
    () => new Map(team.members.map(({ id, name }) => [id, name])),
    [team.members],
  );
  const taskIndex = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const branchIds = useMemo(
    () =>
      new Set(
        tasks.flatMap((task) =>
          task.parentId && taskIndex.has(task.parentId) && task.parentId !== task.id
            ? [task.parentId]
            : [],
        ),
      ),
    [tasks, taskIndex],
  );
  const memberName = (id: string) =>
    members.get(id) ?? (id ? t("原团队成员", "Former member") : t("未分派", "Unassigned"));
  const counts = useMemo(() => {
    const totals = new Map<CollaborationStage, number>();
    for (const { stage } of tasks) totals.set(stage, (totals.get(stage) ?? 0) + 1);
    return totals;
  }, [tasks]);
  const shortcuts = [
    { id: "all", label: t("全部任务", "All tasks"), count: tasks.length },
    { id: "running", label: collaborationStageName("running"), count: counts.get("running") ?? 0 },
    { id: "review", label: collaborationStageName("review"), count: counts.get("review") ?? 0 },
  ] as const;
  const additionalStage = additionalStages.find((id) => id === stage);
  const term = query.trim().toLocaleLowerCase(locale);
  const filtering = !!term || stage !== "all";
  const matching = useMemo(
    () =>
      tasks.filter(
        (task) =>
          (stage === "all" || task.stage === stage) &&
          (!term ||
            [
              task.title,
              teamTaskGroupLabel(teamTaskGroup(task)),
              members.get(task.assignee) ?? "",
            ].some((text) => text.toLocaleLowerCase(locale).includes(term))),
      ),
    [tasks, stage, term, members, locale],
  );
  const matches = useMemo(() => new Set(matching.map(({ id }) => id)), [matching]);
  const tree = useMemo(
    () =>
      mode === "tree"
        ? teamTaskForest(tasks, filtering ? { matches } : { collapsed })
        : {
            nodes: matching.map((task) => ({ task, children: [] })),
            depth: 0,
            visible: matches,
          },
    [collapsed, filtering, matching, matches, mode, tasks],
  );
  const selected =
    (tree.visible.has(selectedId) && taskIndex.get(selectedId)) ||
    matching.find((task) => task.stage === "running" && tree.visible.has(task.id)) ||
    matching.find((task) => tree.visible.has(task.id));
  const preview = compact && previewId ? taskIndex.get(previewId) : undefined;
  const assignmentTask = assignment && taskIndex.get(assignment.id);
  const allCollapsed = [...branchIds].every((id) => collapsed.has(id));

  function selectTask(id: string, trigger?: HTMLButtonElement) {
    setSelectedId(id);
    if (compact) {
      trigger?.focus({ preventScroll: true });
      setPreviewId(id);
    }
  }

  function toggleBranch(id: string) {
    const next = new Set(collapsed);
    if (!next.delete(id)) {
      next.add(id);
      const visited = new Set([id]);
      let parentId = selected?.parentId;
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        parentId = taskIndex.get(parentId)?.parentId;
      }
      if (parentId === id && id !== selected?.id) setSelectedId(id);
    }
    setCollapsed(next);
  }

  function clearFilters() {
    setQuery("");
    setStage("all");
    search.current?.focus();
  }

  function execution(task: CollaborationTask) {
    const parent =
      task.parentId && task.parentId !== task.id ? taskIndex.get(task.parentId) : undefined;
    return (
      <TaskExecutionSummary
        key={task.id}
        task={task}
        teamName={team.name}
        memberId={snapshot.memberId}
        parent={parent}
        onParent={parent && tree.visible.has(parent.id) ? () => selectTask(parent.id) : undefined}
        memberName={memberName}
        memberAvatar={(id) => team.members.find((member) => member.id === id)?.avatar}
        locale={locale}
        actions={
          <TeamTaskAssignmentMenu
            task={task}
            snapshot={snapshot}
            open={(action) => setAssignment({ id: task.id, action, fromDetail: true })}
            inDetail
          />
        }
      />
    );
  }

  function openTaskButton(task: CollaborationTask) {
    return (
      <Button className="secondary team-management-open-task" onClick={() => onOpen(task.id)}>
        {t("查看任务详情", "View task details")} <ArrowUpRight size={15} aria-hidden="true" />
      </Button>
    );
  }

  const assignmentDialog = assignment && assignmentTask && (
    <TeamTaskAssignmentDialog
      task={assignmentTask}
      snapshot={snapshot}
      action={assignment.action}
      onClose={() => setAssignment(undefined)}
      onComplete={() => {
        if (assignment.action !== "delete-task") return;
        if (previewId === assignment.id) setPreviewId("");
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) {
            (selectedButton.current ?? createButton.current)?.focus({ preventScroll: true });
          }
        });
      }}
    />
  );
  const actionInPreview = assignment?.fromDetail && assignment.id === preview?.id;

  return (
    <div className="team-management-workspace" ref={workspace} data-compact={compact}>
      <section className="team-management-panel" aria-label={t("团队任务", "Team tasks")}>
        <header className="team-management-task-toolbar">
          <SearchInput
            ref={search}
            disabled={!tasks.length}
            aria-label={t("搜索团队任务", "Search team tasks")}
            placeholder={t("搜索任务、执行人或分组", "Search tasks, assignees or groups")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div
            className="team-management-view-picker"
            role="group"
            aria-label={t("任务视图", "Task view")}
          >
            <Button
              className="plain"
              aria-pressed={mode === "tree"}
              onClick={() => setMode("tree")}
            >
              <GitGraph size={15} aria-hidden="true" /> {t("关系树", "Tree")}
            </Button>
            <Button
              className="plain"
              aria-pressed={mode === "list"}
              onClick={() => setMode("list")}
            >
              <List size={15} aria-hidden="true" /> {t("列表", "List")}
            </Button>
          </div>
          <Button ref={createButton} className="secondary" onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden="true" /> {t("新建团队任务", "New team task")}
          </Button>
        </header>
        {(tasks.length > 0 || filtering) && (
          <div className="team-management-list-heading">
            <div
              className="team-management-filters"
              role="group"
              aria-label={t("按任务状态筛选", "Filter by task status")}
            >
              {shortcuts.map(({ id, label, count }) => (
                <Button
                  key={id}
                  className="plain team-management-filter"
                  data-stage={id}
                  aria-pressed={stage === id}
                  onClick={() => setStage(id)}
                >
                  {label} <span>{count}</span>
                </Button>
              ))}
              <Select
                className={`team-management-more-statuses${additionalStage ? " is-active" : ""}`}
                label={t("更多状态", "More statuses")}
                placeholder={t("更多状态", "More statuses")}
                value={additionalStage ?? ""}
                options={additionalStages.map((id) => ({
                  value: id,
                  label: t(
                    "{0} · {1}",
                    "{0} · {1}",
                    collaborationStageName(id),
                    counts.get(id) ?? 0,
                  ),
                }))}
                onValueChange={(id) => {
                  const next = additionalStages.find((entry) => entry === id);
                  if (next) setStage(next);
                }}
              />
            </div>
            <div className="team-management-list-actions">
              <span
                className={term ? "" : "team-management-announcement"}
                role="status"
                aria-atomic="true"
              >
                {filtering
                  ? t("{0} / {1} 项任务", "{0} of {1} tasks", matching.length, tasks.length)
                  : t("{0} 项任务", tasks.length === 1 ? "{0} task" : "{0} tasks", tasks.length)}
              </span>
              {filtering ? (
                <Button className="plain" onClick={clearFilters}>
                  <X size={14} aria-hidden="true" /> {t("清除筛选", "Clear filters")}
                </Button>
              ) : mode === "tree" && branchIds.size > 0 ? (
                <Button
                  className="plain"
                  onClick={() => setCollapsed(allCollapsed ? new Set() : branchIds)}
                >
                  {allCollapsed ? (
                    <ChevronsUpDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronsDownUp size={14} aria-hidden="true" />
                  )}
                  {allCollapsed ? t("展开全部", "Expand all") : t("收起全部", "Collapse all")}
                </Button>
              ) : null}
            </div>
          </div>
        )}
        {selected ? (
          <TeamTaskTree
            nodes={tree.nodes}
            depth={tree.depth}
            selectedId={selected.id}
            selectedButton={selectedButton}
            matches={mode === "tree" && filtering ? matches : undefined}
            collapsed={mode === "tree" && !filtering ? collapsed : undefined}
            onToggle={mode === "tree" && !filtering ? toggleBranch : undefined}
            memberName={memberName}
            onSelect={selectTask}
            renderActions={(task) => (
              <TeamTaskAssignmentMenu
                task={task}
                snapshot={snapshot}
                open={(action) => setAssignment({ id: task.id, action })}
              />
            )}
            label={mode === "tree" ? undefined : t("团队任务列表", "Team task list")}
          />
        ) : (
          <Empty
            className="team-management-tasks-empty"
            role="status"
            image={<ListTodo />}
            title={
              tasks.length
                ? t("没有匹配的任务", "No matching tasks")
                : t("暂无团队任务", "No team tasks yet")
            }
            description={
              tasks.length
                ? t("试试调整搜索词或任务状态。", "Try a different search or task status.")
                : t(
                    "新建团队任务后，就可以在这里跟进执行进度。",
                    "Create a team task to track its progress here.",
                  )
            }
          />
        )}
      </section>
      {!compact && selected && (
        <aside className="team-management-execution" aria-labelledby="team-execution-heading">
          <header className="team-management-execution-header">
            <h3 id="team-execution-heading">
              <Activity size={16} aria-hidden="true" /> {t("执行情况", "Execution status")}
            </h3>
            {openTaskButton(selected)}
          </header>
          {execution(selected)}
        </aside>
      )}
      {preview && (
        <Modal
          className="team-management-task-dialog"
          title={t("执行情况", "Execution status")}
          headerAction={openTaskButton(preview)}
          onClose={() => setPreviewId("")}
        >
          {execution(preview)}
          {actionInPreview && assignmentDialog}
        </Modal>
      )}
      {!actionInPreview && assignmentDialog}
      {creating && (
        <TeamTaskForm
          snapshot={snapshot}
          fixedTeamId={team.id}
          onClose={() => setCreating(false)}
          onTask={(id) => {
            setQuery("");
            setStage("all");
            selectTask(id);
          }}
        />
      )}
    </div>
  );
}

function TaskExecutionSummary({
  task,
  teamName,
  memberId,
  parent,
  onParent,
  memberName,
  memberAvatar,
  locale,
  actions,
}: {
  task: CollaborationTask;
  teamName: string;
  memberId: string;
  parent?: CollaborationTask;
  onParent?: () => void;
  memberName: (id: string) => string;
  memberAvatar: (id: string) => string | null | undefined;
  locale: string;
  actions: ReactNode;
}) {
  const group = teamTaskGroup(task);
  const [selectedTab, setTab] = useState<"status" | "delivery" | "comment" | "discussion">(
    "status",
  );
  const tab = task.summaryOnly && selectedTab === "delivery" ? "status" : selectedTab;
  const tabsId = useId();
  const tabList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = tabList.current;
    const active = document.getElementById(`${tabsId}-${tab}`);
    if (!list || !active) return;
    const { left, right } = list.getBoundingClientRect();
    const bounds = active.getBoundingClientRect();
    if (bounds.left < left || bounds.right > right) {
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [tab, tabsId]);
  const tabs = (
    [
      { id: "status", label: t("进展", "Progress"), icon: Activity },
      { id: "delivery", label: t("交付产物", "Deliverables"), icon: FileCheck2 },
      { id: "comment", label: t("评论", "Comments"), icon: MessageSquare },
      { id: "discussion", label: t("群聊讨论", "Group discussions"), icon: MessagesSquare },
    ] as const
  ).filter(({ id }) => id !== "delivery" || !task.summaryOnly);
  const discussions = task.threads.filter((thread) => thread.chatMessageId);
  const record = (thread: CollaborationTask["threads"][number]) => (
    <section className="team-management-task-note team-management-task-record" key={thread.id}>
      <div className="team-management-task-meta">
        <h5>{thread.title}</h5>
        {thread.chatMessageId ? (
          <DiscussionBadge status={teamDiscussionStatus(thread)} />
        ) : (
          <TeamTaskStatus
            stage={thread.resolved ? "done" : thread.blocking ? "clarify" : "ready"}
            label={
              thread.resolved
                ? t("已解决", "Resolved")
                : thread.blocking
                  ? t("阻塞交付", "Blocking")
                  : t("讨论中", "Open")
            }
          />
        )}
        {thread.chatMessageId && thread.blocking && !thread.resolved && (
          <span className="badge">{t("阻塞交付", "Blocking delivery")}</span>
        )}
      </div>
      {thread.anchor && <small>{thread.anchor}</small>}
      {thread.messages.map((entry) => (
        <div key={entry.id}>
          <small>{memberName(entry.author)}</small>
          <p>{entry.text}</p>
        </div>
      ))}
      {thread.conclusion && (
        <p>
          <strong>{t("结论", "Resolution")} </strong>
          {thread.conclusion}
        </p>
      )}
    </section>
  );
  const updated = new Date(task.updatedAt);
  return (
    <div className="team-management-execution-body">
      <div className="team-management-execution-title">
        {parent && (
          <div className="team-management-parent">
            <CornerDownRight size={14} aria-hidden="true" />
            {onParent ? (
              <Button className="plain" title={parent.title} onClick={onParent}>
                {parent.title}
              </Button>
            ) : (
              <span>{parent.title}</span>
            )}
          </div>
        )}
        <div className="team-management-task-name">
          <h4>{task.title}</h4>
          <TeamTaskStatus stage={task.stage} assignee={task.assignee} />
        </div>
        <div className="team-management-task-heading-actions">
          {group && <p>{group}</p>}
          {actions}
        </div>
      </div>
      <div className="team-management-detail-toolbar">
        <div
          ref={tabList}
          className="team-management-detail-tabs"
          role="tablist"
          aria-label={t("任务节点详情", "Task node details")}
        >
          {tabs.map(({ id, label, icon: Icon }, index) => (
            <Button
              key={id}
              id={`${tabsId}-${id}`}
              type="button"
              role="tab"
              className="plain"
              aria-selected={tab === id}
              aria-controls={`${tabsId}-panel`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={(event) => {
                const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
                if (!keys.includes(event.key)) return;
                event.preventDefault();
                const next =
                  tabs[
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : (index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length
                  ].id;
                setTab(next);
                document.getElementById(`${tabsId}-${next}`)?.focus({ preventScroll: true });
              }}
            >
              <Icon size={14} aria-hidden="true" /> {label}
            </Button>
          ))}
        </div>
        {tab === "discussion" && (
          <TeamTaskDiscussionButton task={task} teamName={teamName} memberId={memberId} />
        )}
      </div>
      <div
        className="team-management-detail-panel"
        data-tab={tab}
        id={`${tabsId}-panel`}
        tabIndex={0}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${tab}`}
      >
        {tab === "status" && (
          <>
            <dl>
              <div>
                <dt>{t("执行人", "Assignee")}</dt>
                <dd>{memberName(task.assignee)}</dd>
              </div>
              <div>
                <dt>{t("验收人", "Reviewer")}</dt>
                <dd>{memberName(task.reviewer)}</dd>
              </div>
              {!!task.updatedAt && (
                <div>
                  <dt>{t("最近更新", "Last updated")}</dt>
                  <dd>
                    <time dateTime={updated.toISOString()}>
                      {updated.toLocaleString(locale, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </time>
                  </dd>
                </div>
              )}
            </dl>
            {task.progress && (
              <section className="team-management-task-note">
                <h5>{t("最新进展", "Latest progress")}</h5>
                <p>{task.progress}</p>
              </section>
            )}
          </>
        )}
        {tab === "delivery" &&
          (task.deliveries.length ? (
            [...task.deliveries]
              .reverse()
              .map((delivery) => (
                <TeamDeliveryCard key={delivery.version} taskId={task.id} delivery={delivery} />
              ))
          ) : (
            <p className="team-management-task-visibility">
              {t("此节点暂无交付产物。", "This task has no deliverables yet.")}
            </p>
          ))}
        {tab === "comment" && (
          <TeamTaskComments
            task={task}
            memberName={memberName}
            memberAvatar={memberAvatar}
            hideHeading
          >
            {task.threads.filter((thread) => !thread.chatMessageId).map(record)}
          </TeamTaskComments>
        )}
        {tab === "discussion" &&
          (discussions.length ? (
            discussions.map(record)
          ) : (
            <Empty
              className="team-task-empty"
              size="compact"
              image={<MessagesSquare strokeWidth={1.5} />}
              title={t("暂无群聊讨论", "No group discussions yet")}
              description={t(
                "发起讨论，在团队群聊里和成员一起交流这项任务。",
                "Start a discussion about this task with your teammates in the group chat.",
              )}
            />
          ))}
      </div>
    </div>
  );
}
