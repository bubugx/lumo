import { lazy, Suspense, type ComponentProps } from "react";
import { Loader2 } from "lucide-react";
const Scene = lazy(() =>
  import("./CompanionScene").then((m) => ({ default: m.Companion })),
);
export function Companion(props: ComponentProps<typeof Scene>) {
  return (
    <Suspense
      fallback={
        <div
          className={`companion-canvas ${props.className || ""}`}
          role="status"
          aria-label="正在加载 Lumo"
        >
          <Loader2 className="spin" size={20} />
        </div>
      }
    >
      <Scene {...props} />
    </Suspense>
  );
}
