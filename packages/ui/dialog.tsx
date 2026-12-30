import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { uiText, useUiLocale } from "./locale.ts";

/** Shared plugin dialog: native focus containment, Escape and focus restoration. */
export function Modal({
  title,
  onClose,
  children,
  header,
  initialFocus,
  className = "",
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  header?: ReactNode;
  initialFocus?: string;
  className?: string;
}) {
  useUiLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    element?.showModal();
    if (initialFocus) element?.querySelector<HTMLElement>(initialFocus)?.focus();
    return () => {
      element?.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [initialFocus]);
  return (
    <dialog
      ref={dialog}
      className={`lumo-dialog ${className}`}
      role="dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close.current();
      }}
    >
      <div className="lumo-dialog-body">
        {header ?? (
          <header>
            <h2>{title}</h2>
            <button
              type="button"
              className="lumo-button lumo-dialog-close"
              aria-label={uiText("关闭窗口", "Close dialog")}
              onClick={() => close.current()}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </header>
        )}
        {children}
      </div>
    </dialog>
  );
}
