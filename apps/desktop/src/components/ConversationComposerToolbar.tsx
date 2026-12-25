import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import type { initialAgentDiscovery } from "../lib/agent-detection";
import { useHub } from "../lib/store";
import { agentSelection } from "../lib/agent-selection";
import type { Agent, PermissionMode, Session } from "../lib/types";
import {
  ContextPicker,
  PermissionPicker,
  contextLabels,
  type ContextKind,
} from "./ComposerControls";
import { ModelPicker } from "./ModelPicker";
import { RefreshButton } from "./RefreshButton";
import { Menu, Select } from "./Select";

export function ComposerAddMenu({
  onPickFiles,
  onPickContext,
}: {
  onPickFiles: () => void;
  onPickContext?: (kind: ContextKind) => void;
}) {
  return (
    <Menu
      label="添加内容"
      trigger={<Plus size={19} />}
      items={[
        { label: "添加文件或图片", onSelect: onPickFiles },
        ...(onPickContext
          ? (Object.keys(contextLabels) as ContextKind[]).map((kind) => ({
              label: kind === "skill" ? "添加 Skill" : `添加${contextLabels[kind]}`,
              onSelect: () => onPickContext(kind),
            }))
          : []),
      ]}
    />
  );
}

export function ComposerToolbarLayout({
  add,
  permission,
  settings,
  device,
  children,
}: {
  add: ReactNode;
  permission: ReactNode;
  settings: ReactNode;
  device?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="composer-bottom conversation-toolbar">
      <div className="composer-add">{add}</div>
      {permission}
      <div className="conversation-toolbar-settings">
        {device}
        <span className="composer-spacer" />
        {settings}
      </div>
      {children}
    </div>
  );
}

export function ConversationComposerToolbar({
  session,
  agent,
  installed,
  discovery,
  permission,
  onPermissionChange,
  onPickFiles,
  contextKind,
  onContextKindChange,
  patch,
  onLeaveAgent,
  disabled = false,
  device,
  team,
  children,
}: {
  session?: Partial<
    Pick<
      Session,
      | "workspaceId"
      | "contextIds"
      | "providerInstanceId"
      | "nativeModel"
      | "profileId"
      | "reasoningEffort"
    >
  >;
  agent?: Agent;
  installed: Agent[];
  discovery?: ReturnType<typeof initialAgentDiscovery>;
  permission: PermissionMode;
  onPermissionChange: (mode: PermissionMode) => void;
  onPickFiles: () => void;
  contextKind: ContextKind | null;
  onContextKindChange: (kind: ContextKind | null) => void;
  patch: (data: Partial<Session>) => void;
  onLeaveAgent?: () => void;
  disabled?: boolean;
  device?: ReactNode;
  team?: ReactNode;
  children: ReactNode;
}) {
  return (
    <ComposerToolbarLayout
      add={
        <>
          <ComposerAddMenu onPickFiles={onPickFiles} onPickContext={onContextKindChange} />
          {contextKind && (
            <ContextPicker
              kind={contextKind}
              workspaceId={session?.workspaceId}
              selected={session?.contextIds || []}
              onChange={(contextIds) => patch({ contextIds, nativeIds: {} })}
              onClose={() => onContextKindChange(null)}
            />
          )}
        </>
      }
      permission={
        <PermissionPicker value={permission} onChange={onPermissionChange} disabled={disabled} />
      }
      device={device}
      settings={
        team ?? (
          <>
            <Select
              label="选择 Agent"
              value={agent?.id || ""}
              disabled={disabled}
              options={installed.map(({ id, name }) => ({ value: id, label: name }))}
              placeholder={
                discovery?.label ??
                (agent ? "当前 Agent 不可用" : installed.length ? "请选择 Agent" : "无可用 Agent")
              }
              onValueChange={(agentId) => {
                onLeaveAgent?.();
                patch({ agentId, ...agentSelection(agentId), nativeIds: {} });
              }}
            />
            {discovery?.retry && (
              <RefreshButton
                title="重新检测 Agent"
                aria-label="重新检测 Agent"
                onRefresh={() => useHub.getState().detect()}
              />
            )}
            <ModelPicker
              agent={agent ? { ...agent, instanceId: session?.providerInstanceId } : undefined}
              session={session}
              disabled={disabled}
              patch={patch}
            />
          </>
        )
      }
    >
      {children}
    </ComposerToolbarLayout>
  );
}
