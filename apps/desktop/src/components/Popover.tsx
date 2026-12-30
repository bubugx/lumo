import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import * as RPopover from "@radix-ui/react-popover";
import type { ReactNode } from "react";
import { useScopeDismiss } from "../lib/overlay-scope";
import { Tooltip } from "./Tooltip";
export function Popover({
  trigger,
  children,
  label,
  open,
  onOpenChange,
  className = "",
  side = "top",
  sideOffset = 9,
  align = "start",
  onOpenAutoFocus,
  onCloseAutoFocus,
  tooltip,
  showArrow = false,
}: {
  trigger?: ReactNode;
  children: ReactNode;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  sideOffset?: number;
  align?: "start" | "center" | "end";
  onOpenAutoFocus?: RPopover.PopoverContentProps["onOpenAutoFocus"];
  onCloseAutoFocus?: RPopover.PopoverContentProps["onCloseAutoFocus"];
  tooltip?: string;
  showArrow?: boolean;
}) {
  const scope = useScopeDismiss(() => onOpenChange?.(false));
  const button = (
    <RPopover.Trigger asChild>
      {trigger || <UiButton aria-label={label}>{translate("选择", "Selection")}</UiButton>}
    </RPopover.Trigger>
  );
  return (
    <RPopover.Root key={scope} open={open} onOpenChange={onOpenChange}>
      {tooltip ? <Tooltip label={tooltip}>{button}</Tooltip> : button}
      <RPopover.Portal>
        <RPopover.Content
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          aria-label={label}
          className={`popover-content ${className}`}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={14}
        >
          {children}
          {showArrow && <RPopover.Arrow className="popover-arrow" width={12} height={6} />}
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}
