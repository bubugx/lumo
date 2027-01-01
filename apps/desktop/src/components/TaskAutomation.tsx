import { t as translate } from "../lib/i18n";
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
import { useShallow } from "zustand/react/shallow";
import { canStartLaunch } from "../lib/launch-selection";
import { inspectRoleAssignment } from "../lib/role-mode";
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
  {
    value: "auto",
    get label() {
      return translate("自动匹配", "Automatic matching");
    },
  },
  {
    value: "specified",
    get label() {
      return translate("指定角色", "Specified role");
    },
  },
  {
    value: "direct",
    get label() {
      return translate("使用所选执行器", "Use selected executor");
    },
  },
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
}: {
  draft: TaskInboxDraft;
  item?: TaskInboxItem;
  deviceId?: string;
  defaults?: TaskDefaultsSettings;
  disabled: boolean;
  onChange: (key: "automation", value: TaskAutomation) => void;
}) {
  const policy = draft.automation || defaultTaskAutomation(defaults, deviceId);
  const { nextRole, role, rolePolicy } = item?.management || {};
  const matchedRole =
    nextRole?.name || (role?.id && !rolePolicy?.startsWith("specified:") ? role.name : undefined);
  const fields = (
    <TaskRoleControls
      policy={policy}
      deviceId={deviceId}
      matchedRole={matchedRole}
      modeLabel={
        item ? translate("角色分配", "Role allocation") : translate("选择方式", "Selection method")
      }
      disabled={disabled}
      onChange={(value) => onChange("automation", { ...policy, ...value })}
    />
  );
  if (item) return fields;
  return (
    <TaskSettingSection
      label={translate("角色分配", "Role allocation")}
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
  matchedRole,
  modeLabel,
  disabled,
  onChange,
  global = false,
}: {
  policy: TaskRoleSelection;
  deviceId?: string;
  matchedRole?: string;
  modeLabel: string;
  disabled: boolean;
  onChange: (value: TaskRoleSelection) => void;
  global?: boolean;
}) {
  const local = useHub(
    useShallow((hub) => ({
      roles: hub.roles,
      agents: hub.agents,
      profiles: hub.profiles,
      providerInstances: hub.providerInstances,
      detections: hub.detections,
    })),
  );
  const snapshot = useComputerConnection(deviceId || "")?.snapshot;
  const canSpecify = !deviceId || snapshot?.capabilities?.includes("task_default_roles_v1");
  const roleChoices = deviceId
    ? (snapshot?.roles || []).map((role) => ({
        value: global ? role.id : computerObjectId(deviceId, role.id),
        label: role.name,
      }))
    : local.roles
        .filter((role) => !role.archivedAt)
        .map((role) => {
          const status = inspectRoleAssignment(local, role);
          return canStartLaunch(status)
            ? { value: role.id, label: role.name }
            : { value: role.id, label: `${role.name} · ${status.reason}`, disabled: true };
        });
  const roleLabel = global
    ? translate("默认负责角色", "Default responsible role")
    : translate("负责角色", "Responsible roles");
  return (
    <>
      <div className="inbox-field">
        <span>{modeLabel}</span>
        <div className="inbox-role-fields-row">
          <Select
            label={global ? modeLabel : translate("角色选择方式", "Role Selection")}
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
        </div>
        {!global && policy.roleMode === "auto" && (
          <p className="inbox-muted">
            {matchedRole
              ? translate("后续轮次使用「{0}」。", "Later turns use {0}.", matchedRole)
              : translate(
                  "先用所选执行器启动。后台匹配到的角色用于后续轮次。",
                  "Start with the selected executor and use the role matched in the background for later turns.",
                )}
          </p>
        )}
      </div>
      {policy.roleMode === "specified" && (
        <div className="inbox-field">
          <span>{roleLabel}</span>
          <Select
            label={roleLabel}
            disabled={disabled || !canSpecify}
            value={policy.roleId || ""}
            placeholder={translate("原角色不可用", "The original role is not available")}
            onValueChange={(roleId) =>
              onChange({ roleMode: "specified", roleId: roleId || undefined })
            }
            options={[
              { value: "", label: translate("请选择角色", "Please select a character.") },
              ...roleChoices,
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
  // The local store receives settings-specific host events. Paired computers
  // expose their changes through the task centre version.
  const remoteVersion = deviceId ? version : undefined;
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
  }, [deviceId, remoteVersion]);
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
        aria-label={
          settings?.enabled
            ? translate("暂停自动调度", "Pause automatic dispatch")
            : translate("开启自动调度", "Enable auto-dispatch")
        }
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
        <span>
          {settings?.enabled
            ? translate("自动调度中", "Automatically scheduling")
            : translate("自动调度", "Auto-dispatch")}
        </span>
      </Button>
      <Menu
        label={translate("更多任务操作", "More Task Operations")}
        trigger={
          <Button
            ref={moreButton}
            className="inbox-header-button"
            aria-label={translate("更多任务操作", "More Task Operations")}
          >
            <MoreHorizontal size={17} />
          </Button>
        }
        items={[
          {
            label: translate("自动调度设置", "Auto-dispatch settings"),
            onSelect: () => openDialog("settings"),
            disabled: busy,
          },
          {
            label: translate("全局设置", "Global Settings"),
            onSelect: () => openDialog("defaults"),
            disabled: !defaults || busy || !supportsDefaults,
          },
          {
            label: translate("创建任务队列", "Create task queue"),
            onSelect: () => openDialog("create-queue"),
            disabled: !settings || busy || settings.columns.length >= 20,
          },
          {
            label: translate("管理任务队列", "Manage Task Queue"),
            onSelect: () => openDialog("queues"),
            disabled: !settings || busy || !settings.columns.length,
          },
          {
            label: translate("批量管理", "Bulk management"),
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
          <Modal
            title={translate("自动调度设置", "Auto-dispatch settings")}
            onClose={() => setOpen(undefined)}
          >
            <ErrorState
              title={translate("无法读取调度设置", "Could not read schedule settings")}
              error={
                error || translate("正在读取执行电脑的设置…", "Reading executable settings...")
              }
            />
          </Modal>
        ))}
    </>
  );
}
const concurrencyOptions = [
  {
    value: "1",
    get label() {
      return translate("1 个任务", "1 task");
    },
  },
  {
    value: "3",
    get label() {
      return translate("3 个任务", "3 tasks");
    },
  },
  {
    value: "5",
    get label() {
      return translate("5 个任务", "5 tasks");
    },
  },
  {
    value: "custom",
    get label() {
      return translate("自定义", "Customize");
    },
  },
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
      title={translate("自动调度设置", "Auto-dispatch settings")}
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
            setConcurrencyError(
              translate("请输入 1–8 之间的整数。", "Please enter an integer between 1-8."),
            );
            customConcurrencyInput.current?.focus();
            return;
          }
          if (draft.rules.length > 32000) {
            message(
              translate(
                "执行电脑规则最多 32000 个字符。",
                "Implement computer rules with a maximum of 32,000 characters.",
              ),
              "error",
            );
            return;
          }
          void onSave({ ...draft, concurrency }).catch(() => {});
        }}
      >
        <div className="task-automation-settings-fields">
          <div>
            <div className="inbox-field">
              <span>{translate("同时执行任务数", "Number of Concurrent Tasks")}</span>
              <div className="inbox-concurrency-controls">
                <div
                  className="inbox-concurrency-options"
                  role="radiogroup"
                  aria-label={translate("同时执行任务数", "Number of Concurrent Tasks")}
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
                    aria-label={translate(
                      "自定义并发任务数",
                      "Customally defined simultaneous tasks",
                    )}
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
                      setConcurrencyError(
                        translate(
                          "请输入 1–8 之间的整数。",
                          "Please enter an integer between 1-8.",
                        ),
                      );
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
            <p className="inbox-muted">
              {translate(
                "修改从下一轮生效，同一项目支持多个任务并行执行",
                "Changes effective from next round, same project supporting multiple tasks in parallel",
              )}
            </p>
          </div>
          <ScheduleNotificationPicker
            label={translate("需要我处理时通知", "I'll be informed when you need me to handle it.")}
            help={translate(
              "默认系统通知，可同步到所选渠道",
              "Default system notification, synchronised to selected channel",
            )}
            computerId={deviceId}
            value={draft.notificationChannelIds}
            disabled={busy}
            onChange={(notificationChannelIds) => setDraft({ ...draft, notificationChannelIds })}
          />
          <div className="inbox-settings-field-group">
            <div className="inbox-field">
              <span>
                {translate(
                  "自动释放已完成任务工作区",
                  "Automatically release completed workspaces",
                )}
              </span>
              <Select
                label={translate("工作区自动回收", "Automatic recovery of workspaces")}
                value={String(draft.retentionDays || "")}
                disabled={busy}
                onValueChange={(value) =>
                  setDraft({ ...draft, retentionDays: value ? Number(value) : undefined })
                }
                options={[
                  { value: "", label: translate("关闭 · 保留现场", "Close • Keep site") },
                  {
                    value: "7",
                    label: translate(
                      "验收或归档 7 天后",
                      "Receiving and inspection or archiving 7 days later",
                    ),
                  },
                  {
                    value: "30",
                    label: translate(
                      "验收或归档 30 天后",
                      "Receiving, inspection or archiving 30 days later",
                    ),
                  },
                ]}
              />
            </div>
            <p className="inbox-muted">
              {translate(
                "保存成果后释放自动创建的空闲工作区，保留用户指定目录",
                "Release the automatically created idle workspace after saving the results, retaining the user-specified directory.",
              )}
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
            {translate("取消", "Cancel")}
          </Button>
          <Button className="primary" type="submit" disabled={busy} loading={busy}>
            {translate("保存调度设置", "Save Schedule Settings")}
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
      title={translate("全局设置", "Global Settings")}
      className="task-automation-settings-modal task-defaults-settings-modal"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={save}>
        <div className="task-automation-settings-fields">
          <p className="inbox-muted">
            {translate(
              "新建任务默认继承这里的执行器、模型、思考深度",
              "New task by default inherits the executor, model, depth of thought here",
            )}
            {supportsRoleDefaults
              ? translate("、操作权限和角色分配", "Operation permissions and role assignments")
              : translate("和操作权限", "And permissions")}
            {translate(
              "，任务详情中可以单独调整。",
              ", the task details can be adjusted separately.",
            )}
          </p>
          <div className="inbox-agent-fields">
            <label className="inbox-field">
              <span>{translate("默认执行器", "Default Executor")}</span>
              <Select
                label={translate("默认执行器", "Default Executor")}
                value={agentId}
                placeholder={translate("原执行器不可用", "Original executor not available")}
                disabled={busy || (!!deviceId && !remoteOnline)}
                options={[
                  { value: "", label: translate("跟随任务选择", "Follow Task Selection") },
                  ...agentOptions,
                ]}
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
              <span>{translate("默认操作权限", "Default operating permissions")}</span>
              <Select
                label={translate("默认操作权限", "Default operating permissions")}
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
                warmAgents={false}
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
                  modeLabel={translate("默认角色分配", "Default role allocation")}
                  disabled={busy || (!!deviceId && !remoteOnline)}
                  onChange={(value) => setDraft((current) => ({ ...current, ...value }))}
                />
              </div>
            )}
          </div>
          {!agentId && (
            <p className="inbox-muted">
              {translate(
                "选择默认执行器后，可以指定默认模型。",
                "After selecting the default executor, you can specify the default model.",
              )}
            </p>
          )}
          {error && (
            <p className="inbox-operation-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <Button type="button" className="secondary" disabled={busy} onClick={onClose}>
            {translate("取消", "Cancel")}
          </Button>
          <Button className="primary" type="submit" disabled={busy || needsRole} loading={busy}>
            {translate("保存全局设置", "Save global settings")}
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
      translate(
        "已将「{0}」移至第 {1} 位",
        'Move "{0}" to {1}',
        queues[index].name || translate("未命名队列", "Unnamed queue"),
        index + direction + 1,
      ),
    );
  };
  return (
    <Modal
      title={
        creating
          ? translate("创建任务队列", "Create task queue")
          : translate("管理任务队列", "Manage Task Queue")
      }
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
              <p className="inbox-muted">
                {translate(
                  "队列用于按业务归组，任务流转时保留所属队列。",
                  "Queues are used to group operations and keep the queues when tasks flow.",
                )}
              </p>
              {!!queues.length && (
                <div className="inbox-workflow-heading" aria-hidden="true">
                  <span>{translate("队列名称", "Queue Name")}</span>
                  <span>{translate("顺序", "In order")}</span>
                  <span />
                </div>
              )}
              {queues.map((column, index) => (
                <div className="inbox-workflow-row" key={column.id}>
                  <Input
                    aria-label={translate("队列名称 {0}", "Queue Name {0}", index + 1)}
                    required
                    maxLength={30}
                    placeholder={translate("例如：版本发布", "For example: release of the version")}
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
                    aria-label={translate(
                      "调整队列顺序：{0}",
                      "Adjust Queue Order: {0}",
                      column.name || index + 1,
                    )}
                  >
                    <Button
                      type="button"
                      className="icon-button"
                      aria-label={translate(
                        "上移队列：{0}",
                        "Move Queue Up: {0}",
                        column.name || index + 1,
                      )}
                      title={translate("上移", "Move Up")}
                      disabled={busy || index === 0}
                      onClick={() => moveQueue(column.id, -1)}
                    >
                      <ArrowUp size={15} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      className="icon-button"
                      aria-label={translate(
                        "下移队列：{0}",
                        "Move down queue: {0}",
                        column.name || index + 1,
                      )}
                      title={translate("下移", "Move Down")}
                      disabled={busy || index === queues.length - 1}
                      onClick={() => moveQueue(column.id, 1)}
                    >
                      <ArrowDown size={15} aria-hidden="true" />
                    </Button>
                  </div>
                  <Button
                    type="button"
                    className="icon-button"
                    aria-label={translate("删除队列 {0}", "Remove Queue {0}", index + 1)}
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
                aria-label={translate("添加任务队列", "Add task queue")}
                title={translate("添加任务队列", "Add task queue")}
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
            {translate("取消", "Cancel")}
          </Button>
          <Button
            type="submit"
            className="primary"
            disabled={busy || (creating && !queues.length)}
            loading={busy}
          >
            {translate("保存任务队列", "Save task queue")}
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
    <section
      className="inbox-workspace-details"
      aria-label={translate("任务执行现场", "Task Execution Site")}
    >
      <h3>{translate("任务执行现场", "Task Execution Site")}</h3>
      {management?.workspaceCleanupRequested && (
        <p role="status" className="inbox-muted">
          {translate(
            "已登记清理请求，等待执行和终端退出后保存成果并释放空间。可在任务更多操作中取消清理。",
            "A cleanup request has been registered, waiting for execution and terminal exit to save results and release space. Cleanup can be canceled in more tasks.",
          )}
        </p>
      )}
      {item.executionWaiting && (
        <p className="inbox-muted">
          {management?.waitingSuspended
            ? translate(
                "已确认没有活动工具，等待期间释放执行槽位；进程仍保留。",
                "No active tools detected. Slots will be released during the waiting period; the process will still be retained.",
              )
            : translate(
                "等待请求期间仍有活动或尚未确认挂起，执行槽位继续保留。",
                "The execution slots will continue to be maintained while activities are still pending or have not yet been confirmed.",
              )}
        </p>
      )}
      <dl>
        <dt>{translate("全局调度", "Global scheduling")}</dt>
        <dd>
          {translate("已执行 ", "Implemented ")}
          {management?.attempt || 0}
          {translate(" 轮", " Wheel")}
        </dd>
        <dt>{translate("负责角色", "Responsible roles")}</dt>
        <dd>
          {management?.role?.name ||
            translate("执行前按策略选择", "Select according to strategy before implementation")}
          {management?.role?.id
            ? translate(" · 配置 v{0}", " • Configure v{0}", management.role.version)
            : ""}
        </dd>
        {management?.role && (
          <>
            <dt>{translate("选择依据", "Selection criteria")}</dt>
            <dd>{management.role.reason}</dd>
          </>
        )}
        {workspace && (
          <>
            <dt>{translate("工作区", "Workspace")}</dt>
            <dd>
              {workspace.status === "released"
                ? translate(
                    "现场已释放，成果保留",
                    "The scene was released and the results retained.",
                  )
                : workspace.custom
                  ? translate("用户指定的工作目录", "Job directory specified by the user")
                  : workspace.kind === "worktree"
                    ? translate(
                        "自动创建 · 独立 Git worktree",
                        "Automatically create. Independent Git worktree",
                      )
                    : translate(
                        "自动创建 · 独立任务目录",
                        "Auto Create • Independent Job Directory",
                      )}
              <code>{workspace.path}</code>
            </dd>
            <dt>{translate("清理方式", "Cleanup Method")}</dt>
            <dd>
              {workspace.custom
                ? translate(
                    "由你管理，自动回收、释放工作区和删除任务都不会删除此目录。",
                    "Managed by you. Automatically recycle, release the workspace, and delete tasks without deleting this directory.",
                  )
                : computerReference(item.id)
                  ? translate(
                      "按执行电脑的调度设置回收；也可手动释放。成果继续保留。",
                      "Recycle according to the scheduling settings of the execution computer; also manually release. Deliverables will continue to be retained.",
                    )
                  : retentionDays
                    ? translate(
                        "验收或归档 {0} 天后自动回收，也可手动释放。存在活动执行或未完成依赖时保留，成果继续保留。",
                        "Automatically recycle {0} days after acceptance or archiving, or manually release. Retain activities or unfinished dependencies, and continue to retain results.",
                        retentionDays,
                      )
                    : translate(
                        "自动回收已关闭，完成和归档后保留；可手动释放。成果继续保留。",
                        "Automatically recycles after closing, completing, and archiving; manually release if needed. Deliverables continue to be retained.",
                      )}
            </dd>
            <dt>{translate("持久成果", "Sustained results")}</dt>
            <dd>
              <code>{workspace.outputRoot}</code>
            </dd>
            {workspace.retainedCommit && (
              <>
                <dt>{translate("保留版本", "Keep Version")}</dt>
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
            {translate("打开持久成果目录", "Open Enduring Results Directory")}
          </Button>
        </div>
      )}
      {workspace && computerReference(item.id) && (
        <p className="inbox-muted">
          {translate(
            "工作目录位于执行电脑，请在该电脑上通过编辑器、终端或文件夹打开。",
            "The work directory is located on the executable computer. Open it on that computer via an editor, terminal or folder.",
          )}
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
          <summary>{translate("本轮规则快照", "A snapshot of this round of rules")}</summary>
          <pre>{management.rulesSnapshot}</pre>
        </details>
      )}
    </section>
  );
}
