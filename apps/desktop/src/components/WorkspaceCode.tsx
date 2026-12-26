import { getLocale, t as translate, useLocale } from "../lib/i18n";
import { lazy, Suspense, type ComponentProps } from "react";
import { Loader2 } from "lucide-react";
const Editor = lazy(async () => {
  // Monaco initializes built-in labels when its modules first evaluate.
  if (getLocale() === "zh-CN") await import("monaco-editor/esm/nls.messages.zh-cn.js");
  const { WorkspaceCode } = await import("./WorkspaceCodeEditor");
  return { default: WorkspaceCode };
});
export function WorkspaceCode(props: ComponentProps<typeof Editor>) {
  useLocale();
  return (
    <Suspense
      fallback={
        <div
          className="panel-loading"
          role="status"
          aria-label={translate("正在加载代码查看器", "Loading code viewer")}
        >
          <Loader2 className="spin" size={18} />
        </div>
      }
    >
      <Editor {...props} />
    </Suspense>
  );
}
