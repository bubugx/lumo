import { Button } from "@lumo/ui";
import { useState } from "react";
import { errorText, uid } from "../lib/bridge";
import { useHub } from "../lib/store";

export function SkydiveSettings({ pluginId }: { pluginId: string }) {
  const plugin = useHub((s) => s.plugins.find((p) => p.id === pluginId));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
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
      setFeedback(!enabled ? "已开启仅后台执行" : "已关闭仅后台执行，恢复原有执行方式");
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
      <div className="setting-row">
        <div>
          <strong id="skydive-background-title">仅后台执行</strong>
          <p id="skydive-background-description">
            默认关闭。开启后只操作后台应用，不主动切换前台；不支持后台操作时停止并反馈。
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
      <p>
        开启时会拒绝前台激活、Computer Use
        前台路径、带修饰键的快捷键及主屏幕截图，仍可读取应用界面。
        请让目标应用留在后台。目标应用仍可能自行切到前台；检测到变化后会停止后续步骤，已发出的操作不会重试。
      </p>
      {enabled && !plugin.enabled && (
        <p>启用 Skydive 后才能执行后台输入；当前设置仍会阻止前台兜底。</p>
      )}
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}
