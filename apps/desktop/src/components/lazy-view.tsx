import { lazy, Suspense, type ComponentProps, type ComponentType } from "react";
import { Loader2 } from "lucide-react";

const loading = (
  <div className="panel-loading" role="status" aria-label="正在加载">
    <Loader2 className="spin" size={18} />
  </div>
);

/** Define at module scope so lazy views retain their identity and local state. */
export function lazyView<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
) {
  const View = lazy(load);
  return function LazyView(props: ComponentProps<T>) {
    return (
      <Suspense fallback={loading}>
        <View {...props} />
      </Suspense>
    );
  };
}
