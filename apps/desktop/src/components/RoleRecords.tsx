import { getLocale, t as translate } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Empty, SearchInput, Textarea, ErrorState, message } from "@lumo/ui";
import {
  ArrowLeft,
  BookOpen,
  Check,
  FileText,
  History,
  MessageCircle,
  Pencil,
  Plus,
  Undo2,
  X,
} from "lucide-react";
import { useHub } from "../lib/store";
import { errorText } from "../lib/bridge";
import { focusCollaborationMessage } from "../lib/collaboration-actions";
import { openSearchTarget } from "../lib/search-navigation";
import { Avatar } from "./Avatar";
import { Select } from "./Select";
import { openRoleConversation, updateRoleRecords } from "../lib/role-record-actions";
import { openRoleTaskDraft, openRoleTasks } from "../lib/role-task-navigation";
import {
  acceptRoleMemory,
  emptyRoleRecords,
  proposeAcceptedRoleMemories,
  proposeRoleMemory,
  reviseRoleMemoryProposal,
  roleMemoryScopeKey,
  roleWorkRecords,
  withdrawRoleMemory,
  type RoleMemoryRecord,
  type RoleMemoryScope,
} from "../lib/role-records";
import type { Role } from "../lib/types";
import { roleReadiness } from "../lib/role-mode";
import "../role-records.less";

