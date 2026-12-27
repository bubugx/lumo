import { t as translate } from "../lib/i18n";
import { lazy, Suspense, type ComponentProps } from "react";
import { Loader2 } from "lucide-react";
const Scene = lazy(() => import("./CompanionScene").then((m) => ({ default: m.Companion })));
export function Companion(props: ComponentProps<typeof Scene>) {
  return (
    <Suspense
      fallback={
        <div
          className={`companion-canvas companion-loading ${props.className || ""}`}
          role="status"
          aria-label={translate("正在加载 Lumo", "Loading Lumo")}
        >
          <Loader2 className="spin" size={20} aria-hidden="true" />
        </div>
      }
    >
      <Scene {...props} />
    </Suspense>
  );
}
