import { useId, useState } from "react";
import { Button, Input, Textarea, message } from "@lumo/ui";
import { FolderOpen } from "lucide-react";
import type { TaskInboxDraft, TaskInboxItem } from "@lumo/protocol/task-inbox";
import { useHub } from "../lib/store";
import { Select } from "./Select";
import { ModelPicker } from "./ModelPicker";
import { ComputerModelPicker } from "./ComputerModelPicker";
import { useComputerConnection } from "./ComputerConversation";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import { TaskAutomationFields } from "./TaskAutomation";
import { TaskInboxComposer } from "./TaskInboxComposer";
import { chooseDirectory, desktop, errorText } from "../lib/bridge";

export function TaskInboxFields({
  draft,
  item,
  disabled,
  onChange,
  computerId,
  onImportingChange,
}: {
  draft: TaskInboxDraft;
  item?: TaskInboxItem;
  disabled: boolean;
  onChange: <K extends keyof TaskInboxDraft>(key: K, value: TaskInboxDraft[K]) => void;
  computerId?: string;
  onImportingChange: (importing: boolean) => void;
}) {
  const hub = useHub();
  const workspaceHintId = useId();
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const remote = useComputerConnection(computerId || "")?.snapshot;
  const workspaces = computerId
    ? (remote?.workspaces || []).map((workspace) => ({
        ...workspace,
        id: computerObjectId(computerId, workspace.id),
        hidden: false,
      }))
    : hub.workspaces;
  const agents = computerId
    ? (remote?.agents || []).map((agent) => ({
        ...agent,
        id: computerObjectId(computerId, agent.id),
      }))
    : hub.agents.filter((agent) =>
        hub.detections.some((detection) => detection.id === agent.id && detection.installed),
      );
  return (
    <div className="inbox-fields">
      <label className="inbox-field">
        <span>任务名称</span>
        <Input
          value={draft.title}
          maxLength={160}
          onChange={(event) => onChange("title", event.target.value)}
          placeholder="需要完成什么？"
          aria-label="任务名称"
          disabled={disabled}
        />
      </label>
      <label className="inbox-field inbox-instruction-field">
        <span>任务说明</span>
        <Textarea
          className="inbox-instruction"
          value={draft.instruction}
          maxLength={64000}
          onChange={(event) => onChange("instruction", event.target.value)}
          aria-label="任务说明"
          placeholder="描述目标、范围和验收要求…"
          disabled={disabled}
        />
      </label>
      <div className="inbox-field-grid">
        <div className="inbox-field">
          <span>执行项目{item?.projectRequired && <small>必选</small>}</span>
          <Select
            label="执行项目"
            value={draft.workspaceId}
            onValueChange={(value) => onChange("workspaceId", value)}
            disabled={disabled}
            options={[
              { value: "", label: item?.projectRequired ? "请选择项目" : "独立任务" },
              ...workspaces
                .filter((workspace) => !workspace.hidden)
                .map((workspace) => ({ value: workspace.id, label: workspace.name })),
            ]}
          />
          {item?.projectRequired && !draft.workspaceId && (
            <small className="inbox-field-hint">请选择执行项目后确认任务。</small>
          )}
        </div>
        <div className="inbox-field">
          <span>执行器</span>
          <Select
            label="执行器"
            value={draft.agentId}
            disabled={disabled}
            onValueChange={(value) => {
              if (value === draft.agentId) return;
              onChange("agentId", value);
              onChange("profileId", "");
              onChange("nativeModel", undefined);
              onChange("reasoningEffort", undefined);
            }}
            options={agents.map((agent) => ({ value: agent.id, label: agent.name }))}
          />
        </div>
      </div>
      <div className="inbox-field">
        <span>运行工作目录</span>
        <div className="inbox-workspace-input">
          <Input
            aria-label="运行工作目录"
            aria-describedby={workspaceHintId}
            value={draft.workspacePath || ""}
            maxLength={16000}
            placeholder="留空，由 Lumo 自动创建独立工作区"
            disabled={disabled || choosingDirectory}
            onChange={(event) => onChange("workspacePath", event.target.value)}
          />
          {!computerId && desktop && (
            <Button
              type="button"
              className="secondary"
              aria-label="选择运行工作目录"
              disabled={disabled || choosingDirectory}
              loading={choosingDirectory}
              onClick={async () => {
                setChoosingDirectory(true);
                try {
                  const path = await chooseDirectory("选择任务运行工作目录");
                  if (path) onChange("workspacePath", path);
                } catch (reason) {
                  message(errorText(reason), "error");
                } finally {
                  setChoosingDirectory(false);
                }
              }}
            >
              <FolderOpen size={15} />
              选择文件夹
            </Button>
          )}
        </div>
        <p className="inbox-field-hint" id={workspaceHintId}>
          {draft.workspacePath?.trim()
            ? "直接在指定目录运行；目录不存在时创建。已有项目目录须属于所选项目，空目录会建立项目 worktree。该目录由你管理，清理或删除任务都会保留。"
            : "项目任务从已提交的 Git 版本创建独立 worktree，独立任务创建专用文件夹。重试与返工复用原目录。"}
          {computerId && " 请填写执行电脑上的绝对路径。"}
        </p>
      </div>
      {computerId ? (
        <ComputerModelPicker
          deviceId={computerId}
          agentId={computerReference(draft.agentId)?.id || ""}
          workspaceId={computerReference(draft.workspaceId)?.id}
          profileId={computerReference(draft.profileId)?.id || ""}
          nativeModel={draft.nativeModel}
          disabled={disabled}
          onChange={(patch) => {
            onChange(
              "profileId",
              patch.profileId ? computerObjectId(computerId, patch.profileId) : "",
            );
            onChange("nativeModel", patch.nativeModel);
          }}
        />
      ) : (
        <ModelPicker
          agent={hub.agents.find((agent) => agent.id === draft.agentId)}
          session={draft}
          disabled={disabled}
          variant="form"
          patch={(patch) => {
            for (const key of ["profileId", "nativeModel", "reasoningEffort"] as const)
              if (key === "profileId" && key in patch) onChange(key, patch[key] || "");
              else if (key !== "profileId" && key in patch) onChange(key, patch[key]);
          }}
        />
      )}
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
              <small>{item?.requiredParameters.includes(key) ? "必填" : "参数"}</small>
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
      <TaskAutomationFields draft={draft} item={item} disabled={disabled} onChange={onChange} />
      <details className="inbox-execution-settings">
        <summary>
          执行设置
          <span>
            {draft.permissionMode === "ask"
              ? "请求批准"
              : draft.permissionMode === "auto"
                ? "自动审批"
                : "完全访问"}
          </span>
        </summary>
        <div className="inbox-field">
          <span>操作权限</span>
          <Select
            label="操作权限"
            value={draft.permissionMode}
            disabled={disabled}
            onValueChange={(value) =>
              onChange("permissionMode", value as TaskInboxDraft["permissionMode"])
            }
            options={[
              { value: "ask", label: "请求批准" },
              { value: "auto", label: "自动审批" },
              { value: "full", label: "完全访问" },
            ]}
          />
        </div>
      </details>
    </div>
  );
}
