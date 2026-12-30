import { Loader2 } from "lucide-react";
import { t } from "../lib/i18n";

export function PanelLoading({ label = t("正在加载", "Loading") }: { label?: string }) {
  return (
    <div className="panel-loading" role="status" aria-label={label}>
      <Loader2 className="spin" size={18} aria-hidden="true" />
    </div>
  );
}
