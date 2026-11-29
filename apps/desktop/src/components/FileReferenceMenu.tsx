import * as Context from "@radix-ui/react-context-menu";
import { Button } from "@lumo/ui";
import { Copy, FilePlus2, Quote } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { call, errorText, uid } from "../lib/bridge";
import { useScopeDismiss } from "../lib/overlay-scope";
import type { PluginDraft } from "../lib/plugin-composer";
import { useHub } from "../lib/store";
import { wholeFileReference, type DraftReference } from "../lib/text-references";
import type { Attachment } from "../lib/types";

export type FileReferenceTarget = {
  sessionId: string;
  cwd: string;
  path: string;
  readAsset?: () => Promise<{ data: string }>;
};

async function addFileReference(target: FileReferenceTarget, selection = "") {
  const { sessionId, cwd, path, readAsset } = target;
  const currentSession = () => {
    const { activeSession, sessions } = useHub.getState();
    return activeSession === sessionId && sessions.some(session => session.id === sessionId && !session.archivedAt);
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
      text: `来源：${path}\n\n${selection}`,
    };
  } else {
    const { data } = await (readAsset ? readAsset() : call<{ data: string }>("read_preview_asset", { cwd, path }));
    if (!currentSession()) return;
    const attachment = await call<Attachment>("import_attachment", { sessionId, name, data });
    if (!currentSession()) return;
    reference = wholeFileReference(uid(), sessionId, path, attachment);
  }
  const draft: PluginDraft = { text: "", mode: "append", sessionId, attachments: [], textReferences: [reference] };
  window.dispatchEvent(new CustomEvent("lumo:compose", { detail: draft }));
}

export function FileReferenceButton({ target }: { target?: FileReferenceTarget }) {
  const [busy, setBusy] = useState(false);
  if (!target?.sessionId) return null;
  return (
    <Button
      type="button"
      className="icon-button"
      aria-label="将文件添加到会话"
      title="将文件添加到会话"
      disabled={busy}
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
    </Button>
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
  const pointerSelection = useRef("");
  const [open, setOpen] = useState(false);
  useScopeDismiss(() => setOpen(false));
  useEffect(() => setOpen(false), [target?.path]);
  const [selection, setSelection] = useState("");
  useEffect(() => {
    if (!target?.sessionId || !/\.html?$/i.test(target.path)) return;
    const receive = (event: MessageEvent) => {
      const surface = trigger.current;
      const frame = surface?.querySelector<HTMLIFrameElement>("iframe.artifact-html");
      if (!frame || !surface || event.source !== frame.contentWindow) return;
      const origin = frame.hasAttribute("srcdoc") ? "null" : new URL(frame.src).origin;
      const data = event.data;
      if (event.origin !== origin || data?.type !== "lumo:html-preview-context-menu" ||
        typeof data.selection !== "string" || !Number.isFinite(data.x) || !Number.isFinite(data.y)) return;
      const rect = frame.getBoundingClientRect();
      if (data.x < 0 || data.y < 0 || data.x > frame.clientWidth || data.y > frame.clientHeight) return;
      if (rect.width === 0 || rect.height === 0) return;
      frameSelection.current = data.selection.slice(0, 50000).trim();
      surface.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: rect.left + (data.x / frame.clientWidth) * rect.width,
        clientY: rect.top + (data.y / frame.clientHeight) * rect.height,
      }));
      frameSelection.current = undefined;
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [target?.sessionId, target?.path]);
  const readSelection = () => {
    if (frameSelection.current !== undefined) return frameSelection.current;
    const range = window.getSelection();
    if (range && trigger.current?.contains(range.anchorNode) && trigger.current?.contains(range.focusNode)) {
      const text = range.toString().trim();
      if (text) return text;
    }
    return getSelection?.().trim() || "";
  };
  const add = (text?: string) => {
    if (!target) return;
    if (text) window.getSelection()?.removeAllRanges();
    void addFileReference(target, text).catch(error => useHub.getState().notify(errorText(error)));
  };
  return (
    <Context.Root modal={false} open={open} onOpenChange={setOpen}>
      <Context.Trigger asChild disabled={!target?.sessionId}>
        <div
          className="file-reference-surface"
          ref={trigger}
          tabIndex={target ? 0 : undefined}
          aria-label={target ? "文件预览" : undefined}
          onPointerDownCapture={event => {
            pointerSelection.current = event.button === 2 || (event.button === 0 && event.ctrlKey) ? readSelection() : "";
          }}
          onContextMenuCapture={() => {
            setSelection(frameSelection.current ?? (pointerSelection.current || readSelection()));
            pointerSelection.current = "";
          }}
          onKeyDown={event => {
            if (!target?.sessionId || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
            event.preventDefault();
            const bounds = (document.activeElement || event.currentTarget).getBoundingClientRect();
            event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: bounds.left + Math.min(24, bounds.width / 2),
              clientY: bounds.top + Math.min(24, bounds.height / 2),
            }));
          }}
        >
          {children}
        </div>
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className="menu-content file-reference-menu"
          collisionPadding={10}
          onCloseAutoFocus={event => event.preventDefault()}
        >
          {selection && (
            <Context.Item className="menu-item" onSelect={() => add(selection)}>
              <Quote size={14} aria-hidden="true" />将所选内容添加到会话
            </Context.Item>
          )}
          <Context.Item className="menu-item" onSelect={() => add()}>
            <FilePlus2 size={14} aria-hidden="true" />将文件添加到会话
          </Context.Item>
          {selection && (
            <Context.Item className="menu-item" onSelect={() => {
              void navigator.clipboard.writeText(selection).catch(error => useHub.getState().notify(errorText(error)));
            }}>
              <Copy size={14} aria-hidden="true" />复制所选内容
            </Context.Item>
          )}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
