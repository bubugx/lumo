import { useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox, ErrorState, Input, Textarea, message } from "@lumo/ui";
import { MoreHorizontal, Pause, Play, X } from "lucide-react";
import type {
  TaskAutomation,
  TaskAutomationSettings,
  TaskInboxDraft,
  TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import { call, errorText, uid } from "../lib/bridge";
import { computerRequest } from "../lib/computer-workspace";
import { useComputerTasks } from "../lib/computer-tasks";
import { computerReference } from "../lib/computer-identity";
import { useHub } from "../lib/store";
import { saveTaskAutomation, useTaskAutomation, useTaskInbox } from "../lib/task-inbox";
import { Menu, Select } from "./Select";
import { Modal } from "./Modal";
import { inboxStages } from "./TaskInboxBoard";
import { DirectoryOpenMenu } from "./ProjectOpenMenu";
import { ScheduleNotificationPicker } from "./ScheduleNotificationPicker";

export const defaultTaskAutomation = (): TaskAutomation => ({
  enabled: false,
  roleMode: "auto",
  dependencies: [],
  rules: "",
  maxAttempts: 3,
});

export function TaskAutomationFields({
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
  const roles = useHub((hub) => hub.roles);
  const localItems = useTaskInbox((state) => state.page.items);
  const remotePages = useComputerTasks((state) => state.pages);
  const owner = computerReference(item?.id || draft.agentId)?.deviceId;
  const dependencies = owner ? remotePages[owner]?.page.items || [] : localItems;
  const policy = draft.automation || defaultTaskAutomation();
  const patch = (value: Partial<TaskAutomation>) => onChange("automation", { ...policy, ...value });
  const remote = !!computerReference(item?.id || draft.agentId);
  return (
    <details className="inbox-execution-settings inbox-automation-fields">
      <summary>
        自动执行与角色<span>{policy.enabled ? "已允许自动执行" : "手动开始"}</span>
      </summary>
      <div className="inbox-automation-form">
        <label className="inbox-check-label">
          <Checkbox
            checked={policy.enabled}
            disabled={disabled}
            onChange={(event) => patch({ enabled: event.target.checked })}
          />
          允许调度器自动开始与接续
        </label>
        <p className="inbox-muted">
          开启执行电脑的自动调度后生效。交付仍需验收，操作权限沿用任务设置。
          {draft.workspaceMode === "worktree"
            ? "独立 worktree 使用已提交的版本，原目录的未提交文件保留在原处。"
            : draft.workspaceId
              ? "直接在所选项目目录中执行。"
              : "未选择项目时使用独立任务目录。"}
        </p>
        <div className="inbox-field-grid">
          <div className="inbox-field">
            <span>执行角色</span>
            <Select
              label="执行角色策略"
              disabled={disabled}
              value={policy.roleMode}
              onValueChange={(roleMode) =>
                patch({ roleMode: roleMode as TaskAutomation["roleMode"], roleId: undefined })
              }
              options={[
                { value: "auto", label: "自动匹配，无匹配时直接执行" },
                { value: "specified", label: "指定专业角色", disabled: remote },
                { value: "direct", label: "直接执行" },
              ]}
            />
          </div>
          <label className="inbox-field">
            <span>最多执行轮数</span>
            <Input
              aria-label="最多执行轮数"
              type="number"
              min={1}
              max={20}
              value={policy.maxAttempts}
              disabled={disabled}
              onChange={(event) => patch({ maxAttempts: Number(event.target.value) })}
            />
          </label>
        </div>
        {policy.roleMode === "specified" && (
          <div className="inbox-field">
            <span>负责角色</span>
            <Select
              label="负责角色"
              disabled={disabled || remote}
              value={policy.roleId || ""}
              onValueChange={(roleId) => patch({ roleId })}
              options={[
                { value: "", label: "请选择角色" },
                ...roles
                  .filter((role) => !role.archivedAt)
                  .map((role) => ({ value: role.id, label: role.name })),
              ]}
            />
          </div>
        )}
        <details>
          <summary>
            前置任务{policy.dependencies.length ? ` · ${policy.dependencies.length} 项` : ""}
          </summary>
          <div className="inbox-dependency-list">
            {dependencies
              .filter((entry) => entry.id !== item?.id && !entry.management?.archivedAt)
              .map((entry) => (
                <label className="inbox-check-label" key={entry.id}>
                  <Checkbox
                    checked={policy.dependencies.includes(entry.id)}
                    disabled={
                      disabled ||
                      (!policy.dependencies.includes(entry.id) && policy.dependencies.length >= 40)
                    }
                    onChange={(event) =>
                      patch({
                        dependencies: event.target.checked
                          ? [...policy.dependencies, entry.id]
                          : policy.dependencies.filter((id) => id !== entry.id),
                      })
                    }
                  />
                  <span>{entry.title}</span>
                </label>
              ))}
            {!dependencies.filter((entry) => entry.id !== item?.id).length && (
              <p className="inbox-muted">创建其他任务后，可在这里设置验收依赖。</p>
            )}
          </div>
        </details>
        <label className="inbox-field">
          <span>任务规则</span>
          <Textarea
            aria-label="任务规则"
            disabled={disabled}
            maxLength={16000}
            value={policy.rules}
            placeholder="本任务的执行边界与检查要求，每轮开始时保存快照…"
            onChange={(event) => patch({ rules: event.target.value })}
          />
        </label>
      </div>
    </details>
  );
}

export function TaskAutomationToolbar({
  deviceId,
  version,
  onSettings,
}: {
  deviceId?: string;
  version: unknown;
  onSettings: (value?: TaskAutomationSettings) => void;
}) {
  const local = useTaskAutomation((state) => state.settings);
  const [remote, setRemote] = useState<TaskAutomationSettings>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState<"settings" | "create-queue" | "queues">();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const settings = deviceId ? remote : local;
  const request = <T,>(method: string, args?: Record<string, unknown>) =>
    deviceId ? computerRequest<T>(deviceId, method, args || {}) : call<T>(method, args);
  useEffect(() => {
    let active = true;
    void request<TaskAutomationSettings>("task_automation_settings")
      .then((value) => {
        if (!active) return;
        if (deviceId) setRemote(value);
        else useTaskAutomation.setState({ settings: value, error: "" });
        setError("");
      })
      .catch((reason) => {
        if (active) setError(errorText(reason));
      });
    return () => {
      active = false;
    };
  }, [deviceId, version]);
  useEffect(() => {
    onSettings(settings);
  }, [settings]);
  const save = async (value: TaskAutomationSettings) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = deviceId
        ? await request<TaskAutomationSettings>("task_automation_save", { settings: value })
        : await saveTaskAutomation(value);
      if (deviceId) setRemote(result);
      setError("");
      return result;
    } catch (reason) {
      setError(errorText(reason));
      throw reason;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        className={`inbox-header-button${settings?.enabled ? " active" : ""}`}
        aria-label={settings?.enabled ? "暂停自动调度" : "开启自动调度"}
        aria-pressed={!!settings?.enabled}
        disabled={!settings || busy}
        loading={busy}
        onClick={() => {
          if (settings)
            void save({ ...settings, enabled: !settings.enabled }).catch((reason) =>
              message(errorText(reason), "error"),
            );
        }}
      >
        {settings?.enabled ? <Pause size={15} /> : <Play size={15} />}
        <span>{settings?.enabled ? "自动调度中" : "自动调度"}</span>
      </Button>
      <Menu
        label="更多任务操作"
        trigger={
          <Button className="inbox-header-button" aria-label="更多任务操作">
            <MoreHorizontal size={17} />
          </Button>
        }
        items={[
          { label: "自动调度设置", onSelect: () => setOpen("settings"), disabled: busy },
          {
            label: "创建任务队列",
            onSelect: () => setOpen("create-queue"),
            disabled: !settings || busy || settings.columns.length >= 20,
          },
          {
            label: "管理任务队列",
            onSelect: () => setOpen("queues"),
            disabled: !settings || busy || !settings.columns.length,
          },
        ]}
      />
      {open &&
        (settings ? (
          open === "settings" ? (
            <TaskAutomationSettingsDialog
              key={deviceId || "local"}
              value={settings}
              error={error}
              busy={busy}
              deviceId={deviceId}
              onClose={() => setOpen(undefined)}
              onSave={async (value) => {
                await save(value);
                setOpen(undefined);
              }}
            />
          ) : (
            <TaskWorkflowDialog
              key={`${deviceId || "local"}:${open}`}
              value={settings}
              creating={open === "create-queue"}
              error={error}
              busy={busy}
              onClose={() => setOpen(undefined)}
              onSave={async (value) => {
                await save(value);
                setOpen(undefined);
              }}
            />
          )
        ) : (
          <Modal title="自动调度设置" onClose={() => setOpen(undefined)}>
            <ErrorState title="无法读取调度设置" error={error || "正在读取执行电脑的设置…"} />
          </Modal>
        ))}
    </>
  );
}
const concurrencyOptions = [
  { value: "1", label: "1 个任务" },
  { value: "3", label: "3 个任务" },
  { value: "5", label: "5 个任务" },
  { value: "custom", label: "自定义" },
];

function TaskAutomationSettingsDialog({
  value,
  error,
  busy,
  deviceId,
  onClose,
  onSave,
}: {
  value: TaskAutomationSettings;
  error: string;
  busy: boolean;
  deviceId?: string;
  onClose: () => void;
  onSave: (value: TaskAutomationSettings) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => structuredClone(value));
  const [concurrencyMode, setConcurrencyMode] = useState(() =>
    [1, 3, 5].includes(value.concurrency) ? String(value.concurrency) : "custom",
  );
  const [customConcurrency, setCustomConcurrency] = useState(String(value.concurrency));
  const [concurrencyError, setConcurrencyError] = useState("");
  const customConcurrencyInput = useRef<HTMLInputElement>(null);
  const concurrencyButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const concurrencyHintId = useId();
  const concurrencyErrorId = useId();
  return (
    <Modal
      title="自动调度设置"
      className="task-automation-settings-modal"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          const concurrency = Number(
            concurrencyMode === "custom" ? customConcurrency : concurrencyMode,
          );
          if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
            setConcurrencyError("请输入 1–8 之间的整数。");
            customConcurrencyInput.current?.focus();
            return;
          }
          void onSave({ ...draft, concurrency }).catch(() => {});
        }}
      >
        <div className="task-automation-settings-fields">
          <p className="inbox-muted">
            设置作用于{deviceId ? "当前执行电脑" : "本机"}
            。仅调度已允许自动执行的任务；等待用户处理时保留现场，继续安排其他任务。
          </p>
          <div className="inbox-field-grid">
            <div className="inbox-field">
              <span>同时执行任务数</span>
              <div className="inbox-concurrency-controls">
                <div
                  className="inbox-concurrency-options"
                  role="radiogroup"
                  aria-label="同时执行任务数"
                  onKeyDown={(event) => {
                    if (busy) return;
                    const index = concurrencyOptions.findIndex(
                      (option) => option.value === concurrencyMode,
                    );
                    const next =
                      event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? concurrencyOptions.length - 1
                          : ["ArrowRight", "ArrowDown"].includes(event.key)
                            ? (index + 1) % concurrencyOptions.length
                            : ["ArrowLeft", "ArrowUp"].includes(event.key)
                              ? (index + concurrencyOptions.length - 1) % concurrencyOptions.length
                              : undefined;
                    if (next === undefined) return;
                    event.preventDefault();
                    event.stopPropagation();
                    setConcurrencyMode(concurrencyOptions[next].value);
                    setConcurrencyError("");
                    concurrencyButtons.current[next]?.focus();
                  }}
                >
                  {concurrencyOptions.map((option, index) => (
                    <Button
                      ref={(button) => {
                        concurrencyButtons.current[index] = button;
                      }}
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={concurrencyMode === option.value}
                      tabIndex={concurrencyMode === option.value ? 0 : -1}
                      disabled={busy}
                      className={concurrencyMode === option.value ? "primary" : "secondary"}
                      onClick={() => {
                        setConcurrencyMode(option.value);
                        setConcurrencyError("");
                      }}
                    >
                      {option.label}
                    </Button>
                  ))}
                </div>
                {concurrencyMode === "custom" && (
                  <Input
                    ref={customConcurrencyInput}
                    aria-label="自定义并发任务数"
                    aria-describedby={`${concurrencyHintId}${concurrencyError ? ` ${concurrencyErrorId}` : ""}`}
                    aria-invalid={!!concurrencyError}
                    type="number"
                    min={1}
                    max={8}
                    step={1}
                    required
                    value={customConcurrency}
                    disabled={busy}
                    placeholder="1–8"
                    onInvalid={(event) => {
                      event.preventDefault();
                      setConcurrencyError("请输入 1–8 之间的整数。");
                      event.currentTarget.focus();
                    }}
                    onChange={(event) => {
                      setCustomConcurrency(event.target.value);
                      setConcurrencyError("");
                    }}
                  />
                )}
              </div>
              {concurrencyMode === "custom" && (
                <p className="inbox-muted" id={concurrencyHintId}>
                  可设置 1–8 个任务。
                </p>
              )}
              {concurrencyError && (
                <p className="inbox-operation-error" role="alert" id={concurrencyErrorId}>
                  {concurrencyError}
                </p>
              )}
            </div>
            <label className="inbox-field">
              <span>最多保留等待进程</span>
              <Input
                aria-label="最多保留等待进程"
                type="number"
                min={1}
                max={16}
                required
                value={draft.maxWaiting}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, maxWaiting: Number(event.target.value) })}
              />
            </label>
          </div>
          <div className="inbox-settings-field-group">
            <label className="inbox-field">
              <span>执行电脑规则</span>
              <Textarea
                aria-label="执行电脑规则"
                value={draft.rules}
                maxLength={32000}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, rules: event.target.value })}
                placeholder="所有任务每轮执行需遵守的要求…"
              />
            </label>
            <p className="inbox-muted">
              同一项目同时运行一个写入任务。每轮保存规则快照；修改规则从下一轮生效。等待授权的进程仍可能占用内存。
            </p>
          </div>
          <ScheduleNotificationPicker
            label="需要我处理时通知"
            help="任务需要你处理时使用客户端系统通知，并同步发送到所选渠道。"
            computerId={deviceId}
            value={draft.notificationChannelIds}
            disabled={busy}
            onChange={(notificationChannelIds) => setDraft({ ...draft, notificationChannelIds })}
          />
          <div className="inbox-settings-field-group">
            <div className="inbox-field">
              <span>自动释放已完成任务工作区</span>
              <Select
                label="工作区自动回收"
                value={String(draft.retentionDays || "")}
                disabled={busy}
                onValueChange={(value) =>
                  setDraft({ ...draft, retentionDays: value ? Number(value) : undefined })
                }
                options={[
                  { value: "", label: "关闭 · 保留现场" },
                  { value: "7", label: "验收或归档 7 天后" },
                  { value: "30", label: "验收或归档 30 天后" },
                ]}
              />
            </div>
            <p className="inbox-muted">
              只释放自动创建且无活动执行和未完成依赖的现场。用户指定的目录保留。成果与 Git bundle
              先保存；忽略文件、活动终端或保存失败会阻止清理。
            </p>
          </div>
          {error && (
            <p className="inbox-operation-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <Button type="button" className="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button className="primary" type="submit" disabled={busy} loading={busy}>
            保存调度设置
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function TaskWorkflowDialog({
  value,
  creating,
  error,
  busy,
  onClose,
  onSave,
}: {
  value: TaskAutomationSettings;
  creating: boolean;
  error: string;
  busy: boolean;
  onClose: () => void;
  onSave: (value: TaskAutomationSettings) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => {
    const draft = structuredClone(value);
    if (creating && draft.columns.length < 20)
      draft.columns.push({ id: `queue-${uid()}`, name: "", stage: "ready", automatic: false });
    return draft;
  });
  return (
    <Modal
      title={creating ? "创建任务队列" : "管理任务队列"}
      className="task-automation-settings-modal"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void onSave(draft).catch(() => {});
        }}
      >
        <div className="task-automation-settings-fields">
          <fieldset className="inbox-settings-section" disabled={busy}>
            <legend>自定义任务队列</legend>
            <div className="inbox-settings-section-body">
              <p className="inbox-muted">
                队列按真实阶段分类。“需要确认”会阻止自动开始，移回默认队列后可继续。
              </p>
              {draft.columns.map((column, index) => (
                <div className="inbox-workflow-row" key={column.id}>
                  <Input
                    aria-label={`队列名称 ${index + 1}`}
                    required
                    maxLength={30}
                    value={column.name}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        columns: draft.columns.map((entry) =>
                          entry.id === column.id ? { ...entry, name: event.target.value } : entry,
                        ),
                      })
                    }
                  />
                  <Select
                    label={`队列阶段 ${index + 1}`}
                    disabled={busy}
                    value={column.stage}
                    onValueChange={(stage) =>
                      setDraft({
                        ...draft,
                        columns: draft.columns.map((entry) =>
                          entry.id === column.id
                            ? { ...entry, stage: stage as typeof column.stage }
                            : entry,
                        ),
                      })
                    }
                    options={inboxStages.map((stage) => ({ value: stage.id, label: stage.label }))}
                  />
                  <label className="inbox-check-label">
                    <Checkbox
                      checked={!column.automatic}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          columns: draft.columns.map((entry) =>
                            entry.id === column.id
                              ? { ...entry, automatic: !event.target.checked }
                              : entry,
                          ),
                        })
                      }
                    />
                    需要确认
                  </label>
                  <Button
                    type="button"
                    className="icon-button"
                    aria-label={`删除队列 ${index + 1}`}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        columns: draft.columns.filter((entry) => entry.id !== column.id),
                      })
                    }
                  >
                    <X size={15} />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                className="secondary"
                disabled={draft.columns.length >= 20}
                onClick={() =>
                  setDraft({
                    ...draft,
                    columns: [
                      ...draft.columns,
                      {
                        id: `queue-${uid()}`,
                        name: "待业务确认",
                        stage: "ready",
                        automatic: false,
                      },
                    ],
                  })
                }
              >
                添加队列
              </Button>
            </div>
          </fieldset>
          {error && (
            <p className="inbox-operation-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <Button type="button" className="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" className="primary" disabled={busy} loading={busy}>
            保存任务队列
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function TaskWorkspaceDetails({ item }: { item: TaskInboxItem }) {
  const management = item.management;
  const workspace = management?.workspace;
  const retentionDays = useTaskAutomation((state) => state.settings?.retentionDays);
  return (
    <section className="inbox-workspace-details" aria-label="任务执行现场">
      <h3>任务执行现场</h3>
      {item.executionWaiting && (
        <p className="inbox-muted">
          {management?.waitingSuspended
            ? "已确认没有活动工具，等待期间释放执行槽位；进程仍保留。"
            : "等待请求期间仍有活动或尚未确认挂起，执行槽位继续保留。"}
        </p>
      )}
      <dl>
        <dt>自动执行</dt>
        <dd>
          {item.automation?.enabled ? "已允许" : "已暂停"} · 已执行 {management?.attempt || 0} 轮
        </dd>
        <dt>负责角色</dt>
        <dd>
          {management?.role?.name || "执行前按策略选择"}
          {management?.role?.id ? ` · 配置 v${management.role.version}` : ""}
        </dd>
        {management?.role && (
          <>
            <dt>选择依据</dt>
            <dd>{management.role.reason}</dd>
          </>
        )}
        {workspace && (
          <>
            <dt>工作区</dt>
            <dd>
              {workspace.status === "released"
                ? "现场已释放，成果保留"
                : workspace.custom
                  ? "用户指定的工作目录"
                  : workspace.kind === "worktree"
                    ? "自动创建 · 独立 Git worktree"
                    : "自动创建 · 独立任务目录"}
              <code>{workspace.path}</code>
            </dd>
            <dt>清理方式</dt>
            <dd>
              {workspace.custom
                ? "由你管理，自动回收、释放工作区和删除任务都不会删除此目录。"
                : computerReference(item.id)
                  ? "按执行电脑的调度设置回收；也可手动释放。成果继续保留。"
                  : retentionDays
                    ? `验收或归档 ${retentionDays} 天后自动回收，也可手动释放。存在活动执行或未完成依赖时保留，成果继续保留。`
                    : "自动回收已关闭，完成和归档后保留；可手动释放。成果继续保留。"}
            </dd>
            <dt>持久成果</dt>
            <dd>
              <code>{workspace.outputRoot}</code>
            </dd>
            {workspace.retainedCommit && (
              <>
                <dt>保留版本</dt>
                <dd>
                  <code>{workspace.retainedCommit}</code>
                </dd>
              </>
            )}
          </>
        )}
      </dl>
      {workspace && !computerReference(item.id) && (
        <div className="inbox-workspace-actions">
          <DirectoryOpenMenu path={workspace.path} disabled={workspace.status !== "ready"} />
          <Button
            className="secondary"
            onClick={() =>
              void call("open_project", { path: workspace.outputRoot, target: "folder" }).catch(
                (reason) => message(errorText(reason), "error"),
              )
            }
          >
            打开持久成果目录
          </Button>
        </div>
      )}
      {workspace && computerReference(item.id) && (
        <p className="inbox-muted">
          工作目录位于执行电脑，请在该电脑上通过编辑器、终端或文件夹打开。
        </p>
      )}
      {[
        management?.error,
        management?.waitingReason,
        management?.checkpointError,
        management?.notificationError,
        workspace?.error,
      ]
        .filter(Boolean)
        .map((text, index) => (
          <p role="status" className="inbox-operation-error" key={index}>
            {text}
          </p>
        ))}
      {!!management?.rulesSnapshot && (
        <details>
          <summary>本轮规则快照</summary>
          <pre>{management.rulesSnapshot}</pre>
        </details>
      )}
    </section>
  );
}
