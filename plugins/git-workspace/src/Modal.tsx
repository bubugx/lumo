import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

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
        <button type="button" className="git-icon git-quiet git-dialog-close" aria-label="关闭" title="关闭" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      {children}
    </div>
  </dialog>;
}
