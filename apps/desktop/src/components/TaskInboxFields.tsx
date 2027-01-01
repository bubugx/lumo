import { t as translate } from "../lib/i18n";
import { projectRoots } from "../lib/projects";
import { useEffect, useId, useState } from "react";
import { Button, Input, Textarea, message } from "@lumo/ui";
import { FolderOpen } from "lucide-react";
import {
  taskInboxWorkspaceIds,
  taskInboxWorkspaceMode,
  type TaskAutomationSettings,
  type TaskDefaultsSettings,
  type TaskInboxDraft,
  type TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import { TaskProjectPicker } from "./TaskProjectPicker";
import { useHub } from "../lib/store";
import { Select } from "./Select";
import { ModelPicker } from "./ModelPicker";
import { ComputerModelPicker } from "./ComputerModelPicker";
import { useComputerConnection } from "./ComputerConversation";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import { TaskRoleFields } from "./TaskAutomation";
import { TaskInboxComposer } from "./TaskInboxComposer";
import { permissionModes } from "./ComposerControls";
import { useTaskAutomation, useTaskDefaults } from "../lib/task-inbox";
import { chooseDirectory, desktop, errorText } from "../lib/bridge";
import { taskInboxAgentOptions } from "../lib/task-inbox-availability";

export function TaskInboxFields({
  draft,
  item,
  disabled,
  onChange,
  computerId,
  remoteDefaultPermissionMode,
  taskDefaults: remoteDefaults,
  onImportingChange,
  assignedRole,
}: {
  draft: TaskInboxDraft;
  item?: TaskInboxItem;
  disabled: boolean;
  onChange: <K extends keyof TaskInboxDraft>(key: K, value: TaskInboxDraft[K]) => void;
  computerId?: string;
  remoteDefaultPermissionMode?: TaskAutomationSettings["defaultPermissionMode"];
  taskDefaults?: TaskDefaultsSettings;
  onImportingChange: (importing: boolean) => void;
  assignedRole?: { name: string; device: string; agent: string };
}) {
  const hub = useHub();
  const localDefaultPermissionMode = useTaskAutomation(
    (state) => state.settings?.defaultPermissionMode ?? "ask",
  );
  const localDefaults = useTaskDefaults((state) => state.settings);
  const taskDefaults = computerId ? remoteDefaults : localDefaults;
  const workspaceHintId = useId();
  const workspaceMode = taskInboxWorkspaceMode(draft);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [choosingProject, setChoosingProject] = useState(false);
  useEffect(() => {
    if (!desktop || computerId) return;
    void hub.detect().catch((reason) => hub.notify(errorText(reason)));
  }, [computerId, hub.detect, hub.notify]);
  const remote = useComputerConnection(computerId || "")?.snapshot;
  const defaultPermissionMode = computerId
    ? taskDefaults?.permissionMode || remoteDefaultPermissionMode
    : taskDefaults?.permissionMode || localDefaultPermissionMode;
  const defaultPermissionName = permissionModes.find(
    (mode) => mode.id === defaultPermissionMode,
  )?.name;
  const inheritedPermissionLabel = defaultPermissionName
    ? translate("跟随默认权限（{0}）", "Follow default permissions ({0})", defaultPermissionName)
    : translate("跟随默认权限", "Follow default permissions");
  const canInheritPermission =
    !computerId ||
    draft.permissionMode === "default" ||
    remote?.capabilities?.includes("task_default_permission_v1");
  const permissionLabel =
    draft.permissionMode === "default"
      ? inheritedPermissionLabel
      : permissionModes.find((mode) => mode.id === draft.permissionMode)?.name;
  const taskDefaultAgentId = taskDefaults?.agentId || "";
  const selectedAgentId = computerId ? computerReference(draft.agentId)?.id || "" : draft.agentId;
  const agentDefaults =
    !taskDefaultAgentId || taskDefaultAgentId === selectedAgentId ? taskDefaults : undefined;
  const workspaces = computerId
    ? (remote?.workspaces || []).map((workspace) => ({
        ...workspace,
        id: computerObjectId(computerId, workspace.id),
        hidden: false,
        path: "",
      }))
    : hub.workspaces;
  const agentOptions = computerId
    ? (remote?.agents || []).map((agent) => ({
        value: computerObjectId(computerId, agent.id),
        label: agent.name,
      }))
    : taskInboxAgentOptions(hub.agents, hub.detections);
  const agentInstalled = agentOptions.some((option) => option.value === draft.agentId);
  const agent = agentInstalled ? hub.agents.find((agent) => agent.id === draft.agentId) : undefined;
  return (
    <div className="inbox-fields">
      <label className="inbox-field">
        <span>{translate("任务名称", "Task name")}</span>
        <Input
          value={draft.title}
          maxLength={160}
          onChange={(event) => onChange("title", event.target.value)}
          placeholder={translate("需要完成什么？", "What needs to be done?")}
          aria-label={translate("任务名称", "Task name")}
          disabled={disabled}
        />
      </label>
      <label className="inbox-field inbox-instruction-field">
        <span>{translate("任务说明", "Task instructions")}</span>
        <Textarea
          className="inbox-instruction"
          value={draft.instruction}
          maxLength={64000}
          onChange={(event) => onChange("instruction", event.target.value)}
          aria-label={translate("任务说明", "Task instructions")}
          placeholder={translate(
            "描述目标、范围和验收要求…",
            "Description of objectives, scope and acceptance requirements...",
          )}
          disabled={disabled}
        />
      </label>
      <div className="inbox-agent-fields">
        <div className="inbox-field">
          <span>
            {translate("执行项目", "Project for the run")}
            {item?.projectRequired && <small>{translate("必选", "Selected")}</small>}
          </span>
          <TaskProjectPicker
            remote={!!computerId}
            value={taskInboxWorkspaceIds(draft)}
            workspaces={workspaces}
            disabled={disabled}
            choosing={choosingProject || choosingDirectory}
            onChange={(ids) => {
              onChange("workspaceId", ids[0] || "");
              onChange("workspaceIds", ids);
              if (!ids.length && workspaceMode === "worktree") onChange("workspaceMode", undefined);
              const previous = workspaces.find((workspace) => workspace.id === draft.workspaceId);
              if (ids[0] !== draft.workspaceId && draft.workspacePath === previous?.path)
                onChange("workspacePath", "");
            }}
            onBrowse={
              !computerId && desktop
                ? async () => {
                    setChoosingProject(true);
                    try {
                      const workspace = await hub.addWorkspace("directory");
                      if (!workspace) return;
                      const ids = [workspace.id];
                      onChange("workspaceId", ids[0]);
                      onChange("workspaceIds", ids);
                      onChange("workspacePath", "");
                      onChange("workspaceMode", undefined);
                    } finally {
                      setChoosingProject(false);
                    }
                  }
                : undefined
            }
          />
          {item?.projectRequired && !draft.workspaceId && (
            <small className="inbox-field-hint">
              {translate(
                "请选择执行项目后确认任务。",
                "Please select to confirm the task after executing the project.",
              )}
            </small>
          )}
        </div>
        {assignedRole ? (
          <div className="inbox-field">
            <span>{translate("指定角色", "Assigned role")}</span>
            <strong>{assignedRole.name}</strong>
            <small className="inbox-field-hint">
              {[assignedRole.device, assignedRole.agent].filter(Boolean).join(" · ")}
            </small>
            <small className="inbox-field-hint">
              {translate(
                "使用角色配置的执行器和模型。",
                "Uses the agent and model set on the role.",
              )}
            </small>
          </div>
        ) : (
          <>
            <div className="inbox-field">
              <span>{translate("执行器", "Agent")}</span>
              <Select
                label={translate("执行器", "Agent")}
                classes={{ menu: "select-content inbox-agent-menu" }}
                value={draft.agentId}
                placeholder={
                  draft.agentId
                    ? translate("原执行器不可用", "Original executor not available")
                    : agentOptions.length
                      ? translate("请选择执行器", "Please select the executor")
                      : translate(
                          "暂无已安装的执行器",
                          "There are currently no installed executors",
                        )
                }
                disabled={disabled}
                onValueChange={(value) => {
                  if (value === draft.agentId) return;
                  onChange("agentId", value);
                  onChange("profileId", "");
                  onChange("nativeModel", undefined);
                  onChange("reasoningEffort", undefined);
                }}
                options={agentOptions}
              />
            </div>
            {computerId ? (
              <ComputerModelPicker
                key={selectedAgentId}
                deviceId={computerId}
                agentId={agentInstalled ? selectedAgentId : ""}
                workspaceId={computerReference(draft.workspaceId)?.id}
                profileId={computerReference(draft.profileId)?.id || draft.profileId}
                nativeModel={draft.nativeModel}
                reasoningEffort={draft.reasoningEffort}
                inherited={agentDefaults}
                allowReasoning={remote?.capabilities?.includes("session_reasoning")}
                disabled={disabled}
                onChange={(patch) => {
                  onChange(
                    "profileId",
                    patch.profileId ? computerObjectId(computerId, patch.profileId) : "",
                  );
                  onChange("nativeModel", patch.nativeModel);
                  onChange("reasoningEffort", patch.reasoningEffort);
                }}
              />
            ) : (
              <ModelPicker
                agent={agent}
                warmAgents={false}
                session={draft}
                inherited={agentDefaults}
                disabled={disabled || !agent}
                variant="form"
                patch={(patch) => {
                  for (const key of ["profileId", "nativeModel", "reasoningEffort"] as const)
                    if (key === "profileId" && key in patch) onChange(key, patch[key] || "");
                    else if (key !== "profileId" && key in patch) onChange(key, patch[key]);
                }}
              />
            )}
          </>
        )}
      </div>
      <TaskInboxComposer
        draft={draft}
        disabled={disabled}
        computerId={computerId}
        onChange={onChange}
        onImportingChange={onImportingChange}
      />
      {[...new Set([...(item?.requiredParameters || []), ...Object.keys(draft.parameters)])].map(
        (key) => (
          <label className="inbox-field" key={key}>
            <span>
              {key}
              <small>
                {item?.requiredParameters.includes(key)
                  ? translate("必填", "Required")
                  : translate("参数", "Parameters")}
              </small>
            </span>
            <Input
              value={draft.parameters[key] || ""}
              maxLength={4000}
              disabled={disabled}
              aria-label={key}
              onChange={(event) =>
                onChange("parameters", { ...draft.parameters, [key]: event.target.value })
              }
            />
          </label>
        ),
      )}
      <details className="inbox-execution-settings inbox-workspace-settings">
        <summary>
          {translate("高级选项", "Advanced Options")}
          <span>{permissionLabel}</span>
        </summary>
        <div className="inbox-execution-core-grid">
          <div className="inbox-field">
            <span>{translate("执行位置", "Execute Location")}</span>
            <Select
              label={translate("执行位置", "Execute Location")}
              value={workspaceMode}
              disabled={disabled || choosingDirectory || choosingProject}
              options={[
                {
                  value: "project",
                  label: draft.workspaceId
                    ? translate("直接在项目执行", "Execute directly in the project")
                    : translate("自动创建任务目录", "Create task directory automatically"),
                },
                {
                  value: "worktree",
                  label: translate("创建独立 worktree", "Create an independent worktree"),
                  disabled:
                    !draft.workspaceId ||
                    (!computerId &&
                      !projectRoots(
                        hub.workspaces.find((w) => w.id === draft.workspaceId) || {
                          id: "",
                          name: "",
                          path: "",
                        },
                      ).length),
                },
                {
                  value: "custom",
                  label: translate("自定义工作目录", "Customize the workspace directory"),
                },
              ]}
              onValueChange={(value) => {
                onChange("workspaceMode", value as TaskInboxDraft["workspaceMode"]);
                if (value !== "custom") onChange("workspacePath", "");
              }}
            />
            <p className="inbox-field-hint" id={workspaceHintId}>
              {workspaceMode === "custom"
                ? computerId
                  ? translate(
                      "请填写执行电脑上的绝对路径。",
                      "Please fill in the absolute path to execute the computer.",
                    )
                  : translate(
                      "选择或填写任务实际执行的工作目录。",
                      "Selects or completes a work directory of the tasks actually performed.",
                    )
                : workspaceMode === "worktree"
                  ? translate(
                      "从项目已提交的 Git 版本自动创建独立 worktree，无需选择目录。",
                      "Automatically create independent worktrees from the Git version of submitted projects without choosing directories.",
                    )
                  : draft.workspaceId
                    ? translate(
                        "使用项目关联目录；未关联目录时使用项目数据目录。",
                        "Use the project association directory; use the project data directory if it is not linked.",
                      )
                    : translate(
                        "未选择项目时自动创建任务目录，无需选择目录。",
                        "Automatically create a task directory when no project is selected, no need to choose a directory.",
                      )}
            </p>
          </div>
          <div className="inbox-field">
            <span>{translate("操作权限", "Operation Permissions")}</span>
            <Select
              label={translate("操作权限", "Operation Permissions")}
              value={draft.permissionMode}
              disabled={disabled}
              onValueChange={(value) =>
                onChange("permissionMode", value as TaskInboxDraft["permissionMode"])
              }
              options={[
                ...(canInheritPermission
                  ? [{ value: "default", label: inheritedPermissionLabel }]
                  : []),
                ...permissionModes.map((mode) => ({ value: mode.id, label: mode.name })),
              ]}
            />
          </div>
        </div>
        {workspaceMode === "custom" && (
          <div className="inbox-field">
            <span>{translate("运行工作目录", "Run Work Directory")}</span>
            <div className="inbox-workspace-input">
              <Input
                aria-label={translate("运行工作目录", "Run Work Directory")}
                aria-describedby={workspaceHintId}
                value={draft.workspacePath || ""}
                maxLength={16000}
                placeholder={
                  computerId
                    ? translate(
                        "填写执行电脑上的绝对路径",
                        "Fill in the absolute path to execute the computer",
                      )
                    : translate("选择或填写绝对路径", "Select or fill in absolute path")
                }
                disabled={disabled || choosingDirectory || choosingProject}
                onChange={(event) => {
                  onChange("workspaceMode", "custom");
                  onChange("workspacePath", event.target.value);
                }}
              />
              {!computerId && desktop && (
                <Button
                  type="button"
                  className="secondary"
                  aria-label={translate("选择运行工作目录", "Select Run Work Directory")}
                  disabled={disabled || choosingDirectory || choosingProject}
                  loading={choosingDirectory}
                  onClick={async () => {
                    setChoosingDirectory(true);
                    try {
                      const path = await chooseDirectory(
                        translate("选择任务运行工作目录", "Select Task Run Work Directory"),
                      );
                      if (path) {
                        onChange("workspaceMode", "custom");
                        onChange("workspacePath", path);
                      }
                    } catch (reason) {
                      message(errorText(reason), "error");
                    } finally {
                      setChoosingDirectory(false);
                    }
                  }}
                >
                  <FolderOpen size={15} />
                  {translate("选择文件夹", "Select Folder")}
                </Button>
              )}
            </div>
          </div>
        )}
        {!item && !assignedRole && (
          <TaskRoleFields
            draft={draft}
            deviceId={computerId}
            defaults={taskDefaults}
            disabled={disabled}
            onChange={onChange}
          />
        )}
      </details>
    </div>
  );
}
