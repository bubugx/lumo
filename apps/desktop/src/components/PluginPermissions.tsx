import { Button } from "@lumo/ui";
import { ShieldCheck } from "lucide-react";
import { Modal } from "./Modal";
import type { Plugin } from "../lib/types";
import {
  permissionNames,
  pluginCompatibilityIssue,
  skydivePermissionNotice,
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
  const compatibilityIssue = pluginCompatibilityIssue(plugin.manifest);
  return (
    <Modal title={plugin.id === "lumo.skydive" ? "插件权限与设置" : "插件权限"} onClose={onClose}>
      <p>
        <strong>{plugin.manifest.name}</strong> · {plugin.manifest.version}
      </p>
      <p>{plugin.enabled ? "停用插件会停止运行并撤销访问。" : "启用前请确认以下权限。"}</p>
      {plugin.id === "lumo.skydive" && <p>{skydivePermissionNotice}</p>}
      {plugin.manifest.permissions.length ? (
        <ul className="plugin-install-permissions">
          {plugin.manifest.permissions.map((permission) => (
            <li key={permission}>
              <ShieldCheck size={15} />
              <span>{permissionNames[permission] || permission}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>此插件不申请额外权限。</p>
      )}
      {compatibilityIssue && <p>{compatibilityIssue}</p>}
      {plugin.id === "lumo.skydive" && <SkydiveSettings pluginId={plugin.id} />}
      <div className="modal-actions">
        <Button className="secondary" onClick={onClose}>
          关闭
        </Button>
        <Button
          className="primary"
          disabled={!plugin.enabled && !!compatibilityIssue}
          onClick={() => {
            onChangeEnabled(!plugin.enabled);
            onClose();
          }}
        >
          {plugin.enabled ? "停用插件" : "确认权限并启用"}
        </Button>
      </div>
    </Modal>
  );
}
