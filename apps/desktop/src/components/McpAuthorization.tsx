import { Button as UiButton } from "@lumo/ui";
import { useEffect, useState } from "react";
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
  const key = JSON.stringify(config);
  useEffect(() => {
    let alive = true;
    setInventory(undefined);
    setBusy(false);
    setError("");
    if (!desktop || !enabled) return;
    setBusy(true);
    void inspect(name, config)
      .then((value) => {
        if (alive) setInventory(value);
      })
      .catch((e) => {
        if (alive) setError(errorText(e));
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [name, key, enabled]);
  const refresh = async (authorize = false) => {
    setBusy(true);
    setError("");
    try {
      const value = authorize
        ? await call<Inventory>("mcp_connect", { server: { ...config, name } })
        : await inspect(name, config, true);
      setInventory(value);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mcp-inventory">
      <div className="mcp-inventory-heading">
        <span role="status">
          {busy
            ? "正在读取工具…"
            : inventory
              ? `${inventory.tools} 个可用工具`
              : enabled
                ? "工具暂不可用"
                : "已停用，尚未读取工具"}
        </span>
        <div className="mcp-inventory-actions">
        {inventory && <UiButton className="icon-button" title="查看工具列表" aria-label={`${name} 查看工具列表`} disabled={!inventory} onClick={() => setShowTools(true)}><List size={16} /></UiButton>}
        <UiButton
          className="icon-button"
          title="刷新工具"
          aria-label={`${name} 刷新工具`}
          disabled={busy || !desktop}
          onClick={() => void refresh()}
        >
          <RefreshCw size={16} className={busy ? "spin" : undefined} />
        </UiButton>
        </div>
      </div>
      {showTools && inventory && (
        <Modal title={`${name} · ${inventory.tools} 个工具`} onClose={() => setShowTools(false)}>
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
      {!!error && (
        <>
          <p className="mcp-inventory-error" role="status">{error}</p>
          {!config.command && config.type !== "sse" && (
            <UiButton
              className="secondary"
              disabled={busy}
              onClick={() => void refresh(true)}
            >
              连接 / 授权
            </UiButton>
          )}
        </>
      )}
    </div>
  );
}
