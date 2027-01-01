import { t as translate } from "../lib/i18n";
import { useSyncExternalStore } from "react";
import { Checkbox } from "@lumo/ui";
import { devices } from "../lib/devices";
import type { Role } from "../lib/types";
import { SelectField } from "./Select";

const snapshot = () => devices.state;

/** The shared role form owns defaults; session project/executor authorization stays separate. */
export function RoleExecutionSettings({
  role,
  onChange,
}: {
  role: Role;
  onChange: (execution: Role["execution"]) => void;
}) {
  useSyncExternalStore(devices.subscribe, snapshot);
  const execution = role.execution;
  const restricted = execution?.allowedDeviceIds !== undefined;
  const registered = devices.state.devices || [];
  const missing = (execution?.allowedDeviceIds || []).filter(
    (id) => !registered.some((device) => device.id === id),
  );
  const choices = [
    ...registered.map((device) => ({ id: device.id, name: device.name })),
    ...missing.map((id) => ({ id, name: translate("已移除的电脑", "Removed computers") })),
  ];
  const update = (patch: Partial<NonNullable<Role["execution"]>>) => {
    const next = { ...execution, ...patch };
    if (
      next.allowedDeviceIds &&
      next.preferredDeviceId &&
      next.preferredDeviceId !== "local" &&
      !next.allowedDeviceIds.includes(next.preferredDeviceId)
    )
      next.preferredDeviceId = undefined;
    onChange(next);
  };
  return (
    <section
      className="role-execution-settings"
      aria-label={translate(
        "角色执行位置与协作偏好",
        "Role execution position and collaboration preferences",
      )}
    >
      <div className="role-execution-heading">
        <h3>
          {translate("执行位置与协作偏好", "Execution location and collaboration preferences")}
        </h3>
        <p className="form-hint">
          {translate(
            "以下偏好用于远端子任务，角色本身仍在本机执行。",
            "The following preferences are for remote subtasks, the role is still executed locally.",
          )}
        </p>
      </div>
      <label>
        {translate("可用协作电脑", "Collaborative computers available")}
        <SelectField
          aria-label={translate("角色可用协作电脑", "Role has available collaboration computers")}
          value={restricted ? "selected" : "session"}
          onChange={(event) =>
            update({
              allowedDeviceIds: event.target.value === "session" ? undefined : [],
            })
          }
        >
          <option value="session">
            {translate("沿用当前会话允许的电脑", "Use the computers allowed for this session")}
          </option>
          <option value="selected">
            {translate("仅允许以下电脑", "Only allowed on these computers")}
          </option>
        </SelectField>
      </label>
      {restricted && (
        <div className="role-execution-devices">
          {choices.map((device) => {
            const state = devices.snapshotFor(device.id);
            const online = state?.status === "connected";
            const status = !registered.some((item) => item.id === device.id)
              ? translate("已移除，无法派发", "Removed, unable to send")
              : !online
                ? translate("离线，能力待核对", "Offline, capabilities pending verification")
                : !state?.snapshot.capabilities?.includes("device_tasks")
                  ? translate(
                      "已连接，暂不支持协作派发",
                      "Connected, collaborative dispatch not supported",
                    )
                  : translate(
                      "{0} 个项目 · {1} 个执行器",
                      "{0} Project {1} executors",
                      state.snapshot.workspaces.length,
                      state.snapshot.agents.length,
                    );
            return (
              <label key={device.id} className="role-execution-device">
                <Checkbox
                  checked={execution?.allowedDeviceIds?.includes(device.id) || false}
                  onChange={(event) =>
                    update({
                      allowedDeviceIds: event.target.checked
                        ? [...(execution?.allowedDeviceIds || []), device.id]
                        : execution?.allowedDeviceIds?.filter((id) => id !== device.id),
                    })
                  }
                />
                <span>
                  <span>{device.name}</span>
                  <small className="muted">{status}</small>
                </span>
              </label>
            );
          })}
          <p className="form-hint">
            {choices.length
              ? translate(
                  "未勾选电脑时，此角色不向远端派发。",
                  "When a computer is not selected, this role does not dispatch to the remote.",
                )
              : translate(
                  "尚未添加协作电脑；可在设备与协作中添加。",
                  "No collaborative computers added yet. Add them in the devices and collaborations section.",
                )}
          </p>
        </div>
      )}
      <label>
        {translate("执行偏好", "Execution preferences")}
        <SelectField
          aria-label={translate("角色执行偏好", "Role Execution Preferences")}
          value={execution?.preferredDeviceId || ""}
          onChange={(event) => update({ preferredDeviceId: event.target.value || undefined })}
        >
          <option value="">
            {translate("按任务与实时环境选择", "Selection by task and real-time environment")}
          </option>
          <option value="local">
            {translate("优先在本机处理", "Priority processed on-board")}
          </option>
          {choices
            .filter((device) => !restricted || execution?.allowedDeviceIds?.includes(device.id))
            .map((device) => (
              <option key={device.id} value={device.id}>
                {translate("优先协作：", "Priority collaboration:")}
                {device.name}
              </option>
            ))}
        </SelectField>
      </label>
      <p className="form-hint">
        {translate(
          "明确指定的电脑优先；派发时仍需核对角色范围、项目与执行器授权。",
          "Clear designation of computer priorities; roles, projects and executor authorizations still need to be checked when dispatched.",
        )}
      </p>
    </section>
  );
}
