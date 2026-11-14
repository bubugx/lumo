import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useState, useEffect } from "react";
import {
  Clock3,
  Plus,
  Play,
  Pause,
  Pencil,
  ArrowUpRight,
  Trash2,
} from "lucide-react";
import { useHub } from "../lib/store";
import { uid, errorText } from "../lib/bridge";
import type { ScheduledTask } from "../lib/types";
import {
  runScheduledTask,
  saveScheduledTask,
  setScheduledTaskEnabled,
  deleteScheduledTask,
  isScheduledTaskBusy,
  scheduledRunState,
  refreshScheduledRuns,
  resolveUnacceptedScheduledRun,
} from "../lib/schedules";
import { sessionBusy } from "../lib/sessions";
import { normalizePermissionMode } from "../lib/permission-preferences";
const permissions = [
  { value: "ask", label: "请求批准" },
  { value: "auto", label: "自动审批" },
  { value: "full", label: "完全访问" },
];
const permissionLabel = (value: unknown) =>
  permissions.find((p) => p.value === normalizePermissionMode(value))!.label;
import { Modal } from "./Modal";
import { Select } from "./Select";
import { DateTimePicker } from "./DateTimePicker";
import { TimePicker } from "./TimePicker";
import { ModelPicker } from "./ModelPicker";
import { RichEditor } from "./RichEditor";
import { builtinCommands, type AgentCommand } from "../lib/commands";
import { call, desktop } from "../lib/bridge";
const statusLabels: Record<string, string> = {
  thinking: "执行中",
  approval: "等待批准",
  completed: "已完成",
  error: "失败",
  cancelled: "已停止",
  idle: "待执行",
};
export function SchedulesPage() {
  const s = useHub();
  const [deleting, setDeleting] = useState<ScheduledTask | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const perform = async (action: () => Promise<void>) => {
    setPending(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };
  const [editing, setEditing] = useState<ScheduledTask | null>(null);
  const create = () =>
    setEditing({
      id: uid(),
      name: "",
      prompt: "",
      agentId: s.detections.find((d) => d.installed)?.id || "",
      profileId: "",
      workspaceId: "",
      permissionMode: normalizePermissionMode(s.defaultPermissionMode),
      frequency: "daily",
      time: "09:00",
      intervalMinutes: 60,
      nextRun: 0,
      enabled: true,
      runs: [],
    });
  const openSession = (id: string) => {
    const t = s.sessions.find((t) => t.id === id);
    if (t)
      s.update({
        activeSession: id,
        activeWorkspace: t.workspaceId,
        page: "workbench",
      });
  };
  return (
    <div className="schedules-page">
      <div className="page-heading">
        <div>
          <h1>定时任务</h1>
          <p>让 Agent 按计划处理重复的工作。</p>
        </div>
        <UiButton className="primary" onClick={create}>
          <Plus size={16} />
          新建任务
        </UiButton>
      </div>
      <p className="schedule-runtime-note">
        Lumo
        运行时按本机时间执行。退出或休眠期间尚未触发的到期任务，恢复后补跑一次。若保存触发后、启动
        Agent 前退出，可能漏执行；不保证严格执行一次。
      </p>
      {!(s.schedules || []).length && (
        <Empty title="安排下一件事" description="在指定时间开始任务，或设置定期执行。">
          <UiButton className="secondary" onClick={create}>
            创建定时任务
          </UiButton>
        </Empty>
      )}
      {error && (
        <div>
          <MessageFeedback>{error}</MessageFeedback>
          <UiButton
            className="secondary"
            disabled={pending}
            onClick={() => void perform(() => s.save())}
          >
            重试保存当前状态
          </UiButton>
        </div>
      )}
      {(s.schedules || []).map((t) => (
        <article className="schedule-card" key={t.id}>
          <div className="schedule-title">
            <Clock3 size={17} />
            <div>
              <strong>{t.name}</strong>
              <small>
                {t.enabled
                  ? `下次执行：${new Date(t.nextRun).toLocaleString("zh-CN")}`
                  : t.frequency === "once" && t.lastTriggeredAt
                    ? "一次性已触发（不代表执行成功）"
                    : "已暂停"}{" "}
                ·{" "}
                {s.agents.find((a) => a.id === t.agentId)?.name ||
                  "Agent 不可用"}{" "}
                · {permissionLabel(t.permissionMode)}
              </small>
            </div>
            <UiButton
              className="icon-button"
              title={`立即运行 ${t.name}`}
              disabled={pending || isScheduledTaskBusy(t.id)}
              onClick={() => void perform(() => runScheduledTask(t.id, true))}
            >
              <Play size={15} />
            </UiButton>
            <UiButton
              className="icon-button"
              title={t.enabled ? `暂停 ${t.name}` : `启用 ${t.name}`}
              disabled={pending}
              onClick={() =>
                void perform(() => setScheduledTaskEnabled(t.id, !t.enabled))
              }
            >
              {t.enabled ? <Pause size={15} /> : <Clock3 size={15} />}
            </UiButton>
            <UiButton
              className="icon-button"
              title={`编辑 ${t.name}`}
              onClick={() => setEditing(t)}
            >
              <Pencil size={15} />
            </UiButton>
            <UiButton
              className="icon-button"
              title={`删除 ${t.name}`}
              disabled={pending}
              onClick={() => {
                setError("");
                setDeleting(t);
              }}
            >
              <Trash2 size={15} />
            </UiButton>
          </div>
          <p className="schedule-prompt">{t.prompt}</p>
          {t.runs.some((r) => r.dispatchState === "unknown") && (
            <UiButton
              className="secondary"
              disabled={pending}
              onClick={() => void perform(refreshScheduledRuns)}
            >
              重新核对执行记录
            </UiButton>
          )}
          {t.runs.length > 0 && (
            <details>
              <summary>执行记录 · {t.runs.length}</summary>
              {t.runs.map((r) => {
                const session = s.sessions.find((x) => x.id === r.sessionId);
                const state = scheduledRunState(r, session);
                return (
                  <div key={r.id}>
                    <UiButton
                      className="schedule-run"
                      onClick={() => openSession(r.sessionId)}
                      disabled={!s.sessions.some((x) => x.id === r.sessionId)}
                    >
                      <span>{new Date(r.started).toLocaleString("zh-CN")}</span>
                      <span>
                        {session && sessionBusy(session) && state.dispatchState
                          ? session.status === "approval"
                            ? "等待批准"
                            : "执行中"
                          : state.dispatchState === "not-started"
                            ? "未启动"
                            : state.dispatchState === "unknown"
                              ? "派发待核对"
                              : statusLabels[state.status] || "状态未知"}
                      </span>
                      <span>
                        {r.permissionMode
                          ? permissionLabel(r.permissionMode)
                          : "历史权限未记录"}
                      </span>
                      <ArrowUpRight size={13} />
                    </UiButton>
                    {state.dispatchState === "unknown" && (
                      <UiButton
                        className="text-button"
                        disabled={pending}
                        onClick={() =>
                          void perform(() =>
                            resolveUnacceptedScheduledRun(t.id, r.id),
                          )
                        }
                      >
                        核对未接纳并封存旧会话
                      </UiButton>
                    )}
                    {r.resolution && (
                      <p className="schedule-runtime-note">
                        核对依据：
                        {r.resolution.source === "execution"
                          ? "宿主持续任务"
                          : r.resolution.source === "command"
                            ? "宿主命令回执"
                            : "宿主未接纳封存"}
                        {" · "}
                        {r.resolution.id}
                        {" · "}
                        {r.resolution.state}
                        {r.resolution.revision !== undefined
                          ? ` · 版本 ${r.resolution.revision}`
                          : ""}
                      </p>
                    )}
                    {state.detail && (
                      <p className="schedule-runtime-note">{state.detail}</p>
                    )}
                  </div>
                );
              })}
            </details>
          )}
        </article>
      ))}
      {deleting && (
        <Modal
          title="删除定时计划"
          onClose={() => {
            if (!pending) setDeleting(null);
          }}
        >
          <p>
            删除「{deleting.name}
            」的未来计划及卡片内运行索引。原会话与结果保留，可从会话列表查看。此操作不会停止运行中的任务。
          </p>
          {error && (
            <MessageFeedback>{error}</MessageFeedback>
          )}
          <div className="form-actions">
            <UiButton
              className="secondary"
              disabled={pending}
              onClick={() => setDeleting(null)}
            >
              取消
            </UiButton>
            <UiButton
              className="primary"
              disabled={pending}
              onClick={() =>
                void perform(async () => {
                  await deleteScheduledTask(deleting.id);
                  setDeleting(null);
                })
              }
            >
              {pending ? "正在保存…" : "删除计划"}
            </UiButton>
          </div>
        </Modal>
      )}
      {editing && (
        <ScheduleForm task={editing} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
function ScheduleForm({
  task,
  onClose,
}: {
  task: ScheduledTask;
  onClose: () => void;
}) {
  const s = useHub();
  const [original, setOriginal] = useState(() =>
    s.schedules?.find((t) => t.id === task.id),
  );
  const [value, setValue] = useState({
    ...task,
    permissionMode: normalizePermissionMode(task.permissionMode),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const patch = (data: Partial<ScheduledTask>) =>
    setValue((v) => ({ ...v, ...data }));
  const agent=s.agents.find(a=>a.id===value.agentId);
  const project=s.workspaces.find(w=>w.id===value.workspaceId);
  const [commands,setCommands]=useState<AgentCommand[]>([]);
  useEffect(()=>{
    let alive=true; const base=builtinCommands(agent?.protocol);setCommands(base);
    if(desktop && project) void call<AgentCommand[]>("agent_commands",{cwd:project.path,protocol:agent?.protocol||""}).then(items=>{if(alive)setCommands([...base,...items.filter(c=>!base.some(b=>b.name===c.name))]);}).catch(e=>{if(alive)setError(errorText(e));});
    return ()=>{alive=false;};
  },[agent?.id,project?.id]);
  const resources=s.resources.filter(r=>(project&&r.path.startsWith(project.path+"/"))||(s.libraryRoot&&r.path.startsWith(s.libraryRoot+"/")));
  return (
    <Modal
      title={task.name ? "编辑定时任务" : "新建定时任务"}
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (saving) return;
          setSaving(true);
          setError("");
          try {
            await saveScheduledTask({...value, commands}, original);
            onClose();
          } catch (e) {
            if (!original)
              setOriginal(
                useHub.getState().schedules?.find((t) => t.id === task.id),
              );
            setError(errorText(e));
          } finally {
            setSaving(false);
          }
        }}
      >
        <label>
          任务名称
          <UiInput
            required
            aria-label="任务名称"
            value={value.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder="例如：每天检查项目状态"
          />
        </label>
        <div className="schedule-prompt-field">
          <span>任务指令</span>
          <div className="schedule-rich-editor"><RichEditor label="定时任务指令" submitOnEnter={false} value={value.prompt} onChange={(prompt,ids)=>patch({prompt,mentionIds:[...new Set([...(value.mentionIds||[]),...ids])]})} onSubmit={()=>{}} onFiles={()=>setError("定时任务请通过 @ 引用知识库或项目资源")} placeholder="输入任务，@ 引用知识库，/ 选择指令或 Skill…" resources={resources.map(r=>({id:"resource:"+r.id,name:r.name,kind:r.kind,description:r.kind==="knowledge"?"引用知识库":"引用 "+r.kind}))} commands={commands}/></div>
          {!!value.mentionIds?.length && <div className="schedule-references">{value.mentionIds.filter(id=>id.startsWith("resource:")).map(id=><span className="context-chip" key={id}>{s.resources.find(r=>r.id===id.slice(9))?.name || "资源已移除"}<UiButton type="button" title="移除资源引用" onClick={()=>patch({mentionIds:value.mentionIds?.filter(x=>x!==id)})}>×</UiButton></span>)}</div>}
        </div>
        <div className="form-row">
          <label>
            Agent
            <Select
              label="定时任务 Agent"
              value={value.agentId}
              options={s.agents
                .filter((a) =>
                  s.detections.some((d) => d.id === a.id && d.installed),
                )
                .map((a) => ({ value: a.id, label: a.name }))}
              onValueChange={(agentId) => patch({ agentId, profileId: "", nativeModel: undefined, reasoningEffort: undefined })}
            />
          </label>
        </div>
        <ModelPicker agent={agent} variant="form" session={value} disabled={saving} patch={data=>patch({
            ...("profileId" in data ? {profileId:data.profileId!} : {}),
            ...("nativeModel" in data ? {nativeModel:data.nativeModel} : {}),
            ...("reasoningEffort" in data ? {reasoningEffort:data.reasoningEffort} : {}),
          })} />
        <label>
          执行权限
          <Select
            label="定时任务权限"
            value={value.permissionMode}
            options={permissions}
            onValueChange={(permissionMode) =>
              patch({ permissionMode: normalizePermissionMode(permissionMode) })
            }
          />
        </label>
        <p className="schedule-runtime-note">
          {value.permissionMode === "ask"
            ? "请求批准：需要审批时会等待你在原会话处理，可能无法无人值守完成。"
            : value.permissionMode === "full"
              ? "完全访问：允许 Agent 按其完全访问模式执行，请确认任务指令与工作目录。"
              : "自动审批：按 Agent 的自动审批策略执行，部分操作仍可能需要批准。"}
          权限保存到计划，每次运行保留初始权限记录。具体审批与沙箱行为由所选
          Agent 决定；暂停仅停止未来触发，当前任务请在原会话停止。
        </p>
        <label>
          项目（可选）
          <Select
            label="定时任务项目"
            value={value.workspaceId}
            options={[
              { value: "", label: "不关联项目" },
              ...s.workspaces.map((w) => ({ value: w.id, label: w.name })),
            ]}
            onValueChange={(workspaceId) => patch({ workspaceId })}
          />
        </label>
        <div className="form-row">
          <label>
            重复
            <Select
              label="重复频率"
              value={value.frequency}
              options={[
                { value: "once", label: "仅一次" },
                { value: "daily", label: "每天" },
                { value: "weekdays", label: "工作日" },
                { value: "interval", label: "固定间隔" },
              ]}
              onValueChange={(frequency) =>
                patch({
                  frequency: frequency as ScheduledTask["frequency"],
                  time:
                    frequency === "once"
                      ? new Date(
                          Date.now() +
                            3600000 -
                            new Date().getTimezoneOffset() * 60000,
                        )
                          .toISOString()
                          .slice(0, 16)
                      : "09:00",
                })
              }
            />
          </label>
          <label>
            {value.frequency === "interval" ? "间隔（分钟）" : "执行时间"}
            {value.frequency === "interval" ? (
              <UiInput
                type="number"
                min={1}
                required
                aria-label="间隔分钟"
                value={value.intervalMinutes || ""}
                onChange={(e) =>
                  patch({
                    intervalMinutes: Number(e.target.value),
                  })
                }
              />
            ) : (
              value.frequency === "once" ? <DateTimePicker label="执行时间" value={value.time} onChange={time=>patch({time})}/> : <TimePicker value={value.time} onChange={time=>patch({time})}/>

            )}
          </label>
        </div>
        {error && (
          <MessageFeedback>{error}</MessageFeedback>
        )}
        <div className="form-actions">
          <UiButton
            type="button"
            className="secondary"
            disabled={saving}
            onClick={onClose}
          >
            取消
          </UiButton>
          <UiButton type="submit" className="primary" disabled={saving}>
            {saving ? "正在保存…" : "保存任务"}
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
