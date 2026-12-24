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

export function ComputerScopePicker({ section }: { section: ComputerSection }) {
  const computers = useComputerWorkspace((state) => state.computers);
  const scope = useComputerWorkspace((state) => state.scopes[section]);
  const localName = useComputerWorkspace((state) => state.localName);
  const [query, setQuery] = useState("");
  if (!computers.length) return null;
  const selected =
    scope === "local"
      ? "这台电脑"
      : scope === "all"
        ? "全部电脑"
        : computers.find((computer) => computer.id === scope)?.name || "这台电脑";
  return (
    <Dropdown.Root
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <Dropdown.Trigger asChild>
        <Button
          className="computer-scope-trigger plain"
          title={`电脑范围：${selected}`}
          aria-label={`电脑范围：${selected}`}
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
                aria-label="搜索电脑"
                value={query}
                placeholder="搜索电脑…"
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
              { id: "local", name: "这台电脑", detail: localName },
              { id: "all", name: "全部电脑", detail: "" },
              ...computers
                .filter(
                  (computer) => !query || computer.name.toLowerCase().includes(query.toLowerCase()),
                )
                .map((computer) => ({
                  id: computer.id,
                  name: computer.name,
                  detail:
                    computer.status === "connected"
                      ? "已连接"
                      : computer.status === "connecting"
                        ? "连接中"
                        : "无法连接",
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
                  重新连接
                </Dropdown.Item>
              </>
            )}
          <Dropdown.Separator className="menu-separator" />
          <Dropdown.Item className="menu-item" onSelect={() => openComputerSettings(true)}>
            连接电脑…
          </Dropdown.Item>
          <Dropdown.Item className="menu-item" onSelect={() => openComputerSettings()}>
            管理电脑…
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
        ? `${unavailable.length} 台电脑未连接，显示上次同步的记录。`
        : failed.length
          ? failed.map((computer) => indexes[computer.id].error).join(" ")
          : `正在读取 ${initialLoading.map((computer) => computer.name).join("、")} 的会话列表…`}
      {!!failed.length && (
        <Button
          className="plain"
          onClick={() => {
            for (const computer of failed) void refreshComputerIndex(computer.id, true);
          }}
        >
          重新读取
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
        ? `正在读取 ${waiting.map((computer) => computer.name).join("、")} 的记录…`
        : "",
      ...failed.map(
        (computer) =>
          `${computer.name}：${computer.status !== "connected" ? "未连接，已有记录保留，连接后可继续操作。" : pages[computer.id].error}`,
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
          重新读取
        </Button>
      )}
    </div>
  );
}
