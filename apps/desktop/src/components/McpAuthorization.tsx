import { Button as UiButton } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { List, RefreshCw } from "lucide-react";
import { Modal } from "./Modal";
type Inventory = {
  tools: number;
  toolList: { name: string; description?: string }[];
};
const cache = new Map<string, { at: number; value: Promise<Inventory> }>();
let tail = Promise.resolve();
const inspect = (
  name: string,
  config: Record<string, unknown>,
  refresh = false,
) => {
  const key = JSON.stringify({ name, config });
  const previous = cache.get(key);
  if (!refresh && previous && Date.now() - previous.at < 300000)
    return previous.value;
  // Inventory is read once per settings visit, without installing another
  // client or opening OAuth. Serialize process startup to avoid a CPU spike.
  const value = tail.then(() =>
    call<Inventory>("mcp_inspect", { server: { ...config, name } }),
  );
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
    const request = ++operation.current;
    setInventory(undefined);
    setBusy(false);
    setError("");
    if (!desktop || !enabled) return;
    setBusy(true);
    void inspect(name, config)
      .then((value) => {
        if (operation.current === request) setInventory(value);
      })
      .catch((e) => {
        if (operation.current === request) setError(errorText(e));
      })
      .finally(() => {
        if (operation.current === request) setBusy(false);
      });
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
      if (authorize)
        cache.set(key, { at: Date.now(), value: Promise.resolve(value) });
      if (operation.current !== request) return;
      setInventory(value);
      setError("");
    } catch (e) {
      if (operation.current === request) {
        setInventory(undefined);
        setError(errorText(e));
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
            ? "已停用"
            : busy
              ? error
                ? "正在连接…"
                : "正在读取工具…"
              : inventory
                ? `${inventory.tools} 个可用工具`
                : "工具暂不可用"}
        </span>
        {enabled && !busy && error && (
          <p className="mcp-inventory-error" role="status" title={error}>
            {error}
          </p>
        )}
      </div>
      {enabled && (
        <div className="mcp-inventory-actions">
          {!!error && !config.command && config.type !== "sse" && (
            <UiButton
              className="secondary mcp-connect-button"
              disabled={busy || !desktop}
              onClick={() => void refresh(true)}
            >
              连接 / 授权
            </UiButton>
          )}
          {inventory && (
            <UiButton
              className="icon-button"
              title="查看工具列表"
              aria-label={`${name} 查看工具列表`}
              onClick={() => setShowTools(true)}
            >
              <List size={15} />
            </UiButton>
          )}
          <UiButton
            className="icon-button"
            title="刷新工具"
            aria-label={`${name} 刷新工具`}
            disabled={busy || !desktop}
            onClick={() => void refresh()}
          >
            <RefreshCw size={15} className={busy ? "spin" : undefined} />
          </UiButton>
        </div>
      )}
      {showTools && inventory && (
        <Modal
          title={`${name} · ${inventory.tools} 个工具`}
          onClose={() => setShowTools(false)}
        >
          <div className="mcp-tool-list">
            {inventory.toolList.map((tool, index) => (
              <article key={tool.name + index}>
                <strong>{tool.name}</strong>
                {tool.description && <p>{tool.description}</p>}
              </article>
            ))}
            {!inventory.tools && <p>此服务未提供可调用工具。</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}
