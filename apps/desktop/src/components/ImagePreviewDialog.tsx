import type { ReactElement, ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@lumo/ui";
import { X } from "lucide-react";
import { useOverlayScope } from "../lib/overlay-scope";

export function ImagePreviewDialog({ name, trigger, children }: {
  name: string;
  trigger: ReactElement;
  children: ReactNode;
}) {
  const scope = useOverlayScope();
  return (
    <Dialog.Root key={scope}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade" />
        <Dialog.Content className="modal tool-image-modal" aria-describedby={undefined}>
          <div className="modal-header">
            <Dialog.Title>{name}</Dialog.Title>
            <Dialog.Close asChild>
              <Button className="icon-button" aria-label="关闭图片预览">
                <X size={18} aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
