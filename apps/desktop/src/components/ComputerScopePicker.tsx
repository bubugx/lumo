import { t as translate } from "../lib/i18n";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Button, SearchInput } from "@lumo/ui";
import { Check, ChevronDown, Monitor, RefreshCw } from "lucide-react";
import { useState } from "react";
import {
  setComputerScope,
  refreshComputerIndex,
  useComputerWorkspace,
  type ComputerSection,
} from "../lib/computer-workspace";
import { devices } from "../lib/devices";
import { useHub } from "../lib/store";
import { errorText } from "../lib/bridge";
import "./computer-workspace.less";

export function openComputerSettings(connect = false) {
  useHub.getState().update({
    page: "settings",
    settingsTarget: { tab: "remote", itemId: connect ? "connect-computer" : "computers" },
  });
}

export function ComputerScopePicker({
  section,
  selectedScope,
  availableScopes,
}: {
  section: ComputerSection;
  selectedScope?: string;
  availableScopes?: string[];
}) {
  const allComputers = useComputerWorkspace((state) => state.computers);
  const savedScope = useComputerWorkspace((state) => state.scopes[section]);
  const computers = availableScopes
    ? allComputers.filter(({ id }) => availableScopes.includes(id))
    : allComputers;
  const scope = selectedScope ?? savedScope;
  const localName = useComputerWorkspace((state) => state.localName);
  const [query, setQuery] = useState("");
  if (!computers.length) return null;
  const selected =
    scope === "local"
      ? translate("这台电脑", "This computer.")
      : scope === "all"
        ? translate("全部电脑", "All computers")
        : computers.find((computer) => computer.id === scope)?.name ||
          translate("这台电脑", "This computer.");
  return (
    <Dropdown.Root
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <Dropdown.Trigger asChild>
        <Button
          className="computer-scope-trigger plain"
          title={translate("电脑范围：{0}", "Computer Scope: {0}", selected)}
          aria-label={translate("电脑范围：{0}", "Computer Scope: {0}", selected)}
        >
          <Monitor size={14} aria-hidden="true" />
          <span>{selected}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </Button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className="menu-content computer-scope-menu"
          sideOffset={5}
          align="start"
          collisionPadding={12}
        >
          {computers.length > 5 && (
            <div className="computer-scope-search">
              <SearchInput
                aria-label={translate("搜索电脑", "Search computers")}
                value={query}
                placeholder={translate("搜索电脑…", "Search computers…")}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" && event.key !== "ArrowDown") event.stopPropagation();
                }}
              />
            </div>
          )}
          <Dropdown.RadioGroup
            value={scope}
            onValueChange={(value) => setComputerScope(section, value)}
          >
            {[
              ...(!availableScopes || availableScopes.includes("local")
                ? [
                    {
                      id: "local",
                      name: translate("这台电脑", "This computer."),
                      detail: localName,
                    },
                  ]
                : []),
              ...(section === "teams"
                ? []
                : [{ id: "all", name: translate("全部电脑", "All computers"), detail: "" }]),
              ...computers
                .filter(
                  (computer) => !query || computer.name.toLowerCase().includes(query.toLowerCase()),
                )
                .map((computer) => ({
                  id: computer.id,
                  name: computer.name,
                  detail:
                    computer.status === "connected"
                      ? translate("已连接", "Connected")
                      : computer.status === "connecting"
                        ? translate("连接中", "Connected")
                        : translate("无法连接", "Unable to connect"),
                })),
            ].map((computer) => (
              <Dropdown.RadioItem
                className="menu-item computer-scope-option"
                key={computer.id}
                value={computer.id}
              >
                <span>
                  <span>{computer.name}</span>
                  {computer.detail && <small>{computer.detail}</small>}
                </span>
                <Dropdown.ItemIndicator>
                  <Check size={14} aria-hidden="true" />
                </Dropdown.ItemIndicator>
              </Dropdown.RadioItem>
            ))}
          </Dropdown.RadioGroup>
          {scope !== "local" &&
            scope !== "all" &&
            computers.find((computer) => computer.id === scope)?.status !== "connected" && (
              <>
                <Dropdown.Separator className="menu-separator" />
                <Dropdown.Item
                  className="menu-item"
                  onSelect={() => {
                    void devices
                      .reconnectDevice(scope)
                      .catch((error) => useHub.getState().notify(errorText(error)));
                  }}
                >
                  <RefreshCw size={14} />
                  {translate("重新连接", "Reconnect")}
                </Dropdown.Item>
              </>
            )}
          <Dropdown.Separator className="menu-separator" />
          <Dropdown.Item className="menu-item" onSelect={() => openComputerSettings(true)}>
            {translate("连接电脑…", "Connect computers…")}
          </Dropdown.Item>
          <Dropdown.Item className="menu-item" onSelect={() => openComputerSettings()}>
            {translate("管理电脑…", "Manage computers…")}
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

