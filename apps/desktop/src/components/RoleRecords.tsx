import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Empty, Input, Textarea, ErrorState, message } from "@lumo/ui";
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
import { Avatar } from "./Avatar";
import { SelectField } from "./Select";
import { openRoleConversation, updateRoleRecords } from "../lib/role-record-actions";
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

const memoryStates: Record<RoleMemoryRecord["state"], string> = {
  proposed: "待采纳",
  active: "已生效",
  dismissed: "已忽略",
  withdrawn: "已撤回",
  superseded: "已替代",
};
const taskStates: Record<string, string> = {
  pending: "等待执行",
  running: "执行中",
  completed: "已完成",
  error: "失败",
  cancelled: "已取消",
  superseded: "已调整",
  recorded: "历史记录",
};
const date = (time: number) =>
  new Date(time).toLocaleString("zh-CN", {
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
  function openSource(sessionId: string) {
    const session = useHub.getState().sessions.find((item) => item.id === sessionId);
    if (!session) {
      setError("来源会话已不在当前记录中，可在项目历史中查找");
      return;
    }
    useHub.getState().update({
      activeSession: session.id,
      activeWorkspace: session.workspaceId,
      page: "workbench",
    });
  }
  return (
    <section className="role-records" aria-label={`${role.name}的工作与资料`}>
      <div className="role-records-back">
        <Button className="plain" onClick={onClose}>
          <ArrowLeft size={14} />
          返回角色
        </Button>
      </div>
      <div className="settings-heading role-records-heading">
        <Avatar avatar={role.avatar} name={role.name} size={36} />
        <div>
          <h1 ref={heading} tabIndex={-1}>
            {role.name}
          </h1>
          <p>{roleReadiness(role, s.detections)} · 工作记录与已采纳资料</p>
        </div>
        <div className="role-records-actions">
          <Button className="secondary" onClick={onEdit}>
            <Pencil size={14} />
            编辑角色
          </Button>
          <Button
            className="primary"
            loading={busy === "chat"}
            disabled={!!busy || !workspaceId || !available || !!role.archivedAt}
            title={!workspaceId ? "请先选择项目" : undefined}
            onClick={() => void run("chat", () => openRoleConversation(role, workspaceId))}
          >
            <MessageCircle size={14} />
            与角色对话
          </Button>
        </div>
      </div>
      <div className="role-records-toolbar">
        <div role="group" aria-label="记录类别" className="lumo-segmented role-records-segments">
          <Button
            type="button"
            aria-pressed={tab === "work"}
            onClick={() => {
              setTab("work");
              setQuery("");
            }}
          >
            <History size={14} />
            工作记录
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
            资料{pending > 0 ? ` · ${pending} 待采纳` : ""}
          </Button>
        </div>
        <SelectField
          aria-label="记录所属项目"
          value={workspaceId}
          onChange={(event) => {
            setWorkspaceId(event.target.value);
            setDraft(undefined);
          }}
        >
          <option value="">全部本机项目</option>
          {s.workspaces.map((workspace) => (
            <option key={workspace.id} value={workspace.id}>
              {workspace.name}
            </option>
          ))}
        </SelectField>
      </div>
      {error && (
        <ErrorState error={error} title="操作未完成" description={error}>
          <Button className="secondary" onClick={() => setError("")}>
            返回查看
          </Button>
        </ErrorState>
      )}
      {tab === "work" ? (
        <>
          <div className="role-records-search">
            <Input
              aria-label="搜索工作记录"
              placeholder="搜索任务或会话"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <p className="form-hint">
            查看当前已载入的团队任务。任务执行各自保留上下文，工作历史不会全部加入新对话。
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
                      ? "已验收"
                      : taskStates[item.status]}
                  </span>
                  <Button className="secondary" onClick={() => openSource(item.sessionId)}>
                    查看来源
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
                title={query ? "没有匹配的任务" : "还没有团队工作记录"}
                description={
                  query
                    ? "试试其他任务关键词。"
                    : "角色参与团队任务后，可在这里查看真实执行和验收来源。"
                }
              />
            )}
          </div>
        </>
      ) : (
        <>
          <div className="role-records-toolbar role-records-memory-tools">
            <Input
              aria-label="搜索角色资料"
              placeholder="搜索资料"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <SelectField
              aria-label="资料状态"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="current">提议与生效资料</option>
              <option value="proposed">待采纳</option>
              <option value="active">已生效</option>
              <option value="all">全部状态</option>
            </SelectField>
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
              添加资料
            </Button>
          </div>
          <p className="form-hint">
            已验收成果会形成提议，采纳后才可按任务相关性读取。撤回的资料不再用于新对话上下文或新一轮协作；当前团队已固定的资料与历史来源记录保留。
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
                          source: { sessionId: "", title: "用户添加", createdAt: Date.now() },
                        }),
                  );
                  setDraft(undefined);
                  message("资料已加入待采纳列表", "success");
                });
              }}
            >
              <label htmlFor="role-memory-content">
                {draft.replacesId ? "修订资料" : "资料内容"}
              </label>
              <Textarea
                id="role-memory-content"
                required
                maxLength={2400}
                value={draft.content}
                rows={4}
                onChange={(event) => setDraft({ ...draft, content: event.target.value })}
              />
              <div className="role-memory-editor-actions">
                {draft.replacesId || draft.proposalId ? (
                  <span className="role-memory-fixed-scope">
                    {draft.scope.kind === "global" ? "所有本机项目" : "仅所属项目"}
                  </span>
                ) : (
                  <SelectField
                    aria-label="资料适用范围"
                    value={roleMemoryScopeKey(draft.scope)}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        scope:
                          event.target.value === "global"
                            ? { kind: "global" }
                            : { kind: "project", workspaceId: event.target.value.slice(8) },
                      })
                    }
                  >
                    {workspaceId && <option value={`project:${workspaceId}`}>仅当前项目</option>}
                    <option value="global">所有本机项目</option>
                  </SelectField>
                )}
                <Button
                  type="button"
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => setDraft(undefined)}
                >
                  取消
                </Button>
                <Button
                  className="primary"
                  loading={busy === "draft"}
                  disabled={!draft.content.trim() || !!busy}
                >
                  保存提议
                </Button>
              </div>
            </form>
          )}
          <div className="role-records-list">
            {shown.map((item) => (
              <article className="role-memory-row" key={item.id}>
                <div className="role-memory-meta">
                  <strong>{memoryStates[item.state]}</strong>
                  <span>
                    {item.scope.kind === "global"
                      ? "所有本机项目"
                      : s.workspaces.find(
                          (workspace) =>
                            workspace.id ===
                            (item.scope.kind === "project" ? item.scope.workspaceId : ""),
                        )?.name || "原项目"}{" "}
                    · v{item.version}
                    {item.editedByUser ? " · 已修改" : ""} · {date(item.updatedAt)}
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
                          ? `复核版本：${item.source.reviewSnapshot}`
                          : item.source.title
                      }
                    >
                      <FileText size={13} />
                      {item.source.title}
                    </Button>
                  ) : (
                    <span>用户添加</span>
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
                          修改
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
                          采纳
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
                          忽略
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
                          修订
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
                          撤回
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
                title={query ? "没有匹配的资料" : "暂无资料"}
                description="可以添加项目约定；已验收的角色成果也会形成待采纳提议。"
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
