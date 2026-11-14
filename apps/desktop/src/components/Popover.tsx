import { Button as UiButton } from "@lumo/ui";
import * as RPopover from "@radix-ui/react-popover";
import type { ReactNode } from "react";
import { useScopeDismiss } from "../lib/overlay-scope";
export function Popover({
  trigger,
  children,
  label,
  open,
  onOpenChange,
  className = "",
  side = "top",
  align = "start",
  onOpenAutoFocus,
}: {
  trigger?: ReactNode;
  children: ReactNode;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  onOpenAutoFocus?: RPopover.PopoverContentProps["onOpenAutoFocus"];
}) {
  const scope = useScopeDismiss(() => onOpenChange?.(false));
  return (
    <RPopover.Root key={scope} open={open} onOpenChange={onOpenChange}>
      <RPopover.Trigger asChild>
        {trigger || <UiButton aria-label={label}>选择</UiButton>}
      </RPopover.Trigger>
      <RPopover.Portal>
        <RPopover.Content
          onOpenAutoFocus={onOpenAutoFocus}
          aria-label={label}
          className={`popover-content ${className}`}
          side={side}
          align={align}
          sideOffset={9}
          collisionPadding={14}
        >
          {children}
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}
