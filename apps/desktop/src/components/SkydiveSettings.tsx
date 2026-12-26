import { Button } from "@lumo/ui";
import { useState } from "react";
import { desktop, errorText, uid } from "../lib/bridge";
import { openSearchTarget } from "../lib/search-navigation";
import { useHub } from "../lib/store";
import { Select } from "./Select";
import { ModelPicker } from "./ModelPicker";
import { SkydiveHistory } from "./SkydiveHistory";
import {
  setSkydiveSelection,
  skydiveAgents,
  skydiveCustomModels,
  skydiveDirectId,
  skydiveDirectProfiles,
  skydiveSelection,
  useSkydiveSelection,
  type SkydiveSelection,
} from "../lib/skydive-settings";

export function SkydiveExecutionSettings() {
  const agents = useHub((s) => s.agents);
  const profiles = useHub((s) => s.profiles);
  const detections = useHub((s) => s.detections);
  const saved = useSkydiveSelection((s) => s.selection);
  const detecting = useHub((s) => s.detecting);
  const [error, setError] = useState("");
  const available = skydiveAgents({ agents, detections });
  const directProfiles = skydiveDirectProfiles(profiles);
  const { agent, selection } = skydiveSelection(available, saved);
  const save = (value: SkydiveSelection) => {
    try {
      setSkydiveSelection(value);
      setError("");
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <section className="skydive-execution-settings" aria-label="Skydive 执行方式与模型">
      <strong>执行方式与模型</strong>
      <div className="skydive-execution-fields">
        <div className="model-control">
          <span className="model-control-label">执行方式</span>
          <Select
            label="Skydive 执行方式"
            placeholder={detecting ? "正在检测 Agent…" : "选择执行方式"}
            value={saved.direct ? skydiveDirectId : selection.agentId}
            options={[
              ...available.map((entry) => ({ value: entry.id, label: entry.name })),
              { value: skydiveDirectId, label: "直接使用模型（更快）" },
            ]}
            onValueChange={(agentId) => {
              if (agentId === skydiveDirectId) {
                save({
                  ...saved,
                  direct: true,
                  directProfileId: saved.directProfileId || selection.profileId,
                });
              } else {
                const next =
                  agentId === selection.agentId
                    ? selection
                    : { agentId, profileId: "", nativeModel: undefined };
                save({ ...saved, ...next, direct: false });
              }
            }}
          />
        </div>
        {saved.direct ? (
          <div className="model-control">
            <span className="model-control-label">模型</span>
            {directProfiles.length ? (
              <Select
                label="Skydive 直连模型"
                placeholder="选择已配置的模型"
                value={
                  directProfiles.find((profile) => profile.id === saved.directProfileId)?.id || ""
                }
                options={directProfiles.map((profile) => ({
                  value: profile.id,
                  label: profile.name,
                }))}
                onValueChange={(directProfileId) => save({ ...saved, directProfileId })}
              />
            ) : (
              <Button
                type="button"
                className="secondary"
                onClick={() => openSearchTarget({ kind: "settings", target: { tab: "models" } })}
              >
                前往配置模型
              </Button>
            )}
          </div>
        ) : (
          <ModelPicker
            key={selection.agentId}
            variant="form"
            agent={agent}
            session={selection}
            disabled={!agent}
            showReasoning={false}
            showCustomProfiles={skydiveCustomModels(agent)}
            patch={({ profileId, nativeModel }) =>
              save({
                ...saved,
                agentId: selection.agentId,
                profileId: profileId || "",
                nativeModel,
              })
            }
          />
        )}
      </div>
      {saved.direct && (
        <p className="form-hint">
          {directProfiles.length
            ? "跳过 Agent 启动，简单桌面指令通常响应更快。桌面操作需要模型支持工具调用。下次打开 Skydive 时生效。"
            : "添加支持工具调用的 API 模型后，即可在这里选择。"}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function SkydiveSettings({ pluginId }: { pluginId: string }) {
  const plugin = useHub((s) => s.plugins.find((p) => p.id === pluginId));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [history, setHistory] = useState(false);
  if (!plugin) return null;
  const enabled = plugin.settings?.backgroundOnly === true;
  const change = async () => {
    if (busy) return;
    const previous = useHub.getState().plugins.find((p) => p.id === pluginId)?.settings;
    const revision = uid();
    setBusy(true);
    setFeedback("");
    const update = (settings: typeof previous) => {
      const s = useHub.getState();
      s.update({ plugins: s.plugins.map((p) => (p.id === pluginId ? { ...p, settings } : p)) });
    };
    update({ ...previous, backgroundOnly: !enabled, backgroundOnlyRevision: revision });
    try {
      await useHub.getState().save();
      setFeedback(!enabled ? "已开启仅后台执行" : "已关闭仅后台执行");
    } catch (error) {
      if (
        useHub.getState().plugins.find((p) => p.id === pluginId)?.settings
          ?.backgroundOnlyRevision === revision
      )
        update(previous);
      setFeedback("设置保存失败：" + errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Skydive 执行设置" className="skydive-settings">
      {desktop && /Mac/.test(navigator.platform) && <SkydiveExecutionSettings />}
      <div className="setting-row">
        <div>
          <strong id="skydive-background-title">仅后台执行</strong>
          <p id="skydive-background-description">只操作后台应用，不支持时停止。</p>
        </div>
        <Button
          role="switch"
          aria-labelledby="skydive-background-title"
          aria-describedby="skydive-background-description"
          aria-checked={enabled}
          disabled={busy}
          className={`toggle ${enabled ? "on" : ""}`}
          onClick={() => void change()}
        >
          <span />
        </Button>
      </div>
      <details className="settings-help">
        <summary>后台执行限制</summary>
        <p>禁止前台激活、前台操作兜底、带修饰键的快捷键和主屏幕截图，仍可读取应用界面。</p>
        <p>目标应用自行切到前台时，停止后续步骤；已发出的操作不会重试。</p>
      </details>
      {enabled && !plugin.enabled && <p>启用 Skydive 后生效；当前设置仍禁止前台兜底。</p>}
      {feedback && <p role="status">{feedback}</p>}
      <Button className="secondary" onClick={() => setHistory(true)}>
        查看执行历史
      </Button>
      {history && <SkydiveHistory onClose={() => setHistory(false)} />}
    </section>
  );
}
