import { createContext, useContext } from "react";
import type { ShareDraftTarget, useShareDraft } from "@lumo/ui/conversation-share";

export type ConversationShareTarget = Omit<ShareDraftTarget, "transport"> & { deviceId?: string };

export const ConversationShareMode = createContext<
  | {
      target: ConversationShareTarget;
      draft: ReturnType<typeof useShareDraft>;
      preview: boolean;
      showPreview: (preview: boolean) => void;
      close: () => void;
    }
  | undefined
>(undefined);

export function useConversationShareMode(sessionId?: string, deviceId?: string) {
  const mode = useContext(ConversationShareMode);
  return mode && mode.target.sessionId === sessionId && mode.target.deviceId === deviceId
    ? mode
    : undefined;
}
