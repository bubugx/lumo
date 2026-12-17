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
    ...missing.map((id) => ({ id, name: "已移除的电脑" })),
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
    <section className="role-execution-settings" aria-label="角色执行位置与协作偏好">
      <strong>执行位置与协作偏好</strong>
      <p className="form-hint">以下偏好用于远端子任务，角色本身仍在本机执行。</p>
      <label>
        可用协作电脑
        <SelectField
          aria-label="角色可用协作电脑"
          value={restricted ? "selected" : "session"}
          onChange={(event) =>
            update({
              allowedDeviceIds: event.target.value === "session" ? undefined : [],
            })
          }
        >
          <option value="session">沿用当前会话允许的电脑</option>
          <option value="selected">仅允许以下电脑</option>
        </SelectField>
      </label>
      {restricted && (
        <div className="role-execution-devices">
          {choices.map((device) => {
            const state = devices.snapshotFor(device.id);
            const online = state?.status === "connected";
            const status = !registered.some((item) => item.id === device.id)
              ? "已移除，无法派发"
              : !online
                ? "离线，能力待核对"
                : !state?.snapshot.capabilities?.includes("device_tasks")
                  ? "已连接，暂不支持协作派发"
                  : `${state.snapshot.workspaces.length} 个项目 · ${state.snapshot.agents.length} 个执行器`;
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
              ? "未勾选电脑时，此角色不向远端派发。"
              : "尚未添加协作电脑；可在设备与协作中添加。"}
          </p>
        </div>
      )}
      <label>
        执行偏好
        <SelectField
          aria-label="角色执行偏好"
          value={execution?.preferredDeviceId || ""}
          onChange={(event) => update({ preferredDeviceId: event.target.value || undefined })}
        >
          <option value="">按任务与实时环境选择</option>
          <option value="local">优先在本机处理</option>
          {choices
            .filter((device) => !restricted || execution?.allowedDeviceIds?.includes(device.id))
            .map((device) => (
              <option key={device.id} value={device.id}>
                优先协作：{device.name}
              </option>
            ))}
        </SelectField>
      </label>
      <p className="form-hint">明确指定的电脑优先；派发时仍需核对角色范围、项目与执行器授权。</p>
    </section>
  );
}
