import { t as translate } from "../lib/i18n";
import { lazy, Suspense, type ComponentProps } from "react";
import { Loader2 } from "lucide-react";
const Terminal = lazy(() =>
  import("./TerminalPaneImpl").then((m) => ({ default: m.TerminalPane })),
);
export function TerminalPane(props: ComponentProps<typeof Terminal>) {
  return (
    <Suspense
      fallback={
        <div
          className="panel-loading"
          role="status"
          aria-label={translate("正在加载终端", "Loading terminal pane.")}
        >
          <Loader2 className="spin" size={18} />
        </div>
      }
    >
      <Terminal {...props} />
    </Suspense>
  );
}
