import { useComputerWorkspace } from "./computer-workspace";
import { computerObjectId } from "./computer-identity";
import { useContext, useEffect, useRef } from "react";
import { useHub } from "./store";
import { ConversationSessionScope } from "./conversation-scope";

// Portals live outside hidden page containers. Their transient state must follow
// the page and conversation that opened them, while the page itself stays mounted.
export function useOverlayScope() {
  const sessionId = useContext(ConversationSessionScope);
  const remote = useComputerWorkspace((state) => state.active);
  return useHub(
    (s) =>
      `${s.page}/${remote ? computerObjectId(remote.deviceId, remote.sessionId) : s.activeSession}/${sessionId ?? s.activeSession}`,
  );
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
