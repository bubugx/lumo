import { t as translate } from "../lib/i18n";
import { useState, useSyncExternalStore } from "react";
import { Monitor } from "lucide-react";
import { Button as UiButton, Checkbox } from "@lumo/ui";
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
      label={translate("协作电脑", "Collaborative computers")}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <UiButton className="plain" disabled={disabled}>
          <Monitor size={14} />
          {translate("协作电脑", "Collaborative computers ")}
          {session.deviceTargets?.length ? ` ${session.deviceTargets.length}` : ""}
        </UiButton>
      }
    >
      <div className="device-picker">
        <strong>{translate("当前会话可调度的电脑", "Computer for current session")}</strong>
        <p className="muted">
          {translate(
            "勾选后，Agent 可分配子任务，你也可以在当前会话中 @ 这台电脑。",
            "After ticking, Agent assigns sub-tasks and you can also do this computer in the current session @.",
          )}
        </p>
        {targets.map((t) => (
          <div className="device-picker-item" key={t.deviceId}>
            <label>
              <Checkbox
                checked={t.enabled}
                onChange={(e) => update(t.deviceId, t.workspaceId, t.agentId, e.target.checked)}
              />
              <span>{t.deviceName}</span>
              <small className="muted">
                {t.online ? translate("已连接", "Connected") : translate("离线", "Offline")}
              </small>
            </label>
            {t.enabled && (
              <>
                <Select
                  label={translate("{0} 执行项目", "{0} Implementation Project", t.deviceName)}
                  value={t.workspaceId}
                  options={[
                    {
                      value: "",
                      label: translate("选择目标电脑的项目", "Project to select a target computer"),
                    },
                    ...(t.state?.snapshot.workspaces || []).map((w) => ({
                      value: w.id,
                      label: w.name,
                    })),
                  ]}
                  onValueChange={(value) => update(t.deviceId, value, t.agentId)}
                />
                <Select
                  label={translate("{0} 执行器", "{0} executor", t.deviceName)}
                  value={t.agentId}
                  options={[
                    {
                      value: "",
                      label: translate("选择目标电脑的执行器", "Select target computer executor"),
                    },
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
