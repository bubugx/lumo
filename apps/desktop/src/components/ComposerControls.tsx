import { useShallow } from "zustand/react/shallow";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { shouldShowSelectSearch } from "@lumo/ui/select";
import { useState } from "react";
import {
  Check,
  Hand,
  Shield,
  ShieldAlert,
  FilePlus2,
  Plus,
  Pencil,
  Settings2,
  Sparkles,
  MessageCircle,
  History,
  BookOpen,
  FileText,
  X,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Popover } from "./Popover";
import { Avatar } from "./Avatar";
import { useHub } from "../lib/store";
import { availableRoles, roleReadiness } from "../lib/role-mode";
import { call, errorText } from "../lib/bridge";
import type { PermissionMode, Resource, Role, Session } from "../lib/types";
import { openRoleConversation } from "../lib/role-record-actions";
import { resolveTeamConcurrency, useNextTeamConcurrency } from "../lib/team-concurrency";
import { concurrencyLabel, TeamConcurrencyDialog } from "./TeamConcurrencyDialog";
export const permissionModes = [
  {
    id: "ask" as const,
    name: "请求批准",
    description: "使用 Agent 的严格审批模式，操作前请求确认",
    icon: Hand,
  },
  {
    id: "auto" as const,
    name: "自动审批",
    description: "允许常规项目操作，越界操作由 Agent 请求批准",
    icon: Shield,
  },
  {
    id: "full" as const,
    name: "完全访问",
    description: "允许 Agent 自主操作文件和网络，无需逐次审批",
    icon: ShieldAlert,
  },
];
export function PermissionPicker({
  value,
  onChange,
  disabled,
  running,
}: {
  value: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  disabled?: boolean;
  running?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = permissionModes.find((m) => m.id === value)!;
  return (
    <Popover
      label="权限审批"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <UiButton
          type="button"
          className={`plain permission-trigger ${value === "full" ? "full-access" : ""}`}
          disabled={disabled}
          aria-label={`权限审批：${current.name}`}
        >
          <current.icon size={14} />
          <span>{current.name}</span>
        </UiButton>
      }
    >
      <div className="popover-heading">Agent 应如何执行操作？</div>
      {permissionModes.map((m) => (
        <UiButton
          type="button"
          className={`permission-option ${m.id === "full" ? "full-access" : ""}`}
          key={m.id}
          onClick={() => {
            onChange(m.id);
            setOpen(false);
          }}
        >
          <m.icon size={18} />
          <span>
            <strong>{m.name}</strong>
            <small>{m.description}</small>
          </span>
          {value === m.id && <Check size={16} />}
        </UiButton>
      ))}
      <p className="popover-footnote">
        {running ? "运行中的 Agent 沙箱权限从下一轮任务生效。" : "按当前 Agent 协议生效。"}
        人工问答仍会等待你的回复。
      </p>
    </Popover>
  );
}
export function RoleDirectory({
  session,
  onEdit,
  disabled,
}: {
  session: Session;
  onEdit: (role?: Role) => void;
  disabled?: boolean;
}) {
  const s = useHub(
    useShallow((state) => ({
      agents: state.agents,
      detections: state.detections,
      roles: state.roles,
      teamConcurrency: state.teamConcurrency,
    })),
  );
  const [query, setQuery] = useState("");
  const [showConcurrency, setShowConcurrency] = useState(false);
  const pending = useNextTeamConcurrency((s) => s.get(session.id));
  const [open, setOpen] = useState(false);
  const available = s.roles.filter((r) => !r.archivedAt);
  const automatic = availableRoles(s.roles, s.detections);
  const participants = new Set(session.teamRun?.tasks.map((task) => task.roleId));
  const active = available.filter((role) => participants.has(role.id));
  const previews = (active.length ? active : available).slice(0, 2);
  const searchable = shouldShowSelectSearch(available.length);
  const roles = available.filter(
    (role) => !searchable || role.name.toLowerCase().includes(query.toLowerCase()),
  );
  const directory = (
    <Popover
      label="角色目录"
      className="role-directory-popover"
      align="end"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <UiButton
          type="button"
          className="plain role-directory-trigger"
          aria-label={`查看角色目录，${automatic.length} 个角色可自动调用${pending ? `，下轮并发${concurrencyLabel(pending)}` : ""}`}
          title="查看角色目录与并发设置"
        >
          {previews.length ? (
            <span className="role-directory-avatars" aria-hidden="true">
              {previews.map((role) => (
                <i key={role.id}>
                  <Avatar avatar={role.avatar} name={role.name} size={16} />
                </i>
              ))}
            </span>
          ) : (
            <Sparkles size={14} aria-hidden="true" />
          )}
          <span className="role-directory-label">
            {pending
              ? `下轮并发 · ${pending.mode === "custom" ? pending.limit : concurrencyLabel(pending)}`
              : "自动协作"}
          </span>
          {!pending && (
            <span className="role-directory-count" aria-hidden="true">
              {automatic.length}
            </span>
          )}
        </UiButton>
      }
    >
      <div className="popover-heading">
        角色目录{" "}
        <UiButton
          type="button"
          className="icon-button"
          title="新建角色"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onEdit();
          }}
        >
          <Plus size={15} />
        </UiButton>
      </div>
      <div className="role-directory-summary">
        <UiButton
          className="plain"
          type="button"
          aria-label="当前会话并发设置"
          onClick={() => {
            setOpen(false);
            setShowConcurrency(true);
          }}
        >
          <Settings2 size={13} />
          {pending ? "下轮并发" : "并发"} ·{" "}
          {concurrencyLabel(pending ?? resolveTeamConcurrency(s, session))}
        </UiButton>
        <span>
          {automatic.length} 个可自动调用{active.length ? ` · ${active.length} 个已参与` : ""}
        </span>
      </div>
      {searchable && (
        <UiInput
          autoFocus
          aria-label="搜索角色"
          placeholder="搜索角色"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="popover-list">
        {roles.map((r) => (
          <div key={r.id} className="role-directory-row">
            <Avatar avatar={r.avatar} name={r.name} size={28} />
            <span className="role-directory-identity">
              <strong>{r.name}</strong>
              <small>
                {s.agents.find((a) => a.id === r.agentId)?.name} · {roleReadiness(r, s.detections)}
              </small>
              <small>
                {session.teamRun?.tasks.filter(
                  (task) => task.roleId === r.id && task.status === "running",
                ).length || 0}{" "}
                项执行中 ·{" "}
                {r.execution?.allowedDeviceIds === undefined
                  ? "沿用会话电脑"
                  : `允许 ${r.execution.allowedDeviceIds.length} 台协作电脑`}
              </small>
            </span>
            {participants.has(r.id) && <span className="role-directory-status">已参与</span>}
            <UiButton
              type="button"
              className="icon-button"
              title={`与 ${r.name} 对话`}
              aria-label={`与 ${r.name} 对话`}
              disabled={
                disabled ||
                !session.workspaceId ||
                !s.detections.some((d) => d.id === r.agentId && d.installed)
              }
              onClick={() => {
                setOpen(false);
                void openRoleConversation(r, session.workspaceId).catch((cause: unknown) =>
                  useHub.getState().notify(errorText(cause)),
                );
              }}
            >
              <MessageCircle size={13} />
            </UiButton>
            <UiButton
              type="button"
              className="icon-button"
              title={`查看 ${r.name} 的工作记录与资料`}
              aria-label={`查看 ${r.name} 的工作记录与资料`}
              onClick={() => {
                setOpen(false);
                useHub
                  .getState()
                  .update({ page: "settings", settingsTarget: { tab: "roles", itemId: r.id } });
              }}
            >
              <History size={13} />
            </UiButton>
            <UiButton
              type="button"
              className="icon-button"
              title={`编辑角色 ${r.name}`}
              aria-label={`编辑角色 ${r.name}`}
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onEdit(r);
              }}
            >
              <Pencil size={13} />
            </UiButton>
          </div>
        ))}
        {!roles.length && (
          <p className="popover-empty">
            {searchable && query.trim()
              ? "未找到匹配的角色"
              : "没有可用角色，可先创建角色并配置 Agent"}
          </p>
        )}
      </div>
      <small className="popover-footnote">Agent 自动调用角色；输入 @ 可直接指派。</small>
    </Popover>
  );
  return (
    <>
      {directory}
      {showConcurrency && (
        <TeamConcurrencyDialog
          key={session.id}
          session={session}
          onClose={() => setShowConcurrency(false)}
        />
      )}
    </>
  );
}
import { knowledgeExtensions } from "./KnowledgeLibrary";
import { knowledgeImportName } from "../lib/knowledge-import-name";
export function ComposerContexts({
  ids,
  resources,
  disabled,
  onRemove,
}: {
  ids: string[];
  resources: (Pick<Resource, "id" | "name"> & { path?: string })[];
  disabled?: boolean;
  onRemove: (id: string) => void;
}) {
  if (!ids.length) return null;
  return (
    <div className="composer-contexts">
      {ids.map((id) => {
        const resource = resources.find((item) => item.id === id);
        return (
          <span className="context-chip" key={id} title={resource?.path}>
            {resource?.name || "资源已移除"}
            <UiButton
              type="button"
              title={`移除引用 ${resource?.name || id}`}
              disabled={disabled}
              onClick={() => onRemove(id)}
            >
              <X size={12} />
            </UiButton>
          </span>
        );
      })}
    </div>
  );
}
export type ContextKind = "skill" | "rule" | "knowledge";
export const contextLabels = {
  skill: "Skill",
  rule: "文件引导",
  knowledge: "知识库",
};
export function ContextPicker({
  kind,
  workspaceId,
  catalog,
  disabled,
  selected,
  onChange,
  onClose,
}: {
  kind: ContextKind;
  workspaceId?: string;
  catalog?: Pick<Resource, "id" | "name" | "kind">[];
  disabled?: boolean;
  selected: string[];
  onChange: (ids: string[]) => void;
  onClose: () => void;
}) {
  const s = useHub(
    useShallow((state) => ({
      activeSession: state.activeSession,
      libraryRoot: state.libraryRoot,
      notify: state.notify,
      resources: state.resources,
      scan: state.scan,
      workspaces: state.workspaces,
    })),
  );
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const session = useHub((state) => state.sessions.find((t) => t.id === state.activeSession));
  const root = s.workspaces.find((w) => w.id === (workspaceId ?? session?.workspaceId))?.path;
  const available = catalog
    ? catalog.filter((resource) => resource.kind === kind)
    : s.resources.filter(
        (resource) =>
          resource.kind === kind &&
          ((root && resource.path.startsWith(root + "/")) ||
            (s.libraryRoot && resource.path.startsWith(s.libraryRoot + "/"))),
      );
  const searchable = shouldShowSelectSearch(available.length);
  const resources = available.filter(
    (r) => !searchable || r.name.toLowerCase().includes(query.toLowerCase()),
  );
  const importResource = async () => {
    try {
      const path = await open({
        title: `添加${contextLabels[kind]}`,
        filters: [
          {
            name: "文档",
            extensions: kind === "knowledge" ? knowledgeExtensions : ["md", "txt", "mdx"],
          },
        ],
      });
      if (!path || Array.isArray(path)) return;
      setBusy(true);
      const resource =
        kind === "knowledge"
          ? await call<Resource>("save_knowledge", {
              path: null,
              name: knowledgeImportName([path]),
              sources: [{ kind: "files", paths: [path] }],
              cwd: null,
            })
          : await call<Resource>("import_resource", { kind, path });
      await s.scan();
      onChange([...new Set([...selected, resource.id])]);
    } catch (e) {
      s.notify(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover
      open
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
      label={`添加${contextLabels[kind]}`}
      trigger={
        <UiButton
          type="button"
          className="context-picker-anchor"
          aria-label="资源选择锚点"
          tabIndex={-1}
        />
      }
    >
      <div className="popover-heading">添加{contextLabels[kind]}</div>
      {searchable && (
        <UiInput
          aria-label="搜索资源"
          autoFocus
          placeholder={`搜索${contextLabels[kind]}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="popover-list">
        {resources.map((r) => (
          <UiButton
            type="button"
            className="resource-choice"
            key={r.id}
            role="menuitemcheckbox"
            aria-checked={selected.includes(r.id)}
            disabled={disabled}
            onClick={() =>
              onChange(
                selected.includes(r.id)
                  ? selected.filter((id) => id !== r.id)
                  : [...selected, r.id],
              )
            }
          >
            {kind === "skill" ? (
              <Sparkles size={15} />
            ) : kind === "knowledge" ? (
              <BookOpen size={15} />
            ) : (
              <FileText size={15} />
            )}
            <span>{r.name}</span>
            {selected.includes(r.id) && <Check size={15} />}
          </UiButton>
        ))}
        {!resources.length && (
          <p className="popover-empty">
            暂无{contextLabels[kind]}
            {catalog ? "，可在执行电脑添加。" : "，可从本地文档添加。"}
          </p>
        )}
      </div>
      {!catalog && (
        <UiButton
          type="button"
          className="popover-action"
          disabled={busy}
          onClick={() => void importResource()}
        >
          <FilePlus2 size={15} />
          从文件添加…
        </UiButton>
      )}
    </Popover>
  );
}