const recordSelectClasses = {
  trigger: "role-records-select",
  menu: "select-content role-records-menu",
};
const memoryStates: Record<RoleMemoryRecord["state"], string> = {
  get proposed() {
    return translate("待采纳", "Pending adoption");
  },
  get active() {
    return translate("已生效", "In force");
  },
  get dismissed() {
    return translate("已忽略", "Ignored");
  },
  get withdrawn() {
    return translate("已撤回", "Withdrawn");
  },
  get superseded() {
    return translate("已替代", "Replaced");
  },
};
const taskStates: Record<string, string> = {
  get pending() {
    return translate("等待执行", "Wait for execution");
  },
  get running() {
    return translate("执行中", "Running");
  },
  get completed() {
    return translate("已完成", "Done");
  },
  get error() {
    return translate("失败", "Failure");
  },
  get cancelled() {
    return translate("已取消", "Canceled");
  },
  get superseded() {
    return translate("已调整", "Adjusted");
  },
  get recorded() {
    return translate("历史记录", "Historical records");
  },
};
const date = (time: number) =>
  new Date(time).toLocaleString(getLocale(), {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function RoleRecords({
  role,
  onClose,
  onEdit,
}: {
  role: Role;
  onClose: () => void;
  onEdit: () => void;
}) {
  const s = useHub(
    useShallow((state) => ({
      sessions: state.sessions,
      roles: state.roles,
      roleRecords: state.roleRecords,
      workspaces: state.workspaces,
      activeWorkspace: state.activeWorkspace,
      detections: state.detections,
    })),
  );
  const [tab, setTab] = useState<"work" | "memory">("work");
  const [workspaceId, setWorkspaceId] = useState(s.activeWorkspace);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("current");
  const [draft, setDraft] = useState<{
    content: string;
    scope: RoleMemoryScope;
    replacesId?: string;
    proposalId?: string;
  }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const proposedSources = useRef("");
  const records = s.roleRecords || emptyRoleRecords();
  const available = s.detections.some(
    (detection) => detection.id === role.agentId && detection.installed,
  );
  const work = useMemo(
    () => roleWorkRecords(s.sessions, role.id, workspaceId || undefined),
    [s.sessions, role.id, workspaceId],
  );
  const memories = records.memories.filter(
    (item) =>
      item.roleId === role.id &&
      (item.scope.kind === "global" || !workspaceId || item.scope.workspaceId === workspaceId),
  );
  const pending = memories.filter((item) => item.state === "proposed").length;
  const shown = memories
    .filter(
      (item) =>
        (filter === "all" ||
          (filter === "current"
            ? ["proposed", "active"].includes(item.state)
            : item.state === filter)) &&
        item.content.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(b.state === "proposed") - Number(a.state === "proposed") ||
        b.updatedAt - a.updatedAt,
    );

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const sourceKey = `${workspaceId}:${s.sessions.map((session) => `${session.id}:${session.teamRun?.status}:${session.teamRun?.review?.snapshot}`).join("|")}`;
    if (proposedSources.current === sourceKey) return;
    proposedSources.current = sourceKey;
    const proposed = proposeAcceptedRoleMemories(
      records,
      s.sessions,
      s.roles,
      workspaceId || undefined,
    );
    if (proposed === records) return;
    void updateRoleRecords((current) =>
      proposeAcceptedRoleMemories(current, s.sessions, s.roles, workspaceId || undefined),
    ).catch((cause: unknown) => setError(errorText(cause)));
  }, [s.sessions, s.roles, s.roleRecords, workspaceId]);

  async function run(key: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy("");
    }
  }
  function openSource(sessionId: string, messageId?: string) {
    const session = useHub.getState().sessions.find((item) => item.id === sessionId);
    if (!session) {
      setError(
        translate(
          "来源会话已不在当前记录中，可在项目历史中查找",
          "Source session is no longer in the current record and can be found in project history",
        ),
      );
      return;
    }
    openSearchTarget({ kind: "session", id: session.id });
    if (!messageId) return;
    try {
      focusCollaborationMessage(useHub.getState(), session.id, messageId);
    } catch (cause) {
      useHub.getState().notify(errorText(cause));
    }
  }
  return (
    <section
      className="role-records"
      aria-label={translate("{0}的工作与资料", "Work and information for {0}", role.name)}
    >
      <div className="role-records-back">
        <Button className="plain" onClick={onClose}>
          <ArrowLeft size={14} />
          {translate("返回角色", "Back to Role")}
        </Button>
      </div>
      <div className="settings-heading role-records-heading">
        <Avatar avatar={role.avatar} name={role.name} size={36} />
        <div>
          <h1 ref={heading} tabIndex={-1}>
            {role.name}
          </h1>
          <p>
            {roleReadiness(role, s.detections)}
            {translate(" · 工作记录与已采纳资料", " :: Record of work and information adopted")}
          </p>
        </div>
        <div className="role-records-actions">
          <Button className="secondary" onClick={() => openRoleTasks(role.id)}>
            {translate("查看角色任务", "View role tasks")}
          </Button>
          <Button
            className="secondary"
            disabled={!!role.archivedAt}
            onClick={() => openRoleTaskDraft({ roleId: role.id, workspaceId })}
          >
            {translate("给此角色派活", "Assign a task to this role")}
          </Button>
          <Button className="secondary" onClick={onEdit}>
            <Pencil size={14} />
            {translate("编辑角色", "Edit role")}
          </Button>
          <Button
            className="primary"
            loading={busy === "chat"}
            disabled={!!busy || !available || !!role.archivedAt}
            onClick={() => void run("chat", () => openRoleConversation(role, workspaceId))}
          >
            <MessageCircle size={14} />
            {translate("与角色对话", "Chat with role")}
          </Button>
        </div>
      </div>
      <div className="role-records-toolbar role-records-navigation">
        <div
          role="group"
          aria-label={translate("记录类别", "Record category")}
          className="lumo-segmented role-records-segments"
        >
          <Button
            type="button"
            aria-pressed={tab === "work"}
            onClick={() => {
              setTab("work");
              setQuery("");
            }}
          >
            <History size={14} />
            {translate("工作记录", "Job records")}
          </Button>
          <Button
            type="button"
            aria-pressed={tab === "memory"}
            onClick={() => {
              setTab("memory");
              setQuery("");
            }}
          >
            <BookOpen size={14} />
            {translate("资料", "Material")}
            {pending > 0 ? translate(" · {0} 待采纳", " {0} to be adopted", pending) : ""}
          </Button>
        </div>
        <Select
          label={translate("记录所属项目", "Project")}
          value={workspaceId}
          classes={recordSelectClasses}
          onValueChange={(value) => {
            setWorkspaceId(value);
            setDraft(undefined);
          }}
          options={[
            { value: "", label: translate("全部本机项目", "All local projects") },
            ...s.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
          ]}
        />
      </div>
      {error && (
        <ErrorState
          error={error}
          title={translate("操作未完成", "Operation not completed")}
          description={error}
        >
          <Button className="secondary" onClick={() => setError("")}>
            {translate("返回查看", "Return to view")}
          </Button>
        </ErrorState>
      )}
      {tab === "work" ? (
        <>
          <SearchInput
            className="role-records-search"
            aria-label={translate("搜索工作记录", "Search work records")}
            placeholder={translate("搜索任务或会话", "Search tasks or sessions")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <p className="form-hint">
            {translate(
              "查看当前已载入的团队任务。任务执行各自保留上下文，工作历史不会全部加入新对话。",
              "View the current team tasks loaded. Tasks retain their own context, and work history is not added to new conversations.",
            )}
          </p>
          <div className="role-records-list">
            {work
              .filter((item) =>
                `${item.title} ${item.sessionName}`
                  .toLocaleLowerCase()
                  .includes(query.toLocaleLowerCase()),
              )
              .map((item) => (
                <article className="role-work-row" key={item.id}>
                  <FileText size={16} aria-hidden="true" />
                  <div>
                    <strong>{item.title}</strong>
                    <p>
                      {item.sessionName} · {date(item.createdAt)}
                    </p>
                  </div>
                  <span className="role-records-status">
                    {item.reviewed && item.status === "completed"
                      ? translate("已验收", "Receiving and Inspection")
                      : taskStates[item.status]}
                  </span>
                  <Button
                    className="secondary"
                    onClick={() => openSource(item.sessionId, item.messageId)}
                  >
                    {item.messageId
                      ? translate("回到这次执行", "Open this execution")
                      : translate("查看来源会话", "View source chat")}
                  </Button>
                </article>
              ))}
            {!work.some((item) =>
              `${item.title} ${item.sessionName}`
                .toLocaleLowerCase()
                .includes(query.toLocaleLowerCase()),
            ) && (
              <Empty
                size="compact"
                title={
                  query
                    ? translate("没有匹配的任务", "No matching tasks")
                    : translate("还没有团队工作记录", "No team work records yet.")
                }
                description={
                  query
                    ? translate("试试其他任务关键词。", "Try other mission keywords.")
                    : translate(
                        "角色参与团队任务后，可在这里查看真实执行和验收来源。",
                        "After a role participates in a team task, you can view the true sources of execution and acceptance here.",
                      )
                }
              />
            )}
          </div>
        </>
      ) : (
        <>
          <div className="role-records-toolbar role-records-memory-tools">
            <SearchInput
              aria-label={translate("搜索角色资料", "Search Role Documents")}
              placeholder={translate("搜索资料", "Search records")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Select
              label={translate("资料状态", "Record status")}
              value={filter}
              classes={recordSelectClasses}
              onValueChange={setFilter}
              options={[
                { value: "current", label: translate("提议与生效资料", "Proposed and active") },
                { value: "proposed", label: memoryStates.proposed },
                { value: "active", label: memoryStates.active },
                { value: "all", label: translate("全部状态", "All statuses") },
              ]}
            />
            <Button
              className="secondary"
              disabled={!!busy || !!draft}
              onClick={() =>
                setDraft({
                  content: "",
                  scope: workspaceId ? { kind: "project", workspaceId } : { kind: "global" },
                })
              }
            >
              <Plus size={14} />
              {translate("添加资料", "Add record")}
            </Button>
          </div>
          <p className="form-hint">
            {translate(
              "已验收成果会形成提议，采纳后才可按任务相关性读取。撤回的资料不再用于新对话上下文或新一轮协作；当前团队已固定的资料与历史来源记录保留。",
              "Approved deliverables form proposals, after approval can be read by task relevance. Revoked materials are not used in new session context or new round of collaboration; current team-fixed materials and historical source records are retained.",
            )}
          </p>
          {draft && (
            <form
              className="role-memory-editor"
              onSubmit={(event) => {
                event.preventDefault();
                const captured = draft;
                void run("draft", async () => {
                  await updateRoleRecords((current) =>
                    captured.proposalId
                      ? reviseRoleMemoryProposal(current, captured.proposalId, captured.content)
                      : proposeRoleMemory(current, {
                          roleId: role.id,
                          scope: captured.scope,
                          content: captured.content,
                          replacesId: captured.replacesId,
                          source: {
                            sessionId: "",
                            title: translate("用户添加", "User Add"),
                            createdAt: Date.now(),
                          },
                        }),
                  );
                  setDraft(undefined);
                  message(
                    translate(
                      "资料已加入待采纳列表",
                      "Materials added to the pending adoption list",
                    ),
                    "success",
                  );
                });
              }}
            >
              <label htmlFor="role-memory-content">
                {draft.replacesId
                  ? translate("修订资料", "Revised information")
                  : translate("资料内容", "Content of information")}
              </label>
              <Textarea
                id="role-memory-content"
                required
                maxLength={2400}
                value={draft.content}
                rows={4}
                onChange={(event) => setDraft({ ...draft, content: event.target.value })}
              />
              <div className="role-memory-editor-footer">
                <div className="role-memory-editor-scope">
                  <span>{translate("资料适用范围", "Record scope")}</span>
                  {draft.replacesId || draft.proposalId ? (
                    <span className="role-memory-fixed-scope">
                      {draft.scope.kind === "global"
                        ? translate("所有本机项目", "All local projects")
                        : translate("仅所属项目", "Original project only")}
                    </span>
                  ) : (
                    <Select
                      label={translate("资料适用范围", "Record scope")}
                      value={roleMemoryScopeKey(draft.scope)}
                      classes={recordSelectClasses}
                      onValueChange={(value) =>
                        setDraft({
                          ...draft,
                          scope:
                            value === "global"
                              ? { kind: "global" }
                              : { kind: "project", workspaceId: value.slice(8) },
                        })
                      }
                      options={[
                        ...(workspaceId
                          ? [
                              {
                                value: `project:${workspaceId}`,
                                label: translate("仅当前项目", "Current project only"),
                              },
                            ]
                          : []),
                        { value: "global", label: translate("所有本机项目", "All local projects") },
                      ]}
                    />
                  )}
                </div>
                <div className="role-memory-editor-actions">
                  <Button
                    type="button"
                    className="secondary"
                    disabled={!!busy}
                    onClick={() => setDraft(undefined)}
                  >
                    {translate("取消", "Cancel")}
                  </Button>
                  <Button
                    className="primary"
                    loading={busy === "draft"}
                    disabled={!draft.content.trim() || !!busy}
                  >
                    {translate("保存提议", "Save proposal")}
                  </Button>
                </div>
              </div>
            </form>
          )}
          <div className="role-records-list">
            {shown.map((item) => (
              <article className="role-memory-row" key={item.id}>
                <div className="role-memory-meta">
                  <strong data-state={item.state}>{memoryStates[item.state]}</strong>
                  <span>
                    {item.scope.kind === "global"
                      ? translate("所有本机项目", "All local projects")
                      : s.workspaces.find(
                          (workspace) =>
                            workspace.id ===
                            (item.scope.kind === "project" ? item.scope.workspaceId : ""),
                        )?.name || translate("原项目", "Original project")}{" "}
                    · v{item.version}
                    {item.editedByUser ? translate(" · 已修改", " • Modified") : ""} ·{" "}
                    {date(item.updatedAt)}
                  </span>
                </div>
                <p className="role-memory-content">{item.content}</p>
                <div className="role-memory-footer">
                  {item.source.sessionId ? (
                    <Button
                      className="plain"
                      onClick={() => openSource(item.source.sessionId)}
                      title={
                        item.source.reviewSnapshot
                          ? translate(
                              "复核版本：{0}",
                              "Review version: {0}",
                              item.source.reviewSnapshot,
                            )
                          : item.source.title
                      }
                    >
                      <FileText size={13} />
                      {item.source.title}
                    </Button>
                  ) : (
                    <span>{translate("用户添加", "User Add")}</span>
                  )}
                  <div className="role-records-actions">
                    {item.state === "proposed" && (
                      <>
                        <Button
                          className="plain"
                          disabled={!!busy || !!draft}
                          onClick={() =>
                            setDraft({
                              content: item.content,
                              scope: item.scope,
                              proposalId: item.id,
                            })
                          }
                        >
                          <Pencil size={13} />
                          {translate("修改", "Modify")}
                        </Button>
                        <Button
                          className="secondary"
                          loading={busy === `accept:${item.id}`}
                          disabled={!!busy}
                          onClick={() =>
                            void run(`accept:${item.id}`, () =>
                              updateRoleRecords((current) => acceptRoleMemory(current, item.id)),
                            )
                          }
                        >
                          <Check size={13} />
                          {translate("采纳", "Adopt")}
                        </Button>
                        <Button
                          className="plain"
                          disabled={!!busy}
                          onClick={() =>
                            void run(`dismiss:${item.id}`, () =>
                              updateRoleRecords((current) => withdrawRoleMemory(current, item.id)),
                            )
                          }
                        >
                          <X size={13} />
                          {translate("忽略", "Ignore")}
                        </Button>
                      </>
                    )}
                    {item.state === "active" && (
                      <>
                        <Button
                          className="plain"
                          disabled={!!busy || !!draft}
                          onClick={() =>
                            setDraft({
                              content: item.content,
                              scope: item.scope,
                              replacesId: item.id,
                            })
                          }
                        >
                          <Pencil size={13} />
                          {translate("修订", "Revision")}
                        </Button>
                        <Button
                          className="plain"
                          disabled={!!busy}
                          onClick={() =>
                            void run(`withdraw:${item.id}`, () =>
                              updateRoleRecords((current) => withdrawRoleMemory(current, item.id)),
                            )
                          }
                        >
                          <Undo2 size={13} />
                          {translate("撤回", "Withdraw")}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            ))}
            {!shown.length && (
              <Empty
                size="compact"
                image={<BookOpen />}
                title={
                  query
                    ? translate("没有匹配的资料", "No match.")
                    : translate("暂无资料", "No information available")
                }
                description={translate(
                  "可以添加项目约定；已验收的角色成果也会形成待采纳提议。",
                  "Projects can add project agreements; roles that have been accepted will also form proposals awaiting adoption.",
                )}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
