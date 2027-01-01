import { t as translate } from "../lib/i18n";
import { workspaceResourceFilter } from "../lib/resource-scope";
import { useShallow } from "zustand/react/shallow";
import { Button as UiButton, Checkbox, Input as UiInput, SearchInput } from "@lumo/ui";
import { shouldShowSelectSearch } from "@lumo/ui/select";
import { useState } from "react";
import {
  Check,
  Hand,
  Shield,
  ShieldAlert,
  FilePlus2,
  Plus,
  ArrowLeft,
  MoreHorizontal,
  Settings2,
  Sparkles,
  MessageCircle,
  BookOpen,
  FileText,
  X,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Popover } from "./Popover";
import { Menu } from "./Select";
import { Avatar } from "./Avatar";
import { useHub } from "../lib/store";
import { availableRoles, inspectRoleAssignment, roleReadiness } from "../lib/role-mode";
import { call, errorText } from "../lib/bridge";
import type { PermissionMode, Resource, Role, Session } from "../lib/types";
import { openRoleConversation } from "../lib/role-record-actions";
import { openRoleTaskDraft } from "../lib/role-task-navigation";
import { canStartLaunch } from "../lib/launch-selection";
import { resolveTeamConcurrency, useNextTeamConcurrency } from "../lib/team-concurrency";
import { concurrencyLabel } from "./TeamConcurrencyDialog";
export const permissionModes = [
  {
    id: "ask" as const,
    get name() {
      return translate("请求批准", "Request approval");
    },
    get description() {
      return translate(
        "使用 Agent 的严格审批模式，操作前请求确认",
        "Request confirmation before operation using Agent 's strict approval mode",
      );
    },
    icon: Hand,
  },
  {
    id: "auto" as const,
    get name() {
      return translate("自动审批", "Auto-approve");
    },
    get description() {
      return translate(
        "允许常规项目操作，越界操作由 Agent 请求批准",
        "Allows for regular project operations, overstepping by Agents requires approval",
      );
    },
    icon: Shield,
  },
  {
    id: "full" as const,
    get name() {
      return translate("完全访问", "Full access");
    },
    get description() {
      return translate(
        "允许 Agent 自主操作文件和网络，无需逐次审批",
        "Allow Agent to operate files and networks on an autonomous basis without having to approve them one by one",
      );
    },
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
      label={translate("权限审批", "Permissions")}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <UiButton
          type="button"
          className={`plain permission-trigger ${value === "full" ? "full-access" : ""}`}
          disabled={disabled}
          aria-label={translate("权限审批：{0}", "Approval required: {0}", current.name)}
        >
          <current.icon size={14} />
          <span>{current.name}</span>
        </UiButton>
      }
    >
      <div className="popover-heading">
        {translate("Agent 应如何执行操作？", "How should the agent execute the operation?")}
      </div>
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
        {running
          ? translate(
              "运行中的 Agent 沙箱权限从下一轮任务生效。",
              "Active Agent sandbox privileges take effect from the next round.",
            )
          : translate("按当前 Agent 协议生效。", "Enforced by current Agent protocol.")}
        {translate(
          "人工问答仍会等待你的回复。",
          "The manual question and answer will still await your response.",
        )}
      </p>
    </Popover>
  );
}
export function RoleDirectoryPanel({
  session,
  workspaceId,
  projectName,
  roleIds,
  currentRoleIds,
  participantCount,
  selectedRoleCount,
  disabled,
  onBack,
  onClose,
  onAssign,
  onConcurrency,
  onEdit,
}: {
  session?: Session;
  workspaceId?: string;
  projectName?: string;
  roleIds: string[];
  currentRoleIds: string[];
  participantCount: number;
  selectedRoleCount: number;
  disabled?: boolean;
  onBack: () => void;
  onClose: () => void;
  onAssign: (roles: Role[]) => void;
  onConcurrency?: () => void;
  onEdit: (role?: Role) => void;
}) {
  const s = useHub(
    useShallow((state) => ({
      agents: state.agents,
      detections: state.detections,
      profiles: state.profiles,
      providerInstances: state.providerInstances,
      roles: state.roles,
      teamConcurrency: state.teamConcurrency,
    })),
  );
  const teamSession = session?.mode === "team" ? session : undefined;
  const pending = useNextTeamConcurrency((state) =>
    teamSession ? state.get(teamSession.id) : undefined,
  );
  const [query, setQuery] = useState("");
  const [draftRoleIds, setSelected] = useState(roleIds);
  const selected = disabled && currentRoleIds.length ? currentRoleIds : draftRoleIds;
  const term = query.trim().toLocaleLowerCase();
  const available = s.roles
    .filter((role) => !role.archivedAt)
    .map((role) => {
      const agent = s.agents.find((agent) => agent.id === role.agentId);
      const readiness = inspectRoleAssignment(s, role);
      const callable = canStartLaunch(readiness);
      const description = [
        agent?.name,
        callable ? roleReadiness(role, s.detections) : readiness.reason,
      ]
        .filter(Boolean)
        .join(" · ");
      return { role, agent, callable, description };
    });
  const visibleRoles = available.filter(({ role, agent }) =>
    [role.name, agent?.name].some((value) => value?.toLocaleLowerCase().includes(term)),
  );
  const selectedRoles = available.filter(({ role }) => selected.includes(role.id));
  const automatic = teamSession ? availableRoles(s.roles, s.detections).length : 0;
  const back = translate("返回会话模式", "Back to conversation modes");
  return (
    <div className="role-directory-panel">
      <div className="popover-heading role-directory-heading">
        <UiButton
          type="button"
          className="icon-button"
          aria-label={back}
          title={back}
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </UiButton>
        <h3>{translate("角色目录", "Role directory")}</h3>
        <UiButton
          type="button"
          className="plain role-directory-create"
          disabled={disabled}
          onClick={() => {
            onClose();
            onEdit();
          }}
        >
          <Plus size={14} aria-hidden="true" />
          {translate("新建角色", "New role")}
        </UiButton>
      </div>
      <div className="role-directory-summary">
        {teamSession ? (
          <>
            <span>
              {selectedRoleCount
                ? translate(
                    "本轮已选 {0} 个角色",
                    "{0} roles selected for this run",
                    selectedRoleCount,
                  )
                : translate(
                    "{0} 个可自动调用",
                    "{0} available for automatic assignment",
                    automatic,
                  )}
              {participantCount > 0 &&
                translate(" · {0} 个已参与", " · {0} participating", participantCount)}
            </span>
            {onConcurrency && (
              <UiButton
                className="plain"
                type="button"
                disabled={disabled}
                aria-label={translate(
                  "当前会话并发设置",
                  "Current conversation concurrency settings",
                )}
                onClick={() => {
                  onClose();
                  onConcurrency();
                }}
              >
                <Settings2 size={14} aria-hidden="true" />
                {pending
                  ? translate("下轮并发", "Next round")
                  : translate("并发", "Concurrency")} ·{" "}
                {concurrencyLabel(pending ?? resolveTeamConcurrency(s, teamSession))}
              </UiButton>
            )}
          </>
        ) : (
          <span title={projectName}>
            {projectName || translate("会话独立目录", "Conversation directory")} ·{" "}
            {translate("本机", "This computer")}
          </span>
        )}
      </div>
      <SearchInput
        className="role-directory-search"
        autoFocus
        aria-label={translate("搜索角色", "Search roles")}
        placeholder={translate("搜索角色", "Search roles")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="popover-list">
        {visibleRoles.map(({ role, callable, description }) => {
          const chat = translate("与 {0} 对话", "Chat with {0}", role.name);
          const more = translate("更多操作 · {0}", "More actions · {0}", role.name);
          const checked = selected.includes(role.id);
          return (
            <div key={role.id} className="role-directory-row">
              <label className="role-directory-select">
                <Checkbox
                  aria-label={translate("选择角色 {0}", "Select role {0}", role.name)}
                  checked={checked}
                  disabled={disabled || (!callable && !checked)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((ids) =>
                      checked ? [...ids, role.id] : ids.filter((id) => id !== role.id),
                    );
                  }}
                />
                <Avatar avatar={role.avatar} name={role.name} size={24} />
                <strong className="role-directory-name" title={role.name}>
                  {role.name}
                </strong>
                <small className="role-directory-description" title={description}>
                  {description}
                </small>
              </label>
              <div className="role-directory-actions">
                <UiButton
                  type="button"
                  className="plain role-directory-chat"
                  title={chat}
                  aria-label={chat}
                  disabled={disabled || !callable}
                  onClick={() => {
                    onClose();
                    void openRoleConversation(role, workspaceId || "").catch((cause: unknown) =>
                      useHub.getState().notify(errorText(cause)),
                    );
                  }}
                >
                  <MessageCircle size={14} aria-hidden="true" />
                  {translate("对话", "Chat")}
                </UiButton>
                <Menu
                  label={more}
                  trigger={
                    <UiButton type="button" className="icon-button" aria-label={more} title={more}>
                      <MoreHorizontal size={16} aria-hidden="true" />
                    </UiButton>
                  }
                  contentClassName="role-directory-actions-menu"
                  items={[
                    {
                      label: translate("给此角色派活", "Assign a task to this role"),
                      disabled: disabled || !callable,
                      onSelect: () => {
                        onClose();
                        openRoleTaskDraft({
                          roleId: role.id,
                          workspaceId,
                          workspaceIds: session?.workspaceIds,
                          sourceSessionId: session?.id,
                        });
                      },
                    },
                    {
                      label: translate("工作记录与资料", "Work records and resources"),
                      onSelect: () => {
                        onClose();
                        useHub.getState().update({
                          page: "settings",
                          settingsTarget: { tab: "roles", itemId: role.id },
                        });
                      },
                    },
                    {
                      label: translate("编辑角色", "Edit role"),
                      disabled,
                      onSelect: () => {
                        onClose();
                        onEdit(role);
                      },
                    },
                  ]}
                />
              </div>
            </div>
          );
        })}
        {!visibleRoles.length && (
          <p className="popover-empty" role="status">
            {term
              ? translate("未找到匹配的角色", "No matching roles")
              : translate(
                  "没有可用角色，可先创建角色并配置 Agent",
                  "Create a role and configure an agent to get started",
                )}
          </p>
        )}
      </div>
      <div className="popover-footer role-directory-footer">
        {disabled && (
          <small>
            {translate("当前任务完成后可调整角色", "Adjust roles after the current task finishes")}
          </small>
        )}
        {!selectedRoles.length && (
          <UiButton
            type="button"
            className="secondary"
            disabled={disabled}
            onClick={() => onAssign([])}
          >
            {translate("自动分工", "Automatic assignment")}
          </UiButton>
        )}
        <UiButton
          type="button"
          className="primary"
          disabled={
            disabled || !selectedRoles.length || selectedRoles.some(({ callable }) => !callable)
          }
          onClick={() => onAssign(selectedRoles.map(({ role }) => role))}
        >
          {selectedRoles.length > 1
            ? translate("从 {0} 个角色中分工", "Plan with {0} selected roles", selectedRoles.length)
            : translate("使用此角色", "Use this role")}
        </UiButton>
      </div>
    </div>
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
            {resource?.name || translate("资源已移除", "Resource Removed")}
            <UiButton
              type="button"
              title={translate("移除引用 {0}", "Remove Reference {0}", resource?.name || id)}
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
  get rule() {
    return translate("文件引导", "File guide");
  },
  get knowledge() {
    return translate("知识库", "Knowledge base");
  },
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
  const inScope = workspaceResourceFilter(
    s.workspaces,
    s.libraryRoot,
    workspaceId ?? session?.workspaceId,
  );
  const available = catalog
    ? catalog.filter((resource) => resource.kind === kind)
    : s.resources.filter((resource) => resource.kind === kind && inScope(resource));
  const searchable = shouldShowSelectSearch(available.length);
  const resources = available.filter(
    (r) => !searchable || r.name.toLowerCase().includes(query.toLowerCase()),
  );
  const importResource = async () => {
    try {
      const path = await open({
        title: translate("添加{0}", "Add {0}", contextLabels[kind]),
        filters: [
          {
            name: translate("文档", "Document"),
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
      label={translate("添加{0}", "Add {0}", contextLabels[kind])}
      trigger={
        <UiButton
          type="button"
          className="context-picker-anchor"
          aria-label={translate("资源选择锚点", "Resource selection anchor")}
          tabIndex={-1}
        />
      }
    >
      <div className="popover-heading">
        {translate("添加", "Add")}
        {contextLabels[kind]}
      </div>
      {searchable && (
        <UiInput
          aria-label={translate("搜索资源", "Searching resources")}
          autoFocus
          placeholder={translate("搜索{0}", "Searching {0}", contextLabels[kind])}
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
            {translate("暂无", "None")}
            {contextLabels[kind]}
            {catalog
              ? translate("，可在执行电脑添加。", ". Add them on the execution computer.")
              : translate("，可从本地文档添加。", ". Add them from local documents.")}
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
          {translate("从文件添加…", "Add From File...")}
        </UiButton>
      )}
    </Popover>
  );
}
