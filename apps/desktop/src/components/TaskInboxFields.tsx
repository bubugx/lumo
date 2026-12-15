import { Input, Textarea } from "@lumo/ui";
import type { TaskInboxDraft, TaskInboxItem } from "@lumo/protocol/task-inbox";
import { useHub } from "../lib/store";
import { Select } from "./Select";

export function TaskInboxFields({
  draft,
  item,
  disabled,
  onChange,
}: {
  draft: TaskInboxDraft;
  item?: TaskInboxItem;
  disabled: boolean;
  onChange: <K extends keyof TaskInboxDraft>(key: K, value: TaskInboxDraft[K]) => void;
}) {
  const hub = useHub();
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
      <label className="inbox-field">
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
              ...hub.workspaces
                .filter((workspace) => !workspace.hidden)
                .map((workspace) => ({ value: workspace.id, label: workspace.name })),
            ]}
          />
        </div>
        <div className="inbox-field">
          <span>执行器</span>
          <Select
            label="执行器"
            value={draft.agentId}
            disabled={disabled}
            onValueChange={(value) => onChange("agentId", value)}
            options={hub.agents
              .filter((agent) =>
                hub.detections.some(
                  (detection) => detection.id === agent.id && detection.installed,
                ),
              )
              .map((agent) => ({ value: agent.id, label: agent.name }))}
          />
        </div>
      </div>
      <label className="inbox-field">
        <span>
          补充说明<small>可选</small>
        </span>
        <Textarea
          value={draft.note}
          maxLength={16000}
          onChange={(event) => onChange("note", event.target.value)}
          aria-label="补充说明"
          placeholder="补充范围、验收要求或注意事项…"
          disabled={disabled}
        />
      </label>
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
        <div className="inbox-field-grid">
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
          <div className="inbox-field">
            <span>模型配置</span>
            <Select
              label="模型配置"
              value={draft.profileId}
              disabled={disabled}
              onValueChange={(value) => onChange("profileId", value)}
              options={[
                { value: "", label: "CLI 默认模型" },
                ...hub.profiles.map((profile) => ({ value: profile.id, label: profile.name })),
              ]}
            />
          </div>
        </div>
      </details>
    </div>
  );
}
