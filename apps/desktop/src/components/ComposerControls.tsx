import { useShallow } from "zustand/react/shallow";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useState } from "react";
import {
  Check,
  Hand,
  Shield,
  ShieldAlert,
  FilePlus2,
  Plus,
  Pencil,
  Sparkles,
  BookOpen,
  FileText,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Popover } from "./Popover";
import { Avatar } from "./Avatar";
import { useHub } from "../lib/store";
import { call, errorText } from "../lib/bridge";
import type { PermissionMode, Resource, Role, Session } from "../lib/types";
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
}: {
  value: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  disabled?: boolean;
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
          {current.name}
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
        按当前 Agent 协议生效；人工问答仍会等待你的回复。
      </p>
    </Popover>
  );
}
export function MemberPicker({
  session,
  patch,
  onEdit,
  disabled,
}: {
  session: Session;
  patch: (data: Partial<Session>) => void;
  onEdit: (role?: Role) => void;
  disabled?: boolean;
}) {
  const s = useHub(
    useShallow((state) => ({
      agents: state.agents,
      detections: state.detections,
      roles: state.roles,
    })),
  );
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const roles = s.roles.filter(
    (r) =>
      s.detections.some((d) => d.id === r.agentId && d.installed) &&
      r.name.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <Popover
      label="选择团队成员"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <UiButton
          type="button"
          className="plain members-button"
          disabled={disabled}
          aria-label="选择团队成员"
        >
          <span className="member-mini-avatars">
            {s.roles
              .filter((r) => session.roleIds.includes(r.id))
              .slice(0, 3)
              .map((r) => (
                <i key={r.id}>
                  <Avatar avatar={r.avatar} name={r.name} size={20} />
                </i>
              ))}
          </span>
          {session.roleIds.length} 位成员
        </UiButton>
      }
    >
      <div className="popover-heading">
        团队成员{" "}
        <UiButton
          type="button"
          className="icon-button"
          title="新建团队角色"
          onClick={() => {
            setOpen(false);
            onEdit();
          }}
        >
          <Plus size={15} />
        </UiButton>
      </div>
      <UiInput
        autoFocus
        aria-label="搜索团队成员"
        placeholder="搜索成员"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="popover-list">
        {roles.map((r) => (
          <div key={r.id} className="member-picker-row">
            <UiButton
              type="button"
              role="menuitemcheckbox"
              aria-checked={session.roleIds.includes(r.id)}
              onClick={() =>
                patch({
                  roleIds: session.roleIds.includes(r.id)
                    ? session.roleIds.filter((id) => id !== r.id)
                    : [...session.roleIds, r.id],
                })
              }
            >
              <Avatar avatar={r.avatar} name={r.name} size={28} />
              <span>
                {r.name}
                <small>{s.agents.find((a) => a.id === r.agentId)?.name}</small>
              </span>
              {session.roleIds.includes(r.id) && <Check size={15} />}
            </UiButton>
            <UiButton
              type="button"
              className="icon-button"
              title={`编辑成员 ${r.name}`}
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
          <p className="popover-empty">没有可用成员，可先创建角色</p>
        )}
      </div>
      <small className="popover-footnote">
        按职责自动分工，共享执行结果；输入 @ 可指派成员。
      </small>
    </Popover>
  );
}
import { knowledgeExtensions } from "./KnowledgeLibrary";
export type ContextKind = "skill" | "rule" | "knowledge";
export const contextLabels = {
  skill: "Skill",
  rule: "文件引导",
  knowledge: "知识库",
};
export function ContextPicker({
  kind,
  selected,
  onChange,
  onClose,
}: {
  kind: ContextKind;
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
  const session = useHub((state) =>
    state.sessions.find((t) => t.id === state.activeSession),
  );
  const root = s.workspaces.find((w) => w.id === session?.workspaceId)?.path;
  const resources = s.resources.filter(
    (r) =>
      r.kind === kind &&
      ((root && r.path.startsWith(root + "/")) ||
        (s.libraryRoot && r.path.startsWith(s.libraryRoot + "/"))) &&
      r.name.toLowerCase().includes(query.toLowerCase()),
  );
  const importResource = async () => {
    try {
      const path = await open({
        title: `添加${contextLabels[kind]}`,
        filters: [
          {
            name: "文档",
            extensions:
              kind === "knowledge" ? knowledgeExtensions : ["md", "txt", "mdx"],
          },
        ],
      });
      if (!path || Array.isArray(path)) return;
      setBusy(true);
      const resource =
        kind === "knowledge"
          ? await call<Resource>("save_knowledge", {
              path: null,
              name: (path.split("/").pop() || "知识文档").replace(
                /\.[^.]+$/,
                "",
              ),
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
      <UiInput
        aria-label="搜索资源"
        autoFocus
        placeholder={`搜索${contextLabels[kind]}`}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="popover-list">
        {resources.map((r) => (
          <UiButton
            type="button"
            className="resource-choice"
            key={r.id}
            role="menuitemcheckbox"
            aria-checked={selected.includes(r.id)}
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
            暂无{contextLabels[kind]}，可从本地文档添加。
          </p>
        )}
      </div>
      <UiButton
        type="button"
        className="popover-action"
        disabled={busy}
        onClick={() => void importResource()}
      >
        <FilePlus2 size={15} />
        从文件添加…
      </UiButton>
    </Popover>
  );
}