export function ComputerIndexStatus({ section = "sessions" }: { section?: ComputerSection }) {
  const scope = useComputerWorkspace((state) => state.scopes[section]);
  const computers = useComputerWorkspace((state) => state.computers);
  const indexes = useComputerWorkspace((state) => state.indexes);
  if (scope === "local") return null;
  const selected = computers.filter((computer) => scope === "all" || computer.id === scope);
  const unavailable = selected.filter((computer) => computer.status !== "connected");
  const failed = selected.filter((computer) => indexes[computer.id]?.error);
  const initialLoading = selected.filter((computer) => {
    const index = indexes[computer.id];
    return computer.status === "connected" && (!index || (index.loading && !index.updated));
  });
  if (!unavailable.length && !failed.length && !initialLoading.length) return null;
  return (
    <div className="computer-index-status" role="status">
      {unavailable.length
        ? translate(
            "{0} 台电脑未连接，显示上次同步的记录。",
            "The {0} computer is not connected, showing the record of the last sync.",
            unavailable.length,
          )
        : failed.length
          ? failed.map((computer) => indexes[computer.id].error).join(" ")
          : translate(
              "正在读取 {0} 的会话列表…",
              "Reading {0} session list...",
              initialLoading.map((computer) => computer.name).join("、"),
            )}
      {!!failed.length && (
        <Button
          className="plain"
          onClick={() => {
            for (const computer of failed) void refreshComputerIndex(computer.id, true);
          }}
        >
          {translate("重新读取", "Re-read")}
        </Button>
      )}
    </div>
  );
}

export function useComputerPageStatus(
  section: ComputerSection,
  pages: Record<string, { loading: boolean; error: string; updated: number }>,
) {
  const scope = useComputerWorkspace((state) => state.scopes[section]);
  const computers = useComputerWorkspace((state) => state.computers);
  const selected =
    scope === "local"
      ? []
      : computers.filter((computer) => scope === "all" || computer.id === scope);
  const waiting = selected.filter(
    (computer) =>
      computer.status === "connected" && (!pages[computer.id] || pages[computer.id].loading),
  );
  const failed = selected.filter(
    (computer) => computer.status !== "connected" || pages[computer.id]?.error,
  );
  return {
    initial: selected.some((computer) => !pages[computer.id]?.updated),
    message: [
      waiting.length
        ? translate(
            "正在读取 {0} 的记录…",
            "Reading {0} records...",
            waiting.map((computer) => computer.name).join("、"),
          )
        : "",
      ...failed.map(
        (computer) =>
          `${computer.name}：${computer.status !== "connected" ? translate("未连接，已有记录保留，连接后可继续操作。", "Unconnected, records are maintained and can continue to operate after connection.") : pages[computer.id].error}`,
      ),
    ]
      .filter(Boolean)
      .join(" "),
    retry: failed.length > 0,
    offline: selected
      .filter((computer) => computer.status !== "connected")
      .map((computer) => computer.id),
  };
}
export function ComputerPageStatus({
  status,
  onRetry,
}: {
  status: ReturnType<typeof useComputerPageStatus>;
  onRetry: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  if (!status.message) return null;
  return (
    <div className="computer-index-status" role="status">
      {status.message}
      {status.retry && (
        <Button
          className="plain"
          loading={retrying}
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            void Promise.allSettled(status.offline.map((id) => devices.reconnectDevice(id)))
              .then(onRetry)
              .finally(() => setRetrying(false));
          }}
        >
          {translate("重新读取", "Re-read")}
        </Button>
      )}
    </div>
  );
}
