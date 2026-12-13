import { useEffect, useRef } from "react";
import { useHub } from "./store";

// Portals live outside hidden page containers. Their transient state must follow
// the page and conversation that opened them, while the page itself stays mounted.
export function useOverlayScope() {
  return useHub((s) => `${s.page}/${s.activeSession}`);
}

export function useScopeDismiss(dismiss: () => void) {
  const scope = useOverlayScope();
  const previous = useRef(scope);
  useEffect(() => {
    if (previous.current !== scope) {
      previous.current = scope;
      dismiss();
    }
  }, [scope, dismiss]);
  return scope;
}
