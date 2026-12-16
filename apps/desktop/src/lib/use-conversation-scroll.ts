import { useLayoutEffect, useRef, useState } from "react";
import { createConversationScroll } from "@lumo/ui/conversation-scroll";
import { useMessageFocus } from "./message-focus";

export function useConversationScroll(sessionId: string | undefined) {
  const focus = useMessageFocus();
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const controller = useRef<ReturnType<typeof createConversationScroll>>(undefined);
  const [atBottom, setAtBottom] = useState(true);
  useLayoutEffect(() => {
    if (!scroll.current || !content.current) return;
    const current = createConversationScroll(scroll.current, content.current, {
      rowSelector: ".messages > .message",
      onChange: (position) => setAtBottom(position.follow),
    });
    controller.current = current;
    return () => {
      current.destroy();
      controller.current = undefined;
    };
  }, [sessionId]);
  useLayoutEffect(() => {
    controller.current?.reconcile();
  });
  useLayoutEffect(() => {
    if (focus.sessionId !== sessionId || !focus.messageId) return;
    const element = document.getElementById(`message-${focus.messageId}`);
    if (!element || !scroll.current?.contains(element)) return;
    controller.current?.focus(element);
    useMessageFocus.setState({ sessionId: "", messageId: "" });
  }, [sessionId, focus.revision]);
  return { scroll, content, atBottom, bottom: () => controller.current?.bottom() };
}
