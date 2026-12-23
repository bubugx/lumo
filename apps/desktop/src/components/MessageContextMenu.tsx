import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import * as Context from "@radix-ui/react-context-menu";
import {
  Copy,
  FileText,
  FolderOpen,
  Globe,
  Link2,
  MessagesSquare,
  Quote,
  Terminal,
} from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { openWorkspaceBrowser } from "../lib/browser-navigation";
import { useConversationSource } from "../lib/conversation-source";
import { ConversationSessionScope } from "../lib/conversation-scope";
import { openArtifact } from "../lib/file-preview";
import { useScopeDismiss } from "../lib/overlay-scope";
import { useHub } from "../lib/store";
import { useToolDock } from "../lib/tool-dock";
import { openSources, restoreToolTab } from "../lib/tool-resources";
import type { TextReference } from "../lib/text-references";
import { copyReferenceFile } from "./FileReferenceMenu";
import { messageTextReference, openMessageSideChat, selectedMessageText } from "./MessageSelection";
import "./MessageContextMenu.less";

const editable = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
const selectionHighlight = "lumo-message-selection";

type MenuTarget = {
  messageId?: string;
  text?: string;
  selectionRange?: Range;
  code?: boolean;
  url?: string;
  file?: { path: string; attachmentId?: string };
};

