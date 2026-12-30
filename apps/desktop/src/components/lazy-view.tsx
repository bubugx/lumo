import { lazy, Suspense, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { PanelLoading } from "./PanelLoading";

/** Define at module scope so lazy views retain their identity and local state. */
export function lazyView<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  fallback?: ReactNode,
) {
  const View = lazy(load);
  return function LazyView(props: ComponentProps<T>) {
    return (
      <Suspense fallback={fallback === undefined ? <PanelLoading /> : fallback}>
        <View {...props} />
      </Suspense>
    );
  };
}
