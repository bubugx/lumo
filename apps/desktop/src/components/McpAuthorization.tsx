import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { List, RefreshCw } from "lucide-react";
import { Modal } from "./Modal";
type Inventory = {
  tools: number;
  toolList: { name: string; description?: string }[];
};
const cache = new Map<string, { at: number; value: Promise<Inventory> }>();
let tail = Promise.resolve();
const inspect = (name: string, config: Record<string, unknown>, refresh = false) => {
  const key = JSON.stringify({ name, config });
  const previous = cache.get(key);
  if (!refresh && previous && Date.now() - previous.at < 300000) return previous.value;
  // Inventory is read only when requested, without installing another client
  // or opening OAuth. Serialize process startup to avoid a CPU spike.
  const value = tail.then(() => call<Inventory>("mcp_inspect", { server: { ...config, name } }));
  tail = value.then(
    () => {},
    () => {},
  );
  cache.set(key, { at: Date.now(), value });
  return value;
};
export function McpAuthorization({
  name,
  config,
  enabled = true,
}: {
  name: string;
  config: Record<string, unknown>;
  enabled?: boolean;
}) {
  const [inventory, setInventory] = useState<Inventory>();
  const [showTools, setShowTools] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const key = JSON.stringify({ name, config });
  const operation = useRef(0);
  useEffect(() => {
    ++operation.current;
    setInventory(undefined);
    setBusy(false);
    setError("");
    return () => {
      ++operation.current;
    };
  }, [name, key, enabled]);
  const refresh = async (authorize = false) => {
    const request = ++operation.current;
    setBusy(true);
    try {
      const value = authorize
        ? await call<Inventory>("mcp_connect", { server: { ...config, name } })
        : await inspect(name, config, true);
      if (authorize) cache.set(key, { at: Date.now(), value: Promise.resolve(value) });
      if (operation.current !== request) return;
      setInventory(value);
      setError("");
    } catch (e) {
      if (operation.current === request) {
        setInventory(undefined);
        const message = errorText(e);
        setError(message);
        useHub.getState().notify(`${name}：${message}`);
      }
    } finally {
      if (operation.current === request) setBusy(false);
    }
  };
  return (
    <div className="mcp-inventory">
      <div className="mcp-inventory-status">
        <span role="status">
          {!enabled
            ? translate("已停用", "Disabled")
            : busy
              ? error
                ? translate("正在连接…", "Connecting...")
                : translate("正在读取工具…", "Reading tool...")
              : inventory
                ? translate("{0} 个可用工具", "{0} available tools", inventory.tools)
                : error
                  ? translate("工具暂不可用", "Tools are not available")
                  : translate("尚未检测", "Not tested yet")}
        </span>
      </div>
      {enabled && (
        <div className="mcp-inventory-actions">
          {!!error && !config.command && config.type !== "sse" && (
            <UiButton
              className="secondary mcp-connect-button"
              disabled={busy || !desktop}
              onClick={() => void refresh(true)}
            >
              {translate("连接 / 授权", "Connection / Authorization")}
            </UiButton>
          )}
          {inventory && (
            <UiButton
              className="icon-button"
              title={translate("查看工具列表", "Tool list view")}
              aria-label={translate("{0} 查看工具列表", "{0} tool list view", name)}
              onClick={() => setShowTools(true)}
            >
              <List size={15} />
            </UiButton>
          )}
          <UiButton
            className="icon-button"
            title={translate("刷新工具", "Refresh Tool")}
            aria-label={translate("{0} 刷新工具", "{0} refresh tool", name)}
            disabled={busy || !desktop}
            loading={busy}
            onClick={() => void refresh()}
          >
            <RefreshCw size={15} />
          </UiButton>
        </div>
      )}
      {showTools && inventory && (
        <Modal
          title={translate("{0} · {1} 个工具", "{0} · {1} tools", name, inventory.tools)}
          onClose={() => setShowTools(false)}
        >
          <div className="mcp-tool-list">
            {inventory.toolList.map((tool, index) => (
              <article key={tool.name + index}>
                <strong>{tool.name}</strong>
                {tool.description && <p>{tool.description}</p>}
              </article>
            ))}
            {!inventory.tools && (
              <p>
                {translate(
                  "此服务未提供可调用工具。",
                  "McpAuthorization This service does not provide callable tools.",
                )}
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
