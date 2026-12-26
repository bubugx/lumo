import { Button } from "@lumo/ui";
import { ArrowRight } from "lucide-react";
import { t } from "../lib/i18n";
import { useHub } from "../lib/store";

export function PluginUpdateButton({
  pluginId,
  onNavigate,
}: {
  pluginId: string;
  onNavigate?: () => void;
}) {
  return (
    <Button
      className="secondary"
      onClick={() => {
        onNavigate?.();
        useHub.getState().update({
          page: "settings",
          archiveWorkspaceId: undefined,
          pluginId: "",
          pluginSurface: "",
          settingsTarget: { tab: "plugins", view: "market", itemId: pluginId },
        });
      }}
    >
      {t("前往插件市场更新", "Open Plugin Market to Update")}
      <ArrowRight size={14} aria-hidden="true" />
    </Button>
  );
}
