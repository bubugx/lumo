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

export function LumoEntry({
  active,
  deviceId,
  onSelect,
}: {
  active: boolean;
  deviceId?: string;
  onSelect: () => void;
}) {
  const session = useHub((state) =>
    state.sessions.find((item) => item.kind === "lumo" && !item.archivedAt),
  );
  const work = useLumoWork(session?.id || "");
  const appearance = useHub((state) => state.lumoAppearance);
  useEffect(
    () => (session && !deviceId ? watchLumoWork(session.id) : undefined),
    [session?.id, deviceId],
  );
  return deviceId ? (
    <RemoteLumoEntry key={deviceId} deviceId={deviceId} onSelect={onSelect} />
  ) : (
    <Entry
      active={active}
      activity={localLumoActivity(session, work)}
      onOpen={() => {
        onSelect();
        openLumo();
      }}
      appearance={appearance}
    />
  );
}

function RemoteLumoEntry({ deviceId, onSelect }: { deviceId: string; onSelect: () => void }) {
  const connection = useComputerConnection(deviceId);
  const target = useComputerWorkspace((state) => state.active);
  const [opening, setOpening] = useState(false);
  const revoked = connection?.authorization === "revoked";
  const online = !revoked && connection?.status === "connected";
  const snapshot = revoked ? undefined : connection?.snapshot;
  const parent = snapshot?.sessions.find((item) => item.kind === "lumo" && !item.archivedAt);
  const name = computerName(deviceId);
  const unavailable = revoked
    ? translate(
        "电脑连接已移除或授权已失效。",
        "The computer was disconnected or its authorization expired.",
      )
    : !online
      ? translate(
          "{0} 暂时无法连接，请恢复连接后重试。",
          "{0} is offline. Reconnect and try again.",
          name,
        )
      : !snapshot?.capabilities?.includes("lumo")
        ? translate("请更新 {0} 上的 Lumo", "Please update Lumo on {0}", name)
        : undefined;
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
    if (!online && parent) {
      onSelect();
      openComputerSession(deviceId, parent.id);
      return;
    }
    if (unavailable) {
      useHub.getState().notify(unavailable);
      return;
    }
    onSelect();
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
  return (
    <Entry
      active={!!parent && target?.deviceId === deviceId && target.sessionId === parent.id}
      activity={activity}
      busy={opening}
      title={
        !online && parent
          ? translate("查看 {0} 的 Lumo 管家记录", "View {0}'s Lumo Assistant history", name)
          : unavailable || translate("打开 {0} 的 Lumo 管家", "Open {0}'s Lumo Assistant", name)
      }
      onOpen={() => void open()}
    />
  );
}

function Entry({
  active,
  activity,
  onOpen,
  busy,
  title,
  appearance,
}: {
  active: boolean;
  activity: ReturnType<typeof lumoActivity>;
  onOpen: () => void;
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
      className={`lumo-entry sidebar-action${active ? " active" : ""}`}
      aria-label={translate("Lumo 统一管家", "Lumo Assistant")}
      aria-current={active ? "page" : undefined}
      title={
        [title, activity?.description].filter(Boolean).join(" · ") ||
        translate("Lumo 统一管家", "Lumo Assistant")
      }
      loading={busy}
      onClick={onOpen}
    >
      {!busy && (
        <LumoAppearanceImage
          className="sidebar-action-icon lumo-entry-icon"
          appearance={appearance}
        />
      )}
      <span className="sidebar-action-label lumo-entry-name">Lumo</span>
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
