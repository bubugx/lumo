import { useState, useSyncExternalStore } from "react";
import { Monitor } from "lucide-react";
import { Button as UiButton } from "@lumo/ui";
import { devices } from "../lib/devices";
import { deviceTargets } from "../lib/device-conversation";
import type { Session } from "../lib/types";
import { Popover } from "./Popover";
import { Select } from "./Select";
const snapshot = () => devices.state;
export function useConversationDevices(session?: Session) {
  useSyncExternalStore(devices.subscribe, snapshot);
  return session ? deviceTargets(session) : [];
}
export function DevicePicker({
  session,
  patch,
  disabled,
}: {
  session: Session;
  patch: (data: Partial<Session>) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const targets = useConversationDevices(session);
  if (!targets.length || session.deviceTask) return null;
  const update = (deviceId: string, workspaceId: string, agentId: string, enabled = true) =>
    patch({
      deviceTargets: [
        ...(session.deviceTargets || []).filter((t) => t.deviceId !== deviceId),
        ...(enabled ? [{ deviceId, workspaceId, agentId }] : []),
      ],
    });
  return (
    <Popover
      label="协作电脑"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <UiButton className="plain" disabled={disabled}>
          <Monitor size={14} />
          协作电脑{session.deviceTargets?.length ? ` ${session.deviceTargets.length}` : ""}
        </UiButton>
      }
    >
      <div className="device-picker">
        <strong>当前会话可调度的电脑</strong>
        <p className="muted">勾选后允许 Agent 分配子任务；也可以直接 @ 电脑派活。</p>
        {targets.map((t) => (
          <div className="device-picker-item" key={t.deviceId}>
            <label>
              <input
                type="checkbox"
                checked={t.enabled}
                onChange={(e) => update(t.deviceId, t.workspaceId, t.agentId, e.target.checked)}
              />
              <span>{t.deviceName}</span>
              <small className="muted">{t.online ? "已连接" : "离线"}</small>
            </label>
            {t.enabled && (
              <>
                <Select
                  label={`${t.deviceName} 执行项目`}
                  value={t.workspaceId}
                  options={[
                    { value: "", label: "选择目标电脑的项目" },
                    ...(t.state?.snapshot.workspaces || []).map((w) => ({
                      value: w.id,
                      label: w.name,
                    })),
                  ]}
                  onValueChange={(value) => update(t.deviceId, value, t.agentId)}
                />
                <Select
                  label={`${t.deviceName} 执行器`}
                  value={t.agentId}
                  options={[
                    { value: "", label: "选择目标电脑的执行器" },
                    ...(t.state?.snapshot.agents || []).map((a) => ({
                      value: a.id,
                      label: a.name,
                    })),
                  ]}
                  onValueChange={(value) => update(t.deviceId, t.workspaceId, value)}
                />
              </>
            )}
          </div>
        ))}
      </div>
    </Popover>
  );
}
