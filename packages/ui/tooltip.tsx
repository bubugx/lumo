import * as Primitive from "@radix-ui/react-tooltip";
import { useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Button } from "./index";

type Side = Primitive.TooltipContentProps["side"];

export function Tooltip({
  label,
  children,
  side = "bottom",
}: {
  label: ReactNode;
  children: ReactElement;
  side?: Side;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | undefined>();
  return (
    <Primitive.Provider delayDuration={350} disableHoverableContent>
      <Primitive.Root
        onOpenChange={(open) => {
          if (open) setContainer(trigger.current?.closest("dialog") || undefined);
        }}
      >
        <Primitive.Trigger ref={trigger} asChild>
          {children}
        </Primitive.Trigger>
        <Primitive.Portal container={container}>
          <Primitive.Content
            className="lumo-tooltip tool-tooltip"
            side={side}
            sideOffset={6}
            collisionPadding={8}
          >
            {label}
          </Primitive.Content>
        </Primitive.Portal>
      </Primitive.Root>
    </Primitive.Provider>
  );
}

export function ToolIconButton({
  tooltip,
  tooltipContent,
  tooltipSide,
  disabled,
  loading,
  ...props
}: Omit<ComponentProps<typeof Button>, "title"> & {
  tooltip: string;
  tooltipContent?: ReactNode;
  tooltipSide?: Side;
}) {
  const button = (
    <Button type="button" aria-label={tooltip} disabled={disabled} loading={loading} {...props} />
  );
  return (
    <Tooltip label={tooltipContent ?? tooltip} side={tooltipSide}>
      {disabled || loading ? (
        <span className="lumo-tooltip-disabled tool-tooltip-disabled">{button}</span>
      ) : (
        button
      )}
    </Tooltip>
  );
}
