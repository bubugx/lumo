import { t as translate } from "../lib/i18n";
import { computerReference } from "../lib/computer-identity";
import { appendComputerDraft } from "../lib/computer-conversation";
import { readComputerFile } from "../lib/computer-session-source";
import { ToolIconButton } from "./Tooltip";
import * as Context from "@radix-ui/react-context-menu";
import { Copy, FilePlus2, Quote } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { copyRemoteFileToClipboard } from "../lib/remote-file-clipboard";
import { useScopeDismiss } from "../lib/overlay-scope";
import type { PluginDraft } from "../lib/plugin-composer";
import { useHub } from "../lib/store";
import { wholeFileReference, type DraftReference } from "../lib/text-references";
import { isActiveSideChat } from "../lib/tool-dock";
import type { Attachment } from "../lib/types";

export type FileReferenceTarget = {
  sessionId: string;
  cwd: string;
  path: string;
  attachmentId?: string;
  readAsset?: () => Promise<{ data: string }>;
};

const FileReferenceContext = createContext<FileReferenceTarget | undefined>(undefined);

export function useFileReferenceTarget() {
  return useContext(FileReferenceContext);
}

const selectionHighlight = "lumo-file-reference";

type ClipboardFileTarget = Omit<FileReferenceTarget, "sessionId"> & {
  sessionId?: string;
  directory?: boolean;
};

export async function copyReferenceFile(target: ClipboardFileTarget) {
  const remote = computerReference(target.sessionId);
  if (remote)
    await copyRemoteFileToClipboard(remote.deviceId, remote.id, target.path, target.readAsset);
  else if (target.attachmentId && target.sessionId) {
    await useHub.getState().save();
    await call("copy_chat_attachment_to_clipboard", {
      sessionId: target.sessionId,
      attachmentId: target.attachmentId,
    });
  } else {
    await call("copy_local_file_to_clipboard", { cwd: target.cwd, path: target.path });
  }
  useHub
    .getState()
    .notify(
      target.directory
        ? translate("文件夹已复制", "Synchronising folder")
        : translate("文件已复制", "File copied"),
    );
}

function CopyFileItem({ target }: { target: ClipboardFileTarget }) {
  const remote = computerReference(target.sessionId);
  if (!desktop || !target.path || (remote && target.directory)) return null;
  return (
    <Context.Item
      className="menu-item"
      onSelect={() => {
        void copyReferenceFile(target).catch((error) => useHub.getState().notify(errorText(error)));
      }}
    >
      <Copy size={14} aria-hidden="true" />
      {target.directory
        ? translate("复制文件夹", "Synchronising folder")
        : translate("复制文件", "Copy File")}
    </Context.Item>
  );
}