function selectionAt(host: HTMLElement, x: number, y: number) {
  const selection = selectedMessageText(host);
  if (
    selection &&
    Array.from(selection.range.getClientRects()).some(
      (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
    )
  )
    return { ...selection, range: selection.range.cloneRange() };
}

function messageBodyText(article: Element) {
  return Array.from(article.querySelectorAll<HTMLElement>("[data-message-body]"))
    .map((body) => {
      const content = body.innerText.trim();
      const controls = body.querySelector<HTMLElement>(".message-load-controls")?.innerText.trim();
      return controls && content.endsWith(controls)
        ? content.slice(0, -controls.length).trimEnd()
        : content;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function MessageContextMenu({
  children,
  sessionId,
  onReference,
  onSideReference = openMessageSideChat,
  sideDisabled,
}: {
  children: ReactElement;
  sessionId: string;
  onReference?: (reference: TextReference) => void;
  onSideReference?: (reference: TextReference) => void;
  sideDisabled?: boolean;
}) {
  const source = useConversationSource();
  const [target, setTarget] = useState<MenuTarget>();
  const [open, setOpen] = useState(false);
  const pointer = useRef<{
    at: number;
    element: EventTarget;
    selection: ReturnType<typeof selectionAt>;
  }>(undefined);
  const movingFocus = useRef(false);
  useScopeDismiss(() => setOpen(false));
  useLayoutEffect(() => {
    const range = target?.selectionRange;
    if (!open || !range || !range.commonAncestorContainer.isConnected) return;
    // The menu takes focus for keyboard navigation, which can hide the native selection.
    if (CSS.highlights && typeof Highlight !== "undefined") {
      const highlight = new Highlight(range);
      CSS.highlights.set(selectionHighlight, highlight);
      return () => {
        if (CSS.highlights.get(selectionHighlight) === highlight)
          CSS.highlights.delete(selectionHighlight);
      };
    }
    const frame = requestAnimationFrame(() => {
      const selection = window.getSelection();
      if (selection?.isCollapsed && range.commonAncestorContainer.isConnected)
        selection.addRange(range);
    });
    return () => cancelAnimationFrame(frame);
  }, [open, target, sessionId]);
  useEffect(() => {
    if (!open) return;
    const dismiss = () => setOpen(false);
    const scroll = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".message-context-menu"))
        dismiss();
    };
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [open]);

  const perform = (action: () => unknown, focus = false) => {
    movingFocus.current = focus;
    void Promise.resolve()
      .then(action)
      .catch((error) => useHub.getState().notify(errorText(error)));
  };
  const quote = (action: (reference: TextReference) => void) => {
    if (!target?.text) return;
    const reference = messageTextReference(
      sessionId,
      { text: target.text, messageId: target.messageId },
      source?.session.name,
    );
    if (target.selectionRange) window.getSelection()?.removeAllRanges();
    perform(() => action(reference), true);
  };
  const copy = (text: string) => perform(() => navigator.clipboard.writeText(text));
  const file = target?.file;
  const localFile = desktop && !source;
  const canOpenFile = !source || source.online;
  const cwdFor = async () => {
    const { sessions, workspaces } = useHub.getState();
    const session = sessions.find((entry) => entry.id === sessionId);
    return (
      session?.directory ||
      workspaces.find((entry) => entry.id === session?.workspaceId)?.path ||
      (await call<string>("session_directory", { id: sessionId }))
    );
  };

  return (
    <ConversationSessionScope.Provider value={sessionId}>
      <Context.Root modal={false} open={open} onOpenChange={setOpen}>
        <Context.Trigger
          asChild
          onPointerDownCapture={(event) => {
            pointer.current =
              event.button === 2 || (event.button === 0 && event.ctrlKey)
                ? {
                    at: event.timeStamp,
                    element: event.target,
                    selection: selectionAt(event.currentTarget, event.clientX, event.clientY),
                  }
                : undefined;
          }}
          onMouseDownCapture={(event) => {
            if (pointer.current?.selection && (event.button === 2 || event.ctrlKey))
              event.preventDefault();
          }}
          onContextMenu={(event) => {
            const element = event.target;
            if (!(element instanceof Element) || !event.currentTarget.contains(element)) {
              event.preventDefault();
              return;
            }
            const article = element.closest<HTMLElement>("article.message");
            if (!article || element.closest(editable)) {
              event.preventDefault();
              return;
            }
            const before = pointer.current;
            pointer.current = undefined;
            const selected =
              before?.element === element && event.timeStamp - before.at < 1000
                ? before.selection
                : selectionAt(event.currentTarget, event.clientX, event.clientY);
            const link = element.closest<HTMLAnchorElement>("a[href]");
            const href = link?.getAttribute("href");
            const fileElement = element.closest<HTMLElement>("[data-message-file]");
            const path = fileElement?.dataset.messageFile;
            const url = !path && href && /^(https?:\/\/|\/\/)/i.test(href) ? link?.href : undefined;
            const code = element.closest("pre")?.textContent?.trimEnd();
            const text =
              selected?.text || (!path && !url ? code || messageBodyText(article) : undefined);
            if (!text && !path && !url) {
              event.preventDefault();
              return;
            }
            movingFocus.current = false;
            setTarget({
              messageId: selected ? selected.messageId : article.dataset.messageId,
              text,
              selectionRange: selected?.range,
              code: !!code,
              url,
              file: path
                ? { path, attachmentId: fileElement?.dataset.messageAttachment }
                : undefined,
            });
            event.stopPropagation();
          }}
          onKeyDown={(event) => {
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
            const element = event.target;
            if (!(element instanceof HTMLElement) || element.closest(editable)) return;
            if (!element.closest("article.message")) return;
            event.preventDefault();
            event.stopPropagation();
            pointer.current = undefined;
            const bounds = element.getBoundingClientRect();
            element.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                button: 2,
                clientX: bounds.left + Math.min(24, bounds.width / 2),
                clientY: bounds.top + Math.min(24, bounds.height / 2),
              }),
            );
          }}
        >
          {children}
        </Context.Trigger>
        <Context.Portal>
          <Context.Content
            className="menu-content message-context-menu"
            aria-label="消息右键菜单"
            collisionPadding={10}
            onCloseAutoFocus={(event) => {
              if (movingFocus.current) event.preventDefault();
            }}
            onContextMenu={(event) => event.preventDefault()}
          >
            {target?.text && (
              <Context.Group aria-label="消息操作">
                <Context.Item className="menu-item" onSelect={() => copy(target.text!)}>
                  <Copy size={15} />{" "}
                  {target.selectionRange ? "复制所选文字" : target.code ? "复制代码" : "复制消息"}
                </Context.Item>
                {onReference && (
                  <Context.Item className="menu-item" onSelect={() => quote(onReference)}>
                    <Quote size={15} /> 添加到对话
                  </Context.Item>
                )}
                {onReference && !sideDisabled && (
                  <Context.Item className="menu-item" onSelect={() => quote(onSideReference)}>
                    <MessagesSquare size={15} /> 在侧边聊天中提问
                  </Context.Item>
                )}
              </Context.Group>
            )}
            {target?.text && (file || target.url) && (
              <Context.Separator className="menu-separator" />
            )}
            {target?.url && (
              <Context.Group aria-label="链接操作">
                <Context.Item
                  className="menu-item"
                  onSelect={() =>
                    perform(() => openWorkspaceBrowser(target.url!, undefined, sessionId))
                  }
                >
                  <Globe size={15} /> 在浏览器中预览
                </Context.Item>
                <Context.Item className="menu-item" onSelect={() => copy(target.url!)}>
                  <Link2 size={15} /> 复制链接
                </Context.Item>
              </Context.Group>
            )}
            {file && (
              <Context.Group aria-label="文件操作">
                {canOpenFile && (
                  <Context.Item
                    className="menu-item"
                    onSelect={() =>
                      perform(() =>
                        file.attachmentId
                          ? openSources(sessionId, file.attachmentId)
                          : openArtifact(
                              file.path,
                              false,
                              sessionId,
                              "user",
                              undefined,
                              target?.messageId,
                            ),
                      )
                    }
                  >
                    <FileText size={15} /> 在文件查看器中预览
                  </Context.Item>
                )}
                {localFile && (
                  <>
                    <Context.Item
                      className="menu-item"
                      onSelect={() =>
                        perform(async () => {
                          if (file.attachmentId) {
                            await useHub.getState().save();
                            return call("reveal_chat_attachment", {
                              sessionId,
                              attachmentId: file.attachmentId,
                            });
                          }
                          return call("reveal_workspace_file", {
                            cwd: await cwdFor(),
                            path: file.path,
                          });
                        })
                      }
                    >
                      <FolderOpen size={15} /> 在文件夹中显示
                    </Context.Item>
                    <Context.Item
                      className="menu-item"
                      onSelect={() =>
                        perform(async () => {
                          if (file.attachmentId) await useHub.getState().save();
                          const cwd = await call<string>("message_file_directory", {
                            target: file.attachmentId
                              ? { kind: "attachment", sessionId, attachmentId: file.attachmentId }
                              : { kind: "workspace", cwd: await cwdFor(), path: file.path },
                          });
                          const dock = useToolDock.getState();
                          restoreToolTab(dock.open("terminal", { cwd, sessionId, shell: true }));
                        }, true)
                      }
                    >
                      <Terminal size={15} /> 在终端中打开
                    </Context.Item>
                  </>
                )}
                {desktop && canOpenFile && (
                  <Context.Item
                    className="menu-item"
                    onSelect={() =>
                      perform(async () => {
                        await copyReferenceFile({
                          ...file,
                          sessionId,
                          cwd: localFile && !file.attachmentId ? await cwdFor() : "",
                          readAsset:
                            source && file.attachmentId
                              ? () =>
                                  source.call("read_chat_attachment", {
                                    attachmentId: file.attachmentId,
                                  })
                              : undefined,
                        });
                      })
                    }
                  >
                    <Copy size={15} /> 复制文件
                  </Context.Item>
                )}
                <Context.Item className="menu-item" onSelect={() => copy(file.path)}>
                  <Link2 size={15} /> {file.attachmentId ? "复制文件名" : "复制文件路径"}
                </Context.Item>
              </Context.Group>
            )}
          </Context.Content>
        </Context.Portal>
      </Context.Root>
    </ConversationSessionScope.Provider>
  );
}
