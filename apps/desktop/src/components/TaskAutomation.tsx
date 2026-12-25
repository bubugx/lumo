import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, ErrorState, Input, message } from "@lumo/ui";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Settings2,
  X,
} from "lucide-react";
import type {
  TaskAutomation,
  TaskAutomationSettings,
  TaskDefaultsSettings,
  TaskInboxDraft,
  TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { computerRequest } from "../lib/computer-workspace";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import { useHub } from "../lib/store";
import {
  acceptTaskAutomationSettings,
  acceptTaskDefaultsSettings,
  saveTaskAutomation,
  saveTaskDefaults,
  useTaskAutomation,
  useTaskDefaults,
} from "../lib/task-inbox";
import { Menu, Select } from "./Select";
import { Modal } from "./Modal";
import { DirectoryOpenMenu } from "./ProjectOpenMenu";
import { ScheduleNotificationPicker } from "./ScheduleNotificationPicker";
import { TaskRuleEditor } from "./TaskRuleEditor";
import { permissionModes } from "./ComposerControls";
import { ModelPicker } from "./ModelPicker";
import { ComputerModelPicker } from "./ComputerModelPicker";
import { useComputerConnection } from "./ComputerConversation";
import { taskInboxAgentOptions } from "../lib/task-inbox-availability";

export const defaultTaskAutomation = (
  settings?: TaskDefaultsSettings,
  deviceId?: string,
): TaskAutomation => ({
  roleMode: settings?.roleMode || "auto",
  roleId:
    deviceId && settings?.roleId ? computerObjectId(deviceId, settings.roleId) : settings?.roleId,
  dependencies: [],
  rules: "",
});

const taskRoleModes = [
  { value: "auto", label: "自动匹配" },
  { value: "specified", label: "指定角色" },
  { value: "direct", label: "使用所选执行器" },
] as const;

export function TaskSettingSection({
  label,
  value,
  children,
}: {
  label: string;
  value?: string;
  children: ReactNode;
}) {
  return (
    <details className="inbox-settings-panel inbox-task-setting">
      <summary>
        <Settings2 size={16} aria-hidden="true" />
        <span>{label}</span>
        {value && (
          <span className="inbox-task-setting-value" title={value}>
            {value}
          </span>
        )}
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className="inbox-settings-panel-body inbox-task-setting-fields">{children}</div>
    </details>
  );
}

export function TaskRoleFields({
  draft,
  item,
  deviceId = computerReference(item?.id || draft.agentId)?.deviceId,
  defaults,
  disabled,
  onChange,
  onSave,
  saving,
}: {
  draft: TaskInboxDraft;
  item?: TaskInboxItem;
  deviceId?: string;
  defaults?: TaskDefaultsSettings;
  disabled: boolean;
  onChange: <K extends keyof TaskInboxDraft>(key: K, value: TaskInboxDraft[K]) => void;
  onSave?: () => void;
  saving?: boolean;
}) {
  const policy = draft.automation || defaultTaskAutomation(defaults, deviceId);
  const fields = (
    <TaskRoleControls
      policy={policy}
      deviceId={deviceId}
      modeLabel={item ? "角色分配" : "选择方式"}
      disabled={disabled}
      onChange={(value) => onChange("automation", { ...policy, ...value })}
      action={
        onSave && (
          <Button className="secondary" disabled={disabled} loading={saving} onClick={onSave}>
            保存角色分配
          </Button>
        )
      }
    />
  );
  if (item) return fields;
  return (
    <TaskSettingSection
      label="角色分配"
      value={taskRoleModes.find((option) => option.value === policy.roleMode)?.label}
    >
      {fields}
    </TaskSettingSection>
  );
}

type TaskRoleSelection = Pick<TaskAutomation, "roleMode" | "roleId">;

function TaskRoleControls({
  policy,
  deviceId,
  modeLabel,
  disabled,
  onChange,
  action,
  global = false,
}: {
  policy: TaskRoleSelection;
  deviceId?: string;
  modeLabel: string;
  disabled: boolean;
  onChange: (value: TaskRoleSelection) => void;
  action?: ReactNode;
  global?: boolean;
}) {
  const roles = useHub((hub) => hub.roles);
  const snapshot = useComputerConnection(deviceId || "")?.snapshot;
  const canSpecify = !deviceId || snapshot?.capabilities?.includes("task_default_roles_v1");
  const roleChoices = deviceId ? snapshot?.roles || [] : roles.filter((role) => !role.archivedAt);
  const roleLabel = global ? "默认负责角色" : "负责角色";
  return (
    <>
      <div className="inbox-field">
        <span>{modeLabel}</span>
        <div className="inbox-role-fields-row">
          <Select
            label={global ? modeLabel : "角色选择方式"}
            disabled={disabled}
            value={policy.roleMode}
            onValueChange={(roleMode) =>
              onChange({ roleMode: roleMode as TaskAutomation["roleMode"], roleId: undefined })
            }
            options={taskRoleModes.map((option) => ({
              ...option,
              disabled:
                option.value === "specified" && (!canSpecify || (global && !roleChoices.length)),
            }))}
          />
          {action}
        </div>
        {!global && policy.roleMode === "auto" && (
          <p className="inbox-muted">系统按任务内容匹配角色。没有合适的角色时，使用所选执行器。</p>
        )}
      </div>
      {policy.roleMode === "specified" && (
        <div className="inbox-field">
          <span>{roleLabel}</span>
          <Select
            label={roleLabel}
            disabled={disabled || !canSpecify}
            value={policy.roleId || ""}
            placeholder="原角色不可用"
            onValueChange={(roleId) =>
              onChange({ roleMode: "specified", roleId: roleId || undefined })
            }
            options={[
              { value: "", label: "请选择角色" },
              ...roleChoices.map((role) => ({
                value: deviceId && !global ? computerObjectId(deviceId, role.id) : role.id,
                label: role.name,
              })),
            ]}
          />
        </div>
      )}
    </>
  );
}

export function TaskAutomationToolbar({
  deviceId,
  version,
  onSettings,
  onDefaults,
  onQueueCreated,
  onToggleBatch,
}: {
  deviceId?: string;
  version: unknown;
  onSettings: (value?: TaskAutomationSettings) => void;
  onDefaults?: (value?: TaskDefaultsSettings) => void;
  onQueueCreated?: (id: string) => void;
  onToggleBatch: () => void;
}) {
  const local = useTaskAutomation((state) => state.settings);
  const localDefaults = useTaskDefaults((state) => state.settings);
  const connection = useComputerConnection(deviceId || "");
  const [remote, setRemote] = useState<{ deviceId: string; settings: TaskAutomationSettings }>();
  const [remoteDefaults, setRemoteDefaults] = useState<{
    deviceId: string;
    settings: TaskDefaultsSettings;
  }>();
  const remoteValue = useRef(remote);
  const remoteDefaultsValue = useRef(remoteDefaults);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<"settings" | "defaults" | "create-queue" | "queues">();
  const showDefaults = useHub((state) => state.inboxShowDefaults);
  useEffect(() => {
    if (!showDefaults) return;
    useHub.getState().update({ inboxShowDefaults: undefined });
    setOpen("defaults");
  }, [showDefaults]);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const readVersion = useRef(0);
  const moreButton = useRef<HTMLButtonElement>(null);
  const openDialog = (dialog: "settings" | "defaults" | "create-queue" | "queues") => {
    moreButton.current?.focus({ preventScroll: true });
    setOpen(dialog);
  };
  const settings = deviceId ? (remote?.deviceId === deviceId ? remote.settings : undefined) : local;
  const defaults = deviceId
    ? remoteDefaults?.deviceId === deviceId
      ? remoteDefaults.settings
      : undefined
    : localDefaults;
  const supportsDefaults =
    !deviceId || connection?.snapshot.capabilities?.includes("task_defaults_v1") === true;
  const supportsGlobalAutomation =
    !deviceId || connection?.snapshot.capabilities?.includes("task_global_automation_v1") === true;
  const acceptRemote = (owner: string, value: TaskAutomationSettings) => {
    const previous = remoteValue.current;
    const next =
      previous?.deviceId === owner && previous.settings.revision > value.revision
        ? previous
        : { deviceId: owner, settings: value };
    remoteValue.current = next;
    setRemote(next);
    return next.settings;
  };
  const acceptRemoteDefaults = (owner: string, value: TaskDefaultsSettings) => {
    const previous = remoteDefaultsValue.current;
    const next =
      previous?.deviceId === owner && previous.settings.revision > value.revision
        ? previous
        : { deviceId: owner, settings: value };
    remoteDefaultsValue.current = next;
    setRemoteDefaults(next);
    return next.settings;
  };
  const request = <T,>(method: string, args?: Record<string, unknown>) =>
    deviceId ? computerRequest<T>(deviceId, method, args || {}) : call<T>(method, args);
  useEffect(() => {
    let active = true;
    const version = ++readVersion.current;
    void Promise.all([
      request<TaskAutomationSettings>("task_automation_settings"),
      request<TaskDefaultsSettings>("task_defaults_settings").catch(() => undefined),
    ])
      .then(([value, defaultsValue]) => {
        if (!active || version !== readVersion.current) return;
        if (deviceId) acceptRemote(deviceId, value);
        else acceptTaskAutomationSettings(value);
        const nextDefaults =
          defaultsValue ||
          ({
            revision: 0,
            permissionMode: value.defaultPermissionMode || "ask",
          } satisfies TaskDefaultsSettings);
        if (deviceId) acceptRemoteDefaults(deviceId, nextDefaults);
        else acceptTaskDefaultsSettings(nextDefaults);
        setError("");
      })
      .catch((reason) => {
        if (active && version === readVersion.current) setError(errorText(reason));
      });
    return () => {
      active = false;
    };
  }, [deviceId, version]);
  useEffect(() => {
    onSettings(settings);
  }, [settings]);
  useEffect(() => {
    onDefaults?.(defaults);
  }, [defaults, onDefaults]);
  const save = async (value: TaskAutomationSettings) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const wireSettings = supportsGlobalAutomation
        ? value
        : {
            ...value,
            columns: value.columns.map((column) => ({
              ...column,
              // An older execution host still enforces each queue's confirmation gate.
              automatic:
                settings?.columns.find((previous) => previous.id === column.id)?.automatic ?? false,
            })),
          };
      const saved = deviceId
        ? await request<TaskAutomationSettings>("task_automation_save", { settings: wireSettings })
        : await saveTaskAutomation(wireSettings);
      const result = deviceId ? acceptRemote(deviceId, saved) : saved;
      readVersion.current++;
      onSettings(result);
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
  const saveDefaults = async (value: TaskDefaultsSettings) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const saved = deviceId
        ? await request<TaskDefaultsSettings>("task_defaults_save", { settings: value })
        : await saveTaskDefaults(value);
      const result = deviceId ? acceptRemoteDefaults(deviceId, saved) : saved;
      readVersion.current++;
      onDefaults?.(result);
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
          <Button ref={moreButton} className="inbox-header-button" aria-label="更多任务操作">
            <MoreHorizontal size={17} />
          </Button>
        }
        items={[
          { label: "自动调度设置", onSelect: () => openDialog("settings"), disabled: busy },
          {
            label: "全局设置",
            onSelect: () => openDialog("defaults"),
            disabled: !defaults || busy || !supportsDefaults,
          },
          {
            label: "创建任务队列",
            onSelect: () => openDialog("create-queue"),
            disabled: !settings || busy || settings.columns.length >= 20,
          },
          {
            label: "管理任务队列",
            onSelect: () => openDialog("queues"),
            disabled: !settings || busy || !settings.columns.length,
          },
          {
            label: "批量管理",
            onSelect: () => {
              moreButton.current?.focus({ preventScroll: true });
              onToggleBatch();
            },
          },
        ]}
      />
      {open === "defaults" && supportsDefaults && defaults && (
        <TaskDefaultsSettingsDialog
          key={deviceId || "local"}
          value={defaults}
          error={error}
          busy={busy}
          deviceId={deviceId}
          onClose={() => setOpen(undefined)}
          onSave={async (value) => {
            await saveDefaults(value);
            setOpen(undefined);
          }}
        />
      )}
      {open &&
        open !== "defaults" &&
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
                const result = await save(value);
                setOpen(undefined);
                if (open === "create-queue" && result) {
                  const created = result.columns.find(
                    (column) => !settings.columns.some((existing) => existing.id === column.id),
                  );
                  if (created) onQueueCreated?.(created.id);
                }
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
          if (draft.rules.length > 32000) {
            message("执行电脑规则最多 32000 个字符。", "error");
            return;
          }
          void onSave({ ...draft, concurrency }).catch(() => {});
        }}
      >
        <div className="task-automation-settings-fields">
          <div>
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
                    aria-describedby={concurrencyError ? concurrencyErrorId : undefined}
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
              {concurrencyError && (
                <p className="inbox-operation-error" role="alert" id={concurrencyErrorId}>
                  {concurrencyError}
                </p>
              )}
            </div>
          </div>
          <div className="inbox-settings-field-group">
            <TaskRuleEditor
              value={draft.rules}
              disabled={busy}
              deviceId={deviceId}
              onChange={(rules, mentionIds) =>
                setDraft((current) => ({ ...current, rules, mentionIds }))
              }
            />
            <p className="inbox-muted">修改从下一轮生效，同一项目支持多个任务并行执行</p>
          </div>
          <ScheduleNotificationPicker
            label="需要我处理时通知"
            help="默认系统通知，可同步到所选渠道"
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
            <p className="inbox-muted">保存成果后释放自动创建的空闲工作区，保留用户指定目录</p>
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

