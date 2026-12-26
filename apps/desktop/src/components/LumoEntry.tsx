import { t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import { Clock3, Loader2, Pause, ShieldAlert } from "lucide-react";
import { Button } from "@lumo/ui";
import { lumoActivity } from "@lumo/protocol/lumo";
import type { Snapshot } from "@lumo/protocol/remote-types";
import { LumoAppearanceImage } from "./LumoAppearanceImage";
import { openLumo } from "../lib/lumo";
import { lumoActivity as localLumoActivity, useLumoWork } from "../lib/lumo-work";
import { watchLumoWork } from "../lib/lumo-work-host";
import {
  computerName,
  computerRequest,
  openComputerSession,
  useComputerConnection,
  useComputerWorkspace,
} from "../lib/computer-workspace";
import { devices } from "../lib/devices";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import "./LumoTasks.less";

export function LumoEntry({ active, deviceId }: { active: boolean; deviceId?: string }) {
  const session = useHub((state) =>
    state.sessions.find((item) => item.kind === "lumo" && !item.archivedAt),
  );
  const work = useLumoWork(session?.id || "");
  const appearance = useHub((state) => state.lumoAppearance);
  useEffect(() => (session ? watchLumoWork(session.id) : undefined), [session?.id]);
  return deviceId ? (
    <RemoteLumoEntry key={deviceId} deviceId={deviceId} />
  ) : (
    <Entry
      active={active}
      activity={localLumoActivity(session, work)}
      onOpen={openLumo}
      appearance={appearance}
    />
  );
}

function RemoteLumoEntry({ deviceId }: { deviceId: string }) {
  const connection = useComputerConnection(deviceId);
  const target = useComputerWorkspace((state) => state.active);
  const [opening, setOpening] = useState(false);
  const snapshot = connection?.authorization !== "revoked" ? connection?.snapshot : undefined;
  const parent = snapshot?.sessions.find((item) => item.kind === "lumo" && !item.archivedAt);
  const activity = lumoActivity(
    parent,
    (snapshot?.sessions || [])
      .filter(
        (item) => parent && item.lumoDelegation?.parentSessionId === parent.id && !item.archivedAt,
      )
      .map(({ status }) => ({ status })),
  );
  const open = async () => {
    if (opening) return;
    const before = useComputerWorkspace.getState();
    setOpening(true);
    try {
      const result = await computerRequest<{ id: string; snapshot: Snapshot }>(
        deviceId,
        "lumo_open",
      );
      devices.updateSnapshotFor(deviceId, result.snapshot);
      const current = useComputerWorkspace.getState();
      if (current.active === before.active && current.scopes.sessions === before.scopes.sessions)
        openComputerSession(deviceId, result.id);
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      setOpening(false);
    }
  };
  const supported = snapshot?.capabilities?.includes("lumo");
  return (
    <Entry
      active={!!parent && target?.sessionId === parent.id}
      activity={activity}
      busy={opening}
      disabled={connection?.status !== "connected" || !supported}
      title={
        connection?.status !== "connected"
          ? translate("{0} 暂时无法连接", "{0} temporarily cannot connect", computerName(deviceId))
          : supported
            ? translate("打开 {0} 的 Lumo 管家", "Open {0}'s Lumo manager.", computerName(deviceId))
            : translate(
                "请更新 {0} 上的 Lumo",
                "Update {0}'s Lumo manager.",
                computerName(deviceId),
              )
      }
      onOpen={() => void open()}
    />
  );
}

function Entry({
  active,
  activity,
  onOpen,
  disabled,
  busy,
  title,
  appearance,
}: {
  active: boolean;
  activity: ReturnType<typeof lumoActivity>;
  onOpen: () => void;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  appearance?: string;
}) {
  const Indicator =
    activity?.state === "approval"
      ? ShieldAlert
      : activity?.state === "queued"
        ? Clock3
        : activity?.state === "paused"
          ? Pause
          : Loader2;
  return (
    <Button
      className={`lumo-entry${active ? " active" : ""}`}
      aria-label={translate("Lumo 统一管家", "Lumo Unified Assistant")}
      title={
        [title, activity?.description].filter(Boolean).join(" · ") ||
        translate("Lumo 统一管家", "Lumo Unified Assistant")
      }
      disabled={disabled}
      loading={busy}
      onClick={onOpen}
    >
      {!busy && <LumoAppearanceImage className="lumo-entry-icon" appearance={appearance} />}
      <span className="lumo-entry-name">Lumo</span>
      {activity && (
        <span
          className="lumo-entry-status"
          data-state={activity.state}
          role="status"
          aria-label={activity.description}
        >
          <Indicator
            size={12}
            className={["running", "stopping"].includes(activity.state) ? "spin" : undefined}
            aria-hidden="true"
          />
          {activity.state !== "running" && activity.label}
        </span>
      )}
    </Button>
  );
}
