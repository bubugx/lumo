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

export function PluginPermissions({
  plugin,
  onClose,
  onChangeEnabled,
}: {
  plugin: Plugin;
  onClose: () => void;
  onChangeEnabled: (enabled: boolean) => void;
}) {
  const { name } = officialPluginMetadata(useLocale(), plugin.id, plugin.manifest);
  const compatibilityIssue = pluginCompatibilityIssue(plugin.manifest);
  const skydive = plugin.id === "lumo.skydive";
  return (
    <Modal
      title={
        skydive
          ? translate("插件权限与设置", "PluginPermissions plugin permissions and settings")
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
          ? translate("停用插件会停止运行并撤销访问。", "PluginPermissions Stopping a plugin will halt its execution and revoke access.")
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
            "Marketplace This plugin does not request additional permissions.",
          )}
        </p>
      )}
      {compatibilityIssue && <p>{compatibilityIssue}</p>}
      {skydive && <SkydiveSettings pluginId={plugin.id} />}
      <div className="modal-actions">
        <Button className="secondary" onClick={onClose}>
          {translate("关闭", "Preview Artifact")}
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
            : translate("确认权限并启用", "PluginPermissions confirm permissions and enable")}
        </Button>
      </div>
    </Modal>
  );
}
