import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { t as translate, useLocale } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { ShieldCheck } from "lucide-react";
import { Modal } from "./Modal";
import type { Plugin } from "../lib/types";
import {
  permissionName,
  pluginCompatibilityIssue,
  skydivePermissionNotice,
  skydiveVoiceSupported,
} from "../lib/plugin-permissions";
import { SkydiveSettings } from "./SkydiveSettings";
import { PluginUpdateButton } from "./PluginUpdateButton";
import { call, desktop } from "../lib/bridge";
import { useEffect, useState } from "react";

export function PluginPermissions({
  plugin,
  onClose,
  onChangeEnabled,
  onChangeBackgroundProcess,
}: {
  plugin: Plugin;
  onClose: () => void;
  onChangeEnabled: (enabled: boolean) => void;
  onChangeBackgroundProcess: (enabled: boolean) => Promise<void>;
}) {
  const [savingProcessPermission, setSavingProcessPermission] = useState(false);
  const { name } = officialPluginMetadata(useLocale(), plugin.id, plugin.manifest);
  const compatibilityIssue = pluginCompatibilityIssue(plugin.manifest);
  const skydive = plugin.id === "lumo.skydive";
  const hasBackgroundProcess = plugin.manifest.permissions.includes("process.background");
  const [processTarget, setProcessTarget] = useState<string | null | undefined>(
    desktop ? undefined : null,
  );
  useEffect(() => {
    if (!desktop || !hasBackgroundProcess) return;
    let active = true;
    void call<string | null>("plugin_background_target")
      .catch(() => null)
      .then((target) => {
        if (active) setProcessTarget(target);
      });
    return () => {
      active = false;
    };
  }, [hasBackgroundProcess]);
  const supportsBackgroundProcess =
    !!processTarget && !!plugin.manifest.backgroundProcess?.[processTarget];
  const processAllowed = plugin.settings?.allowBackgroundProcess === true;
  return (
    <Modal
      title={
        skydive
          ? translate("插件权限与设置", "And settings")
          : translate("插件权限", "Plugin Permissions")
      }
      className={skydive ? "skydive-panel-modal" : undefined}
      onClose={onClose}
    >
      <p>
        <strong>{name}</strong> · {plugin.manifest.version}
      </p>
      <p>
        {plugin.enabled
          ? translate(
              "停用插件会停止运行并撤销访问。",
              "Stopping a plugin will halt its execution and revoke access.",
            )
          : translate("启用前请确认以下权限。", "Review these permissions before enabling.")}
      </p>
      {skydiveVoiceSupported(plugin.manifest) && <p>{skydivePermissionNotice()}</p>}
      {plugin.manifest.permissions.length ? (
        <ul className="plugin-install-permissions">
          {plugin.manifest.permissions.map((permission) => (
            <li key={permission}>
              <ShieldCheck size={15} />
              <span>{permissionName(permission)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {translate(
            "此插件不申请额外权限。",
            "This plugin does not require additional privileges.",
          )}
        </p>
      )}
      {compatibilityIssue && <p>{compatibilityIssue}</p>}
      {hasBackgroundProcess &&
        (supportsBackgroundProcess || processAllowed ? (
          <label>
            <input
              type="checkbox"
              checked={processAllowed}
              disabled={savingProcessPermission || (!processAllowed && !!compatibilityIssue)}
              onChange={(event) => {
                setSavingProcessPermission(true);
                void onChangeBackgroundProcess(event.target.checked).finally(() =>
                  setSavingProcessPermission(false),
                );
              }}
            />
            {translate("允许后台进程", "Allow background process")}
          </label>
        ) : processTarget !== undefined ? (
          <p>
            {translate(
              "此插件的后台进程不适用于当前客户端。",
              "This plugin’s background process is unavailable on this client.",
            )}
          </p>
        ) : null)}
      {skydive && <SkydiveSettings pluginId={plugin.id} />}
      <div className="modal-actions">
        {plugin.manifest.contributes?.agentTools && (
          <PluginUpdateButton pluginId={plugin.id} onNavigate={onClose} />
        )}
        <Button className="secondary" onClick={onClose}>
          {translate("关闭", "Close")}
        </Button>
        <Button
          className="primary"
          disabled={!plugin.enabled && !!compatibilityIssue}
          onClick={() => {
            onChangeEnabled(!plugin.enabled);
            onClose();
          }}
        >
          {plugin.enabled
            ? translate("停用插件", "Disable plugins")
            : translate("确认权限并启用", "Confirm permissions and enable")}
        </Button>
      </div>
    </Modal>
  );
}
