import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { useState } from "react";
import { desktop, errorText, uid } from "../lib/bridge";
import { openSearchTarget } from "../lib/search-navigation";
import { skydiveVoiceSupported } from "../lib/plugin-permissions";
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
    <section
      className="skydive-execution-settings"
      aria-label={translate(
        "Skydive 执行方式与模型",
        "Skydive execution method and model.",
      )}
    >
      <strong>{translate("执行方式与模型", "Skydive Settings choose execution method and model")}</strong>
      <div className="skydive-execution-fields">
        <div className="model-control">
          <span className="model-control-label">
            {translate("执行方式", "Means of implementation")}
          </span>
          <Select
            label={translate("Skydive 执行方式", "Skydive execution method.")}
            placeholder={
              detecting
                ? translate("正在检测 Agent…", "Skydive Settings are detecting the agent…")
                : translate("选择执行方式", "Skydive Settings choose execution method")
            }
            value={saved.direct ? skydiveDirectId : selection.agentId}
            options={[
              ...available.map((entry) => ({ value: entry.id, label: entry.name })),
              {
                value: skydiveDirectId,
                label: translate("直接使用模型（更快）", "Skydive Settings use models directly (faster)"),
              },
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
            <span className="model-control-label">{translate("模型", "Model Information")}</span>
            {directProfiles.length ? (
              <Select
                label={translate("Skydive 直连模型", "Skydive direct connection model.")}
                placeholder={translate("选择已配置的模型", "Skydive Settings select configured models")}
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
                {translate("前往配置模型", "Skydive Settings go to model configuration")}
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
  const voiceAvailable = skydiveVoiceSupported(plugin.manifest);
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
      setFeedback(
        !enabled
          ? translate("已开启仅后台执行", "Skydive Settings are enabled for background execution only")
          : translate("已关闭仅后台执行", "Skydive Settings are disabled for background execution only"),
      );
    } catch (error) {
      if (
        useHub.getState().plugins.find((p) => p.id === pluginId)?.settings
          ?.backgroundOnlyRevision === revision
      )
        update(previous);
      setFeedback(translate("设置保存失败：", "Could not save settings: ") + errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label={translate("Skydive 执行设置", "Skydive execution settings.")}
      className="skydive-settings"
    >
      {voiceAvailable && desktop && /Mac/.test(navigator.platform) && <SkydiveExecutionSettings />}
      <div className="setting-row">
        <div>
          <strong id="skydive-background-title">{translate("仅后台执行", "Backstage only")}</strong>
          <p id="skydive-background-description">
            {translate(
              "只操作后台应用，不支持时停止。",
              "Only operate on background applications, stop if not supported.",
            )}
          </p>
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
        <summary>{translate("后台执行限制", "Skydive Settings set background execution limits")}</summary>
        <p>
          {translate(
            "禁止前台激活、前台操作兜底、带修饰键的快捷键和主屏幕截图，仍可读取应用界面。",
            "Prevents foreground activation, foreground operations, modifier-key shortcuts, and main screen captures. Still allows reading the application interface.",
          )}
        </p>
        <p>
          {translate(
            "目标应用自行切到前台时，停止后续步骤；已发出的操作不会重试。",
            "Stop subsequent steps if the target application switches to the foreground; operations already sent will not be retried.",
          )}
        </p>
      </details>
      {enabled && !plugin.enabled && (
        <p>
          {translate(
            "启用 Skydive 后生效；当前设置仍禁止前台兜底。",
            "After enabling Skydive, it will take effect; current settings still prohibit front-end fallback.",
          )}
        </p>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {voiceAvailable && (
        <Button className="secondary" onClick={() => setHistory(true)}>
          {translate("查看执行历史", "Skydive Settings show execution history")}
        </Button>
      )}
      {voiceAvailable && history && <SkydiveHistory onClose={() => setHistory(false)} />}
    </section>
  );
}