function TaskDefaultsSettingsDialog({
  value,
  error,
  busy,
  deviceId,
  onClose,
  onSave,
}: {
  value: TaskDefaultsSettings;
  error: string;
  busy: boolean;
  deviceId?: string;
  onClose: () => void;
  onSave: (value: TaskDefaultsSettings) => Promise<void>;
}) {
  const hub = useHub();
  const connection = useComputerConnection(deviceId || "");
  const [draft, setDraft] = useState(() => structuredClone(value));
  useEffect(() => {
    if (!desktop || deviceId) return;
    void hub.detect().catch((reason) => hub.notify(errorText(reason)));
  }, [deviceId, hub.detect, hub.notify]);
  const agentOptions = deviceId
    ? (connection?.snapshot.agents || []).map((agent) => ({ value: agent.id, label: agent.name }))
    : taskInboxAgentOptions(hub.agents, hub.detections);
  const agentId = draft.agentId || "";
  const agentInstalled = agentOptions.some((option) => option.value === agentId);
  const localAgent = agentInstalled ? hub.agents.find((agent) => agent.id === agentId) : undefined;
  const remoteOnline = connection?.status === "connected" && connection.authorization !== "revoked";
  const supportsRoleDefaults =
    !deviceId || connection?.snapshot.capabilities?.includes("task_default_roles_v1");
  const roleMode = draft.roleMode || "auto";
  const needsRole = supportsRoleDefaults && roleMode === "specified" && !draft.roleId;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (busy || needsRole) return;
    void onSave({
      ...draft,
      agentId: draft.agentId?.trim() || undefined,
      profileId: draft.profileId?.trim() || undefined,
      nativeModel: draft.nativeModel?.trim() || undefined,
      reasoningEffort: draft.reasoningEffort?.trim() || undefined,
      ...(supportsRoleDefaults ? { roleMode } : {}),
    }).catch(() => {});
  };
  return (
    <Modal
      title="全局设置"
      className="task-automation-settings-modal task-defaults-settings-modal"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={save}>
        <div className="task-automation-settings-fields">
          <p className="inbox-muted">
            新建任务默认继承这里的执行器、模型、思考深度
            {supportsRoleDefaults ? "、操作权限和角色分配" : "和操作权限"}，任务详情中可以单独调整。
          </p>
          <div className="inbox-agent-fields">
            <label className="inbox-field">
              <span>默认执行器</span>
              <Select
                label="默认执行器"
                value={agentId}
                placeholder="原执行器不可用"
                disabled={busy || (!!deviceId && !remoteOnline)}
                options={[{ value: "", label: "跟随任务选择" }, ...agentOptions]}
                onValueChange={(next) =>
                  setDraft((current) => ({
                    ...current,
                    agentId: next || undefined,
                    profileId: undefined,
                    nativeModel: undefined,
                    reasoningEffort: undefined,
                  }))
                }
              />
            </label>
            <label className="inbox-field">
              <span>默认操作权限</span>
              <Select
                label="默认操作权限"
                value={draft.permissionMode}
                disabled={busy}
                options={permissionModes.map((mode) => ({ value: mode.id, label: mode.name }))}
                onValueChange={(permissionMode) =>
                  setDraft((current) => ({
                    ...current,
                    permissionMode: permissionMode as TaskDefaultsSettings["permissionMode"],
                  }))
                }
              />
            </label>
            {deviceId ? (
              <ComputerModelPicker
                key={agentId}
                deviceId={deviceId}
                agentId={agentInstalled ? agentId : ""}
                profileId={draft.profileId}
                nativeModel={draft.nativeModel}
                reasoningEffort={draft.reasoningEffort}
                allowReasoning={connection?.snapshot.capabilities?.includes("session_reasoning")}
                disabled={busy}
                onChange={(patch) =>
                  setDraft((current) => ({
                    ...current,
                    profileId: patch.profileId || undefined,
                    nativeModel: patch.nativeModel,
                    reasoningEffort: patch.reasoningEffort,
                  }))
                }
              />
            ) : (
              <ModelPicker
                variant="form"
                agent={localAgent}
                session={{
                  profileId: draft.profileId,
                  nativeModel: draft.nativeModel,
                  reasoningEffort: draft.reasoningEffort,
                }}
                disabled={busy || !localAgent}
                patch={(patch) =>
                  setDraft((current) => ({
                    ...current,
                    profileId:
                      "profileId" in patch ? patch.profileId || undefined : current.profileId,
                    nativeModel: "nativeModel" in patch ? patch.nativeModel : current.nativeModel,
                    reasoningEffort:
                      "reasoningEffort" in patch ? patch.reasoningEffort : current.reasoningEffort,
                  }))
                }
              />
            )}
            {supportsRoleDefaults && (
              <div className="task-defaults-role-fields">
                <TaskRoleControls
                  global
                  policy={{ roleMode, roleId: draft.roleId }}
                  deviceId={deviceId}
                  modeLabel="默认角色分配"
                  disabled={busy || (!!deviceId && !remoteOnline)}
                  onChange={(value) => setDraft((current) => ({ ...current, ...value }))}
                />
              </div>
            )}
          </div>
          {!agentId && <p className="inbox-muted">选择默认执行器后，可以指定默认模型。</p>}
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
          <Button className="primary" type="submit" disabled={busy || needsRole} loading={busy}>
            保存全局设置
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
      draft.columns.push({ id: `queue-${uid()}`, name: "" });
    return draft;
  });
  const existingIds = useRef(new Set(value.columns.map((column) => column.id)));
  const queues = creating
    ? draft.columns.filter((column) => !existingIds.current.has(column.id))
    : draft.columns;
  const [orderNotice, setOrderNotice] = useState("");
  const moveQueue = (id: string, direction: number) => {
    const index = queues.findIndex((column) => column.id === id);
    const target = queues[index + direction];
    if (!target) return;
    setDraft((current) => {
      const columns = [...current.columns];
      const from = columns.findIndex((column) => column.id === id);
      const to = columns.findIndex((column) => column.id === target.id);
      columns.splice(to, 0, columns.splice(from, 1)[0]);
      return { ...current, columns };
    });
    setOrderNotice(
      `已将「${queues[index].name || "未命名队列"}」移至第 ${index + direction + 1} 位`,
    );
  };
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
          if (!busy)
            void onSave({
              ...draft,
              columns: draft.columns.map(({ id, name }) => ({ id, name: name.trim() })),
            }).catch(() => {});
        }}
      >
        <div className="task-automation-settings-fields">
          <fieldset className="inbox-settings-section" disabled={busy}>
            <div className="inbox-settings-section-body">
              <p className="inbox-muted">队列用于按业务归组，任务流转时保留所属队列。</p>
              {!!queues.length && (
                <div className="inbox-workflow-heading" aria-hidden="true">
                  <span>队列名称</span>
                  <span>顺序</span>
                  <span />
                </div>
              )}
              {queues.map((column, index) => (
                <div className="inbox-workflow-row" key={column.id}>
                  <Input
                    aria-label={`队列名称 ${index + 1}`}
                    required
                    maxLength={30}
                    placeholder="例如：版本发布"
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
                  <div
                    className="inbox-workflow-order"
                    role="group"
                    aria-label={`调整队列顺序：${column.name || index + 1}`}
                  >
                    <Button
                      type="button"
                      className="icon-button"
                      aria-label={`上移队列：${column.name || index + 1}`}
                      title="上移"
                      disabled={busy || index === 0}
                      onClick={() => moveQueue(column.id, -1)}
                    >
                      <ArrowUp size={15} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      className="icon-button"
                      aria-label={`下移队列：${column.name || index + 1}`}
                      title="下移"
                      disabled={busy || index === queues.length - 1}
                      onClick={() => moveQueue(column.id, 1)}
                    >
                      <ArrowDown size={15} aria-hidden="true" />
                    </Button>
                  </div>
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
              <span className="inbox-workflow-order-status" role="status">
                {orderNotice}
              </span>
              <Button
                type="button"
                className="inbox-workflow-add"
                aria-label="添加任务队列"
                title="添加任务队列"
                disabled={busy || draft.columns.length >= 20}
                onClick={() =>
                  setDraft({
                    ...draft,
                    columns: [
                      ...draft.columns,
                      {
                        id: `queue-${uid()}`,
                        name: "",
                      },
                    ],
                  })
                }
              >
                <Plus size={18} strokeWidth={1.7} aria-hidden="true" />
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
          <Button
            type="submit"
            className="primary"
            disabled={busy || (creating && !queues.length)}
            loading={busy}
          >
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
      {management?.workspaceCleanupRequested && (
        <p role="status" className="inbox-muted">
          已登记清理请求，等待执行和终端退出后保存成果并释放空间。可在任务更多操作中取消清理。
        </p>
      )}
      {item.executionWaiting && (
        <p className="inbox-muted">
          {management?.waitingSuspended
            ? "已确认没有活动工具，等待期间释放执行槽位；进程仍保留。"
            : "等待请求期间仍有活动或尚未确认挂起，执行槽位继续保留。"}
        </p>
      )}
      <dl>
        <dt>全局调度</dt>
        <dd>已执行 {management?.attempt || 0} 轮</dd>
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