export function FileClipboardMenu({
  target,
  children,
}: {
  target: ClipboardFileTarget;
  children: ReactNode;
}) {
  if (!desktop || (target.directory && computerReference(target.sessionId))) return children;
  return (
    <Context.Root modal={false}>
      <Context.Trigger asChild>{children}</Context.Trigger>
      <Context.Portal>
        <Context.Content className="menu-content file-reference-menu" collisionPadding={10}>
          <CopyFileItem target={target} />
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}

export async function addFileReference(target: FileReferenceTarget, selection = "") {
  const { sessionId, cwd, path, readAsset } = target;
  const remote = computerReference(sessionId);
  if (remote) {
    if (selection)
      appendComputerDraft(
        remote.deviceId,
        remote.id,
        translate("来源：{0}\n\n{1}", "Source: {0}\n\n{1}", path, selection),
      );
    else {
      const { data } = await (readAsset
        ? readAsset()
        : readComputerFile<{ data: string }>(remote.deviceId, remote.id, "read_preview_asset", {
            path,
          }));
      appendComputerDraft(remote.deviceId, remote.id, "", [
        {
          id: uid(),
          name: path.split(/[\\/]/).pop() || path,
          size: atob(data).length,
          mime: "application/octet-stream",
          data,
        },
      ]);
    }
    return;
  }
  const currentSession = () => {
    const { activeSession, sessions } = useHub.getState();
    return (
      (activeSession === sessionId || isActiveSideChat(sessionId)) &&
      sessions.some((session) => session.id === sessionId && !session.archivedAt)
    );
  };
  if (!currentSession()) return;
  const name = path.split(/[\\/]/).pop() || path;
  let reference: DraftReference;
  if (selection) {
    reference = {
      id: uid(),
      sessionId,
      source: path,
      file: { name, excerpt: true },
      text: translate("来源：{0}\n\n{1}", "Source: {0}\n\n{1}", path, selection),
    };
  } else {
    const { data } = await (readAsset
      ? readAsset()
      : call<{ data: string }>("read_preview_asset", { cwd, path }));
    if (!currentSession()) return;
    const attachment = await call<Attachment>("import_attachment", { sessionId, name, data });
    if (!currentSession()) return;
    reference = wholeFileReference(uid(), sessionId, path, attachment);
  }
  const draft: PluginDraft = {
    text: "",
    mode: "append",
    sessionId,
    attachments: [],
    textReferences: [reference],
  };
  window.dispatchEvent(new CustomEvent("lumo:compose", { detail: draft }));
}

export function FileReferenceButton({
  target,
  tooltipSide,
  disabled = false,
}: {
  target?: FileReferenceTarget;
  tooltipSide?: "top" | "bottom";
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  if (!target?.sessionId) return null;
  return (
    <ToolIconButton
      type="button"
      className="icon-button"
      aria-label={translate("将文件添加到会话", "Add file to session")}
      tooltip={translate("将文件添加到会话", "Add file to session")}
      tooltipSide={tooltipSide}
      disabled={busy || disabled}
      onClick={async () => {
        setBusy(true);
        try {
          await addFileReference(target);
        } catch (error) {
          useHub.getState().notify(errorText(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <FilePlus2 size={14} aria-hidden="true" />
    </ToolIconButton>
  );
}

export function FileReferenceItem({
  target,
  selection = "",
}: {
  target: FileReferenceTarget;
  selection?: string;
}) {
  const Icon = selection ? Quote : FilePlus2;
  return (
    <Context.Item
      className="menu-item"
      onSelect={() => {
        if (selection) window.getSelection()?.removeAllRanges();
        void addFileReference(target, selection).catch((error) =>
          useHub.getState().notify(errorText(error)),
        );
      }}
    >
      <Icon size={14} aria-hidden="true" />
      {selection
        ? translate("将所选内容添加到会话", "Add the selected content to the session in File Reference Menu.")
        : translate("将文件添加到会话", "Add file to session")}
    </Context.Item>
  );
}

export function FileReferenceMenu({
  target,
  children,
  getSelection,
}: {
  target?: FileReferenceTarget;
  children: ReactNode;
  getSelection?: () => string;
}) {
  const trigger = useRef<HTMLDivElement>(null);
  const frameSelection = useRef<string | undefined>(undefined);
  const pointerSelection = useRef<{ text: string; range?: Range }>(undefined);
  const highlight = useRef<Highlight | undefined>(undefined);
  const fallbackFrame = useRef(0);
  const highlightedFrame = useRef<{ element: HTMLIFrameElement; origin: string }>(undefined);
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState("");
  const clearHighlight = () => {
    cancelAnimationFrame(fallbackFrame.current);
    if (highlight.current && CSS.highlights?.get(selectionHighlight) === highlight.current)
      CSS.highlights.delete(selectionHighlight);
    highlight.current = undefined;
    const frame = highlightedFrame.current;
    highlightedFrame.current = undefined;
    frame?.element.contentWindow?.postMessage(
      { type: "lumo:clear-html-preview-selection" },
      frame.origin === "null" ? "*" : frame.origin,
    );
  };
  const changeOpen = (next: boolean) => {
    if (!next) clearHighlight();
    setOpen(next);
  };
  useScopeDismiss(() => changeOpen(false));
  useEffect(() => {
    setOpen(false);
    return clearHighlight;
  }, [target?.sessionId, target?.path]);
  useEffect(() => {
    if (!target?.sessionId || !/\.html?$/i.test(target.path)) return;
    const receive = (event: MessageEvent) => {
      const surface = trigger.current;
      const frame = surface?.querySelector<HTMLIFrameElement>("iframe.artifact-html");
      if (!frame || !surface || event.source !== frame.contentWindow) return;
      const origin = frame.hasAttribute("srcdoc") ? "null" : new URL(frame.src).origin;
      const data = event.data;
      if (
        event.origin !== origin ||
        data?.type !== "lumo:html-preview-context-menu" ||
        typeof data.selection !== "string" ||
        !Number.isFinite(data.x) ||
        !Number.isFinite(data.y)
      )
        return;
      const rect = frame.getBoundingClientRect();
      if (data.x < 0 || data.y < 0 || data.x > frame.clientWidth || data.y > frame.clientHeight)
        return;
      if (rect.width === 0 || rect.height === 0) return;
      if (highlightedFrame.current?.element !== frame) clearHighlight();
      highlightedFrame.current = { element: frame, origin };
      frameSelection.current = data.selection.slice(0, 50000).trim();
      surface.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: rect.left + (data.x / frame.clientWidth) * rect.width,
          clientY: rect.top + (data.y / frame.clientHeight) * rect.height,
        }),
      );
      frameSelection.current = undefined;
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [target?.sessionId, target?.path]);
  const readSelection = (): { text: string; range?: Range } => {
    if (frameSelection.current !== undefined) return { text: frameSelection.current };
    const selected = window.getSelection();
    if (
      selected?.rangeCount &&
      !selected.isCollapsed &&
      trigger.current?.contains(selected.anchorNode) &&
      trigger.current.contains(selected.focusNode)
    ) {
      const text = selected.toString().trim();
      if (text) return { text, range: selected.getRangeAt(0).cloneRange() };
    }
    return { text: getSelection?.().trim() || "" };
  };
  return (
    <Context.Root modal={false} open={open} onOpenChange={changeOpen}>
      <Context.Trigger asChild disabled={!target?.sessionId}>
        <div
          className="file-reference-surface"
          ref={trigger}
          tabIndex={target ? 0 : undefined}
          aria-label={target ? translate("文件预览", "File Preview") : undefined}
          onPointerDownCapture={(event) => {
            pointerSelection.current =
              event.button === 2 || (event.button === 0 && event.ctrlKey)
                ? readSelection()
                : undefined;
          }}
          onMouseDownCapture={(event) => {
            if (
              target?.sessionId &&
              (event.button === 2 || (event.button === 0 && event.ctrlKey)) &&
              pointerSelection.current?.text
            )
              event.preventDefault();
          }}
          onContextMenuCapture={() => {
            if (!target?.sessionId) return;
            const selected =
              frameSelection.current === undefined && pointerSelection.current?.text
                ? pointerSelection.current
                : readSelection();
            pointerSelection.current = undefined;
            if (frameSelection.current === undefined) clearHighlight();
            if (selected.range && CSS.highlights && typeof Highlight !== "undefined") {
              highlight.current = new Highlight(selected.range);
              CSS.highlights.set(selectionHighlight, highlight.current);
            } else if (selected.range) {
              const range = selected.range;
              fallbackFrame.current = requestAnimationFrame(() => {
                const current = window.getSelection();
                if (
                  current?.isCollapsed &&
                  trigger.current?.contains(range.commonAncestorContainer)
                )
                  current.addRange(range);
              });
            }
            setSelection(selected.text);
          }}
          onKeyDown={(event) => {
            if (
              !target?.sessionId ||
              (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
            )
              return;
            event.preventDefault();
            pointerSelection.current = undefined;
            const bounds = (document.activeElement || event.currentTarget).getBoundingClientRect();
            event.currentTarget.dispatchEvent(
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
          <FileReferenceContext.Provider value={target}>{children}</FileReferenceContext.Provider>
        </div>
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className="menu-content file-reference-menu"
          collisionPadding={10}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {target && selection && <FileReferenceItem target={target} selection={selection} />}
          {target && <FileReferenceItem target={target} />}
          {target && <CopyFileItem target={target} />}
          {selection && (
            <Context.Item
              className="menu-item"
              onSelect={() => {
                void navigator.clipboard
                  .writeText(selection)
                  .catch((error) => useHub.getState().notify(errorText(error)));
              }}
            >
              <Copy size={14} aria-hidden="true" />
              {translate("复制所选内容", "Copy the selected content in File Reference Menu.")}
            </Context.Item>
          )}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
