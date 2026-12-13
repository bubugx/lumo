import { Select } from "@lumo/ui/select";
import { Button as UiButton, Checkbox, MessageFeedback } from "@lumo/ui";
import { queryString } from "./SandboxAdapter";
import { parseAsString, useQueryStates } from "nuqs";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
/** Lumo additions expose the CLI's privacy/export controls inside the plugin. */
export function LumoControls({ base }: { base: string }) {
  const [config, setConfig] = useState<{
      pathMode: string;
      titles: boolean;
      source?: string;
      scanning?: boolean;
      error?: string;
    }>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const [, navigate] = useQueryStates({
    session: parseAsString,
    at: parseAsString,
  });
  const managed = "lumo" in window;
  useEffect(() => {
    if (!managed) return;
    const controller = new AbortController();
    void fetch(`${base}/api/lumo/config`, { signal: controller.signal })
      .then((r) => r.json())
      .then((value) => {
        setConfig(value);
        if (
          (value.source || "lumo") === "lumo" &&
          !new URLSearchParams(managed ? queryString() : window.location.search)
            .get("session")
            ?.startsWith("lumo:")
        )
          void navigate({ session: null, at: null });
        window.parent.postMessage({ lumoRuntime: { ready: true } }, "*");
      })
      .catch((e) => {
        if (e.name !== "AbortError") setError(String(e));
      });
    return () => controller.abort();
  }, [base, managed]);
  if (!managed) return null;
  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch(`${base}/api/lumo/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error("更新扫描设置失败");
      setConfig(await r.json());
      if ("source" in patch) await navigate({ session: null, at: null });
      await client.invalidateQueries();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const download = async (format: string) => {
    const id = new URLSearchParams(managed ? queryString() : window.location.search).get("session");
    if (!id) {
      setError("请先选择要导出的会话");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await fetch(`${base}/api/lumo/export?${new URLSearchParams({ id, format })}`);
      if (!r.ok) throw new Error((await r.json()).error || "导出失败");
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `agentplay-session.json${format === "gzip" ? ".gz" : ""}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="lumo-analysis-controls flex flex-wrap items-center gap-3 border-b border-ds-border-subtlest px-4 py-2 text-xs"
      aria-label="Lumo 执行分析控制"
    >
      <label className="inline-flex items-center gap-2">
        会话来源
        <Select
          label="会话来源"
          disabled={!config || busy}
          value={config?.source || "lumo"}
          onValueChange={(source) => void save({ source })}
          options={[
            { value: "lumo", label: "Lumo 会话" },
            { value: "cli", label: "工具自身历史" },
            { value: "all", label: "全部来源" },
          ]}
        />
      </label>
      <label className="inline-flex items-center gap-2">
        路径隐私
        <Select
          label="路径隐私"
          disabled={!config || busy}
          value={config?.pathMode || "relative"}
          onValueChange={(pathMode) => void save({ pathMode })}
          options={[
            { value: "relative", label: "相对路径" },
            { value: "dirs_only", label: "隐藏文件名" },
            { value: "hashed", label: "哈希路径" },
          ]}
        />
      </label>
      <label className="inline-flex items-center gap-2">
        <Checkbox
          disabled={!config || busy}
          checked={config?.titles ?? true}
          onChange={(e) => void save({ titles: e.target.checked })}
        />
        显示历史会话标题
      </label>
      <UiButton className="secondary" disabled={!config || busy} onClick={() => void save({})}>
        重新扫描
      </UiButton>
      <UiButton
        className="secondary"
        disabled={!config || busy}
        onClick={() => void download("json")}
      >
        导出 JSON
      </UiButton>
      <UiButton
        className="secondary"
        disabled={!config || busy}
        onClick={() => void download("gzip")}
      >
        导出 gzip
      </UiButton>
      <span className="text-ds-text-subtler">未上报的用量保持未知；费用仅显示实际已上报金额。</span>
      {(error || config?.error) && (
        <MessageFeedback>{error || `历史扫描异常：${config?.error}`}</MessageFeedback>
      )}
    </div>
  );
}
