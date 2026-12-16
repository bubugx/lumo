import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { agentSelection } from "../lib/agent-selection";
import type { Agent, PermissionMode, Session } from "../lib/types";
import { ContextPicker, PermissionPicker, type ContextKind } from "./ComposerControls";
import { ModelPicker } from "./ModelPicker";
import { ProviderInstancePicker } from "./ProviderAccounts";
import { Menu, Select } from "./Select";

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
          <Menu
            label="添加内容"
            trigger={<Plus size={19} />}
            items={[
              { label: "添加文件或图片", onSelect: onPickFiles },
              { label: "添加 Skill", onSelect: () => onContextKindChange("skill") },
              { label: "添加文件引导", onSelect: () => onContextKindChange("rule") },
              { label: "添加知识库", onSelect: () => onContextKindChange("knowledge") },
            ]}
          />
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
              options={[
                ...installed.map(({ id, name }) => ({ value: id, label: name })),
                ...(agent && !installed.some((a) => a.id === agent.id)
                  ? [{ value: agent.id, label: agent.name, disabled: true }]
                  : []),
              ]}
              placeholder="无可用 Agent"
              onValueChange={(agentId) => {
                onLeaveAgent?.();
                patch({ agentId, ...agentSelection(agentId), nativeIds: {} });
              }}
            />
            <ProviderInstancePicker
              agent={agent}
              value={session?.providerInstanceId}
              disabled={disabled}
              onChange={(providerInstanceId) =>
                patch({ providerInstanceId, nativeModel: undefined, reasoningEffort: undefined })
              }
            />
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
