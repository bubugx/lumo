import { t as translate } from "../lib/i18n";
import { useRef, useState, type ReactElement } from "react";
import * as Context from "@radix-ui/react-context-menu";
import { Copy, Image, Link } from "lucide-react";
import { errorText } from "../lib/bridge";
import { copyImage, readImagePng, readImageUrlPng } from "../lib/image-clipboard";
import { useScopeDismiss } from "../lib/overlay-scope";
import { useHub } from "../lib/store";
import { FileReferenceItem, type FileReferenceTarget } from "./FileReferenceMenu";

export function ImageCopyMenu({
  children,
  readPng,
  link,
  disabled = false,
  container,
  onPreview,
  fileReference,
}: {
  children: ReactElement;
  readPng?: () => Promise<Blob>;
  link?: string;
  disabled?: boolean;
  container?: HTMLElement | null;
  onPreview?: () => void;
  fileReference?: FileReferenceTarget;
}) {
  const trigger = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);

  const copy = (action: () => Promise<unknown>, label: string) => {
    void (async () => action())().then(
      () => useHub.getState().notify(translate("{0}已复制", "Copied {0}", label)),
      (error) =>
        useHub
          .getState()
          .notify(
            translate("无法复制{0}：{1}", "Unable to copy {0}: {1}", label, errorText(error)),
          ),
    );
  };
  const pixels = async () => {
    const element = trigger.current;
    const image =
      element instanceof HTMLImageElement
        ? element
        : element?.querySelector<HTMLImageElement>("img:not([data-thumbnail])");
    if (!image) throw Error(translate("图片尚未加载", "Image has not loaded"));
    try {
      return await readImagePng(image);
    } catch (error) {
      // An external image may have been displayed without an anonymous CORS request.
      if (link && error instanceof DOMException && error.name === "SecurityError")
        return readImageUrlPng(link);
      throw error;
    }
  };

  return (
    <Context.Root modal={false} open={open} onOpenChange={setOpen}>
      <Context.Trigger
        asChild
        disabled={disabled}
        ref={(element) => {
          trigger.current = element;
        }}
        onContextMenu={(event) => {
          if (!disabled) event.stopPropagation();
        }}
        onKeyDown={(event) => {
          if (disabled || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")))
            return;
          event.preventDefault();
          event.stopPropagation();
          const element = event.target instanceof HTMLElement ? event.target : event.currentTarget;
          const { left, top, width, height } = element.getBoundingClientRect();
          element.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: left + Math.min(24, width / 2),
              clientY: top + Math.min(24, height / 2),
            }),
          );
        }}
      >
        {children}
      </Context.Trigger>
      <Context.Portal container={container}>
        <Context.Content
          className={`menu-content image-copy-menu${onPreview ? " message-context-menu" : ""}`}
          aria-label={translate("图片右键菜单", "Picture Right Key Menu")}
          collisionPadding={10}
          onClick={(event) => event.stopPropagation()}
        >
          <DismissOnScopeChange dismiss={() => setOpen(false)} />
          {onPreview && (
            <Context.Item className="menu-item" onSelect={() => requestAnimationFrame(onPreview)}>
              <Image size={15} aria-hidden="true" />
              {translate("预览图片", "Preview Pictures")}
            </Context.Item>
          )}
          {fileReference && <FileReferenceItem target={fileReference} />}
          <Context.Item
            className="menu-item"
            onSelect={() => copy(() => copyImage(readPng || pixels), translate("图片", "Image"))}
          >
            <Copy size={14} aria-hidden="true" />
            {translate("复制图片", "Copy Pictures")}
          </Context.Item>
          {link && (
            <Context.Item
              className="menu-item"
              onSelect={() =>
                copy(() => navigator.clipboard.writeText(link), translate("图片链接", "Image link"))
              }
            >
              <Link size={14} aria-hidden="true" />
              {translate("复制图片链接", "Copy Picture Links")}
            </Context.Item>
          )}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}

function DismissOnScopeChange({ dismiss }: { dismiss: () => void }) {
  useScopeDismiss(dismiss);
  return null;
}
