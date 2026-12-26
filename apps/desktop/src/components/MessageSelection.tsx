import { t as translate } from "../lib/i18n";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@lumo/ui";
import { useToolDock } from "../lib/tool-dock";
import { restoreToolTab } from "../lib/tool-resources";

import { uid } from "../lib/bridge";
import { useHub } from "../lib/store";
import type { TextReference } from "../lib/text-references";

export function selectedMessageText(host: HTMLElement) {
  const selection = window.getSelection();
  if (
    !selection?.rangeCount ||
    selection.isCollapsed ||
    !host.contains(selection.anchorNode) ||
    !host.contains(selection.focusNode)
  )
    return;
  const text = selection.toString().trim();
  if (!text) return;
  const articleOf = (node: Node | null) =>
    (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("article.message");
  const article = articleOf(selection.anchorNode);
  return {
    text,
    range: selection.getRangeAt(0),
    messageId: article === articleOf(selection.focusNode) ? article?.dataset.messageId : undefined,
  };
}

export function messageTextReference(
  sessionId: string,
  selection: { text: string; messageId?: string },
  source?: string,
): TextReference {
  return {
    id: uid(),
    text: selection.text,
    sessionId,
    messageId: selection.messageId,
    source: source ?? useHub.getState().sessions.find((session) => session.id === sessionId)?.name,
  };
}

export function openMessageSideChat(
  reference: TextReference,
  sessionId = reference.sessionId,
  sideSessionId?: string,
) {
  const dock = useToolDock.getState();
  dock.activateContext(sessionId);
  restoreToolTab(
    dock.open("side-chat", {
      sessionId,
      sideSessionId,
      textReferences: sideSessionId ? undefined : [reference],
    }),
  );
}

export function MessageSelection({
  host,
  sessionId,
  source,
  onReference,
  onSideReference = openMessageSideChat,
  sideDisabled,
}: {
  host: RefObject<HTMLDivElement | null>;
  sessionId: string;
  source?: string;
  onReference: (reference: TextReference) => void;
  onSideReference?: (reference: TextReference) => void;
  sideDisabled?: boolean;
}) {
  const [selection, setSelection] = useState<{
    text: string;
    messageId?: string;
    left: number;
    top: number;
  }>();
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    let pointerSelecting = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (pointerSelecting || actions.current?.contains(document.activeElement)) return;
        const selected = host.current && selectedMessageText(host.current);
        if (!selected) {
          setSelection(undefined);
          return;
        }
        const { left, top, bottom, width, height } = selected.range.getBoundingClientRect();
        const viewport = host.current?.closest(".conversation-scroll")?.getBoundingClientRect();
        if ((!height && !width) || (viewport && (bottom < viewport.top || top > viewport.bottom))) {
          setSelection(undefined);
          return;
        }
        setSelection({
          text: selected.text,
          messageId: selected.messageId,
          left: Math.max(8, Math.min(left, window.innerWidth - 245)),
          top:
            top >= (viewport?.top ?? 0) + 40
              ? top - 39
              : Math.min(bottom + 4, window.innerHeight - 40),
        });
      });
    };
    const start = () => {
      pointerSelecting = true;
    };
    const end = () => {
      pointerSelecting = false;
      update();
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        window.getSelection()?.removeAllRanges();
        setSelection(undefined);
      }
    };
    const node = host.current;
    if (!node) return;
    node.addEventListener("pointerdown", start);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    document.addEventListener("selectionchange", update);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    document.addEventListener("keydown", dismiss);
    return () => {
      cancelAnimationFrame(frame);
      node.removeEventListener("pointerdown", start);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      document.removeEventListener("keydown", dismiss);
    };
  }, [host, sessionId]);

  if (!selection) return null;
  const act = (side: boolean) => {
    const reference = messageTextReference(sessionId, selection, source);
    window.getSelection()?.removeAllRanges();
    setSelection(undefined);
    if (side) onSideReference(reference);
    else onReference(reference);
  };
  return createPortal(
    <div
      ref={actions}
      className="message-selection-actions"
      role="group"
      aria-label={translate("引用所选对话", "Message Selection · Reference Selected Conversation")}
      style={{ left: selection.left, top: selection.top }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <Button onClick={() => act(false)}>{translate("添加到对话", "Add to Dialogue")}</Button>
      <Button disabled={sideDisabled} onClick={() => act(true)}>
        {translate("在侧边聊天中提问", "Message Selection · Ask Questions in the Side Chat")}
      </Button>
    </div>,
    document.body,
  );
}
