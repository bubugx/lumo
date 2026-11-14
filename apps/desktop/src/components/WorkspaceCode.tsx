import { lazy, Suspense, type ComponentProps } from "react";
import { Loader2 } from "lucide-react";
const Editor = lazy(() =>
  import("./WorkspaceCodeEditor").then((m) => ({ default: m.WorkspaceCode })),
);
export function WorkspaceCode(props: ComponentProps<typeof Editor>) {
  return (
    <Suspense
      fallback={
        <div
          className="panel-loading"
          role="status"
          aria-label="正在加载代码查看器"
        >
          <Loader2 className="spin" size={18} />
        </div>
      }
    >
      <Editor {...props} />
    </Suspense>
  );
}
