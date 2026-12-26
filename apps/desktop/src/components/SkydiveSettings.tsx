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
        "Skydive Implementation Modalities and Models",
      )}
    >
      <strong>{translate("执行方式与模型", "Modalities and models for implementation")}</strong>
      <div className="skydive-execution-fields">
        <div className="model-control">
          <span className="model-control-label">
            {translate("执行方式", "Means of implementation")}
          </span>
          <Select
            label={translate("Skydive 执行方式", "Skydive execution mode")}
            placeholder={
              detecting
                ? translate("正在检测 Agent…", "Testing Agent...")
                : translate("选择执行方式", "Select execution method")
            }
            value={saved.direct ? skydiveDirectId : selection.agentId}
            options={[
              ...available.map((entry) => ({ value: entry.id, label: entry.name })),
              {
                value: skydiveDirectId,
                label: translate("直接使用模型（更快）", "Direct use model (more rapid)"),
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
            <span className="model-control-label">{translate("模型", "Model")}</span>
            {directProfiles.length ? (
              <Select
                label={translate("Skydive 直连模型", "SkyDive straight-on model")}
                placeholder={translate("选择已配置的模型", "Select a configured model")}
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
                {translate("前往配置模型", "Go to Configure Model")}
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
          ? translate("已开启仅后台执行", "Start only backstage execution")
          : translate("已关闭仅后台执行", "Closed only backstage execution"),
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
      aria-label={translate("Skydive 执行设置", "SkyDive Implementation Settings")}
      className="skydive-settings"
    >
      {voiceAvailable && desktop && /Mac/.test(navigator.platform) && <SkydiveExecutionSettings />}
      <div className="setting-row">
        <div>
          <strong id="skydive-background-title">{translate("仅后台执行", "Backstage only")}</strong>
          <p id="skydive-background-description">
            {translate(
              "只操作后台应用，不支持时停止。",
              "Only back-office applications are operated and stop when not supported.",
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
        <summary>{translate("后台执行限制", "Backstage execution restrictions")}</summary>
        <p>
          {translate(
            "禁止前台激活、前台操作兜底、带修饰键的快捷键和主屏幕截图，仍可读取应用界面。",
            "Disables front-office activation, front-office operation of the back pocket, modifier keys and main screenshots. The application interface is still readable.",
          )}
        </p>
        <p>
          {translate(
            "目标应用自行切到前台时，停止后续步骤；已发出的操作不会重试。",
            "Targets should be cut to the front desk and follow-up steps should be stopped; no retesting will take place for any given operation.",
          )}
        </p>
      </details>
      {enabled && !plugin.enabled && (
        <p>
          {translate(
            "启用 Skydive 后生效；当前设置仍禁止前台兜底。",
            "Enable Skydive to enter into force; the current settings still prohibit front-office spins.",
          )}
        </p>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {voiceAvailable && (
        <Button className="secondary" onClick={() => setHistory(true)}>
          {translate("查看执行历史", "View Implementation History")}
        </Button>
      )}
      {voiceAvailable && history && <SkydiveHistory onClose={() => setHistory(false)} />}
    </section>
  );
}
