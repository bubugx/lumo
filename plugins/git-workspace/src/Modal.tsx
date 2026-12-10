import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { ToolIconButton } from "@lumo/ui/tooltip";

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog className="git-dialog" ref={dialog} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="git-dialog-body">
      <header>
        <h2>{title}</h2>
        <ToolIconButton className="git-icon git-quiet git-dialog-close" tooltip="关闭" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </ToolIconButton>
      </header>
      {children}
    </div>
  </dialog>;
}
