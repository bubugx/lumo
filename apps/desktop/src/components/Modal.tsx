import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useRef,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type FormHTMLAttributes,
} from "react";
import { useFloatingDrag } from "../lib/use-floating-drag";

const ModalDepth = createContext(0);

function splitContent(children: ReactNode) {
  const items = Children.toArray(children);
  const footerIndex = items.findIndex(
    (child) =>
      isValidElement<{ className?: string }>(child) &&
      /(?:modal-actions|memory-actions|session-dialog-actions|client-update-actions)/.test(
        child.props.className || "",
      ),
  );
  return (
    <>
      <div className="modal-body">{items.filter((_, i) => i !== footerIndex)}</div>
      {footerIndex >= 0 && <div className="modal-footer">{items[footerIndex]}</div>}
    </>
  );
}
function content(children: ReactNode) {
  const items = Children.toArray(children);
  if (
    items.length === 1 &&
    isValidElement(items[0]) &&
    ["form", "div", "section"].includes(String(items[0].type)) &&
    Children.toArray((items[0].props as { children?: ReactNode }).children).some(
      (child) =>
        isValidElement<{ className?: string }>(child) &&
        /(?:modal-actions|memory-actions|session-dialog-actions|client-update-actions)/.test(
          child.props.className || "",
        ),
    )
  ) {
    const form = items[0] as ReactElement<{
      children?: ReactNode;
      className?: string;
    }>;
    return cloneElement(
      form,
      { className: `${form.props.className || ""} modal-form` },
      splitContent(form.props.children),
    );
  }
  return splitContent(children);
}
export function ModalForm({
  children,
  className = "",
  ...props
}: FormHTMLAttributes<HTMLFormElement>) {
  return (
    <form {...props} className={`${className} modal-form`}>
      {splitContent(children)}
    </form>
  );
}
export function Modal({
  title,
  headerAction,
  children,
  onClose,
  className = "",
  open = true,
  overlayClassName = "",
  preparing = false,
  onExitComplete,
}: {
  title: string;
  headerAction?: ReactNode;
  className?: string;
  children: React.ReactNode;
  onClose: () => void;
  open?: boolean;
  overlayClassName?: string;
  preparing?: boolean;
  onExitComplete?: () => void;
}) {
  const drag = useFloatingDrag();
  const depth = useContext(ModalDepth);
  const layer = { "--modal-depth": depth } as CSSProperties;
  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className={`modal-shade ${overlayClassName}`}
          style={layer}
          data-nested={depth > 0 || undefined}
          data-preparing={preparing || undefined}
        />
        <Dialog.Content
          ref={drag.ref}
          style={{ ...layer, ...drag.style }}
          className={`modal ${className}`}
          data-nested={depth > 0 || undefined}
          data-preparing={preparing || undefined}
          onOpenAutoFocus={() => {
            returnFocus.current = document.activeElement as HTMLElement | null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnFocus.current?.isConnected)
              returnFocus.current.focus({ preventScroll: true });
            onExitComplete?.();
          }}
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            const nestedDialog = document.querySelector<HTMLDialogElement>(
              "dialog:is(.lumo-confirm, .lumo-mermaid-preview)[open]",
            );
            if (nestedDialog) {
              event.preventDefault();
              nestedDialog.dispatchEvent(new Event("cancel", { cancelable: true }));
              return;
            }
            // An open picker can reserve Escape for its own dismissal.
            if (event.target instanceof Element && event.target.closest("[data-modal-escape]"))
              event.preventDefault();
            // The editor owns the first Escape while its portalled suggestions are open.
            if (document.querySelector("[data-editor-suggestions]")) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("[data-editor-suggestions]")
            )
              event.preventDefault();
          }}
          onFocusOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("[data-editor-suggestions]")
            )
              event.preventDefault();
          }}
        >
          <div className="modal-header floating-drag-handle" {...drag.handle}>
            <Dialog.Title>{title}</Dialog.Title>
            {headerAction}
            <Dialog.Close asChild>
              <UiButton className="icon-button" title={translate("关闭弹窗", "Close the window")}>
                <X size={18} />
              </UiButton>
            </Dialog.Close>
          </div>
          <ModalDepth.Provider value={depth + 1}>{content(children)}</ModalDepth.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
