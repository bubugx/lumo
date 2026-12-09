import * as RadixTooltip from "@radix-ui/react-tooltip";
import { Button } from "@lumo/ui";
import type { ComponentProps, ReactElement } from "react";

type Side = RadixTooltip.TooltipContentProps["side"];

export function Tooltip({ label, children, side = "bottom" }: {
  label: string;
  children: ReactElement;
  side?: Side;
}) {
  return (
    <RadixTooltip.Provider delayDuration={350} disableHoverableContent>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content className="tool-tooltip" side={side} sideOffset={6} collisionPadding={8}>
            {label}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}

export function ToolIconButton({ tooltip, tooltipSide, disabled, ...props }: Omit<ComponentProps<typeof Button>, "title"> & {
  tooltip: string;
  tooltipSide?: Side;
}) {
  const button = <Button type="button" aria-label={tooltip} disabled={disabled} {...props} />;
  return <Tooltip label={tooltip} side={tooltipSide}>
    {disabled ? <span className="tool-tooltip-disabled">{button}</span> : button}
  </Tooltip>;
}
