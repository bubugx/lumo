import { t as translate } from "../lib/i18n";
import { workspaceResourceFilter } from "../lib/resource-scope";
import { useShallow } from "zustand/react/shallow";
import { Button as UiButton, Checkbox, Input as UiInput } from "@lumo/ui";
import { shouldShowSelectSearch } from "@lumo/ui/select";
import { useRef, useState, useSyncExternalStore } from "react";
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
import {
  availableRoles,
  callableRoles,
  MANUAL_ROLE_MENTION_PREFIX,
  roleReadiness,
} from "../lib/role-mode";
import { call, errorText } from "../lib/bridge";
import type { useComposerDraft } from "../lib/composer-draft";
import type { PermissionMode, Resource, Role, Session } from "../lib/types";
import { openRoleConversation } from "../lib/role-record-actions";
import { resolveTeamConcurrency, useNextTeamConcurrency } from "../lib/team-concurrency";
import { concurrencyLabel, TeamConcurrencyDialog } from "./TeamConcurrencyDialog";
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
export function RoleDirectory({
  session,
  draft,
  onAssign,
  onEdit,
  disabled,
}: {
  session: Session;
  draft: ReturnType<typeof useComposerDraft>;
  onAssign: (roles: Role[]) => void;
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
  const [selected, setSelected] = useState<string[]>([]);
  const [showConcurrency, setShowConcurrency] = useState(false);
  const pending = useNextTeamConcurrency((s) => s.get(session.id));
  const [open, setOpen] = useState(false);
  const assigning = useRef(false);
  const assigned = useSyncExternalStore(draft.subscribe, () =>
    draft
      .getDraft()
      .mentionIds.filter((id) => id.startsWith(MANUAL_ROLE_MENTION_PREFIX))
      .join("\n"),
  )
    .split("\n")
    .filter(Boolean);
  const assignedIds = new Set(assigned.map((id) => id.slice(MANUAL_ROLE_MENTION_PREFIX.length)));
  const available = s.roles.filter((r) => !r.archivedAt);
  const callable = new Set(callableRoles(s.roles, s.detections).map((role) => role.id));
  const automatic = availableRoles(s.roles, s.detections);
  const participants = new Set(session.teamRun?.tasks.map((task) => task.roleId));
  const active = available.filter((role) => participants.has(role.id));
  const assignedRoles = available.filter((role) => assignedIds.has(role.id));
  const previews = (
    assignedRoles.length ? assignedRoles : active.length ? active : available
  ).slice(0, 2);
  const toAssign = available.filter(
    (role) => selected.includes(role.id) && callable.has(role.id) && !assignedIds.has(role.id),
  );
  const searchable = shouldShowSelectSearch(available.length);
  const roles = available.filter(
    (role) => !searchable || role.name.toLowerCase().includes(query.toLowerCase()),
  );
  const directory = (
    <Popover
      label={translate("角色目录", "Role directory")}
      className="role-directory-popover"
      align="end"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setQuery("");
          setSelected([]);
        }
        setOpen(next);
      }}
      onCloseAutoFocus={(event) => {
        if (assigning.current) {
          assigning.current = false;
          event.preventDefault();
        }
      }}
      trigger={
        <UiButton
          type="button"
          className="plain role-directory-trigger"
          aria-label={
            assigned.length
              ? translate(
                  "查看角色目录，已指派 {0} 个角色",
                  "View role directory, {0} roles assigned",
                  assigned.length,
                )
              : translate(
                  "查看角色目录，{0} 个角色可自动调用{1}",
                  "View role directory, {0} characters can be automatically called {1}",
                  automatic.length,
                  pending
                    ? translate("，下轮并发{0}", "Next round, {0}", concurrencyLabel(pending))
                    : "",
                )
          }
          title={translate(
            "查看角色目录与并发设置",
            "View role directory and send parallel settings",
          )}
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
            {assigned.length
              ? translate("手动指派", "Manual assignment")
              : pending
                ? translate(
                    "下轮并发 · {0}",
                    "Next Round of Concurrency · {0}",
                    pending.mode === "custom" ? pending.limit : concurrencyLabel(pending),
                  )
                : translate("自动协作", "AutoCoordination")}
          </span>
          {(!pending || assigned.length > 0) && (
            <span className="role-directory-count" aria-hidden="true">
              {assigned.length || automatic.length}
            </span>
          )}
        </UiButton>
      }
    >
      <div className="popover-heading">
        {translate("角色目录", "Role directory")}
        <UiButton
          type="button"
          className="plain role-directory-create"
          onClick={() => {
            setOpen(false);
            onEdit();
          }}
        >
          <Plus size={15} />
          {translate("新建角色", "New role")}
        </UiButton>
      </div>
      <div className="role-directory-summary">
        <UiButton
          className="plain"
          type="button"
          aria-label={translate("当前会话并发设置", "Current session with settings")}
          onClick={() => {
            setOpen(false);
            setShowConcurrency(true);
          }}
        >
          <Settings2 size={13} />
          {pending
            ? translate("下轮并发", "Next concurrent")
            : translate("并发", "Concurrent")} ·{" "}
          {concurrencyLabel(pending ?? resolveTeamConcurrency(s, session))}
        </UiButton>
        <span>
          {automatic.length}
          {translate(" 个可自动调用", " One can be called automatically")}
          {active.length
            ? translate(
                " · {0} 个已参与",
                " ComposerControls. · {0} tasks participating",
                active.length,
              )
            : ""}
        </span>
      </div>
      {searchable && (
        <UiInput
          autoFocus
          aria-label={translate("搜索角色", "Search role")}
          placeholder={translate("搜索角色", "Search role")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="popover-list">
        {roles.map((r) => (
          <div key={r.id} className="role-directory-row">
            <label className="role-directory-select">
              <Checkbox
                aria-label={translate("选择角色 {0}", "Select role {0}", r.name)}
                checked={assignedIds.has(r.id) || selected.includes(r.id)}
                disabled={disabled || !callable.has(r.id) || assignedIds.has(r.id)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((ids) =>
                    checked ? [...ids, r.id] : ids.filter((id) => id !== r.id),
                  );
                }}
              />
              <Avatar avatar={r.avatar} name={r.name} size={24} />
              <span className="role-directory-identity">
                <strong>{r.name}</strong>
                <small>
                  {s.agents.find((a) => a.id === r.agentId)?.name} ·{" "}
                  {roleReadiness(r, s.detections)}
                </small>
                <small>
                  {session.teamRun?.tasks.filter(
                    (task) => task.roleId === r.id && task.status === "running",
                  ).length || 0}{" "}
                  {translate("项执行中 ·", " running ·")}{" "}
                  {r.execution?.allowedDeviceIds === undefined
                    ? translate("沿用会话电脑", "Use the session’s computer")
                    : translate(
                        "允许 {0} 台协作电脑",
                        "{0} computers are allowed to collaborate.",
                        r.execution.allowedDeviceIds.length,
                      )}
                </small>
                {(assignedIds.has(r.id) || participants.has(r.id)) && (
                  <small>
                    {assignedIds.has(r.id)
                      ? translate("已添加到任务", "Added to the task")
                      : translate("已参与", "Participating")}
                  </small>
                )}
              </span>
            </label>
            <UiButton
              type="button"
              className="icon-button"
              title={translate("与 {0} 对话", "Dialogue with {0}", r.name)}
              aria-label={translate("与 {0} 对话", "Dialogue with {0}", r.name)}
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
              title={translate(
                "查看 {0} 的工作记录与资料",
                "View work records and information on {0}",
                r.name,
              )}
              aria-label={translate(
                "查看 {0} 的工作记录与资料",
                "View work records and information on {0}",
                r.name,
              )}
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
              title={translate("编辑角色 {0}", "Edit Role {0}", r.name)}
              aria-label={translate("编辑角色 {0}", "Edit Role {0}", r.name)}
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
              ? translate("未找到匹配的角色", "No matching role found")
              : translate(
                  "没有可用角色，可先创建角色并配置 Agent",
                  "No role available, create a character and configure Agent",
                )}
          </p>
        )}
      </div>
      <div className="popover-footer role-directory-footer">
        <small>
          {disabled
            ? translate(
                "当前任务结束后可手动指派",
                "Manual assignment is available after the current task",
              )
            : translate("勾选角色可手动指派", "Select roles to assign them manually")}
        </small>
        <UiButton
          type="button"
          className="primary"
          disabled={disabled || !toAssign.length}
          onClick={() => {
            assigning.current = true;
            setOpen(false);
            onAssign(toAssign);
          }}
        >
          {toAssign.length
            ? translate("添加 {0} 个角色", "Add {0} roles", toAssign.length)
            : translate("添加到任务", "Add to task")}
        </UiButton>
      </div>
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
